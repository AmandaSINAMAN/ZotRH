'use strict';
const Communes = require('../lib/communes');
// Établissements de l'entreprise retrouvés automatiquement à partir du SIREN, dans l'annuaire officiel
// des entreprises de l'État (recherche-entreprises.api.gouv.fr : données INSEE / Sirene, gratuites, sans clé).
// Seuls les établissements ouverts du même SIREN sont proposés ; l'administrateur choisit ceux à ajouter.

const API = process.env.ENTREPRISES_API_URL || 'https://recherche-entreprises.api.gouv.fr/search';
const GEOCODERS = process.env.GEOCODER_URL ? [process.env.GEOCODER_URL] : ['https://data.geopf.fr/geocodage/search', 'https://api-adresse.data.gouv.fr/search/'];
const num = (x) => (x === null || x === undefined || x === '' ? null : Number(x));

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, fetchImpl } = ctx;

  const sirenOf = (companyId, query) => {
    const s = String(query || q.get('SELECT siret FROM companies WHERE id = ?', companyId)?.siret || '').replace(/\s/g, '').slice(0, 9);
    if (!/^\d{9}$/.test(s)) throw bad("Renseignez d'abord le SIRET du siège dans « Entreprise » (14 chiffres) : son début est le SIREN");
    return s;
  };

  const search = async (text, perPage = 1) => {
    const r = await fetchImpl(`${API}?q=${encodeURIComponent(text)}&page=1&per_page=${perPage}&limite_matching_etablissements=100`,
      { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  };

  // L'annuaire ne renvoie que les établissements qui « correspondent » au texte cherché : avec le SIREN, seul le
  // siège ressort. On cherche donc aussi par le nom de l'entreprise, et par chaque SIRET connu de l'administrateur.
  async function lookup(siren, extraSirets = []) {
    let data;
    try { data = await search(siren); } catch {
      throw new HttpError(502, "L'annuaire des entreprises ne répond pas pour le moment : réessayez plus tard, ou ajoutez le site à la main.");
    }
    const ent = (data.results || []).find((x) => x.siren === siren);
    if (!ent) throw new HttpError(404, 'Aucune entreprise trouvée pour ce SIREN');
    const extra = [];
    const queries = [ent.nom_complet, ent.nom_raison_sociale, ...extraSirets].filter(Boolean);
    for (const text of [...new Set(queries)]) {
      try {
        const d2 = await search(text, 25);
        for (const x of (d2.results || []).filter((y) => y.siren === siren)) extra.push(...(x.matching_etablissements || []));
      } catch { /* recherche complémentaire facultative */ }
    }
    const all = [...(ent.siege ? [{ ...ent.siege, est_siege: true }] : []), ...(ent.matching_etablissements || []), ...extra];
    const seen = new Set(), list = [];
    for (const e of all) {
      if (!e.siret || seen.has(e.siret) || !e.siret.startsWith(siren)) continue; // même SIREN uniquement
      seen.add(e.siret);
      if (e.etat_administratif && e.etat_administratif !== 'A') continue; // établissement fermé
      const enseigne = (e.liste_enseignes || [])[0] || e.nom_commercial || '';
      list.push({ siret: e.siret, siege: Boolean(e.est_siege), address: e.adresse || '', commune: e.libelle_commune || '',
        name: [enseigne, e.libelle_commune].filter(Boolean).join(' — ') || (e.est_siege ? 'Siège' : `Établissement ${e.siret.slice(9)}`),
        lat: num(e.latitude), lng: num(e.longitude), activite: e.activite_principale || null });
    }
    return { siren, name: ent.nom_complet || ent.nom_raison_sociale || '', open_count: ent.nombre_etablissements_ouverts ?? list.length, establishments: list };
  }

  app.get('/api/sites/discover', auth, role('admin'), async (req, res, next) => {
    try {
      const siren = sirenOf(req.user.company_id, req.query.siren);
      const known = q.all('SELECT siret FROM sites WHERE company_id = ? AND siret LIKE ?', req.user.company_id, `${siren}%`).map((s) => s.siret);
      const typed = String(req.query.sirets || '').split(/[\s,;]+/).map((s) => s.replace(/\D/g, '')).filter((s) => /^\d{14}$/.test(s) && s.startsWith(siren));
      const out = await lookup(siren, [...new Set([...known, ...typed])]);
      const have = new Set(q.all('SELECT siret FROM sites WHERE company_id = ? AND siret IS NOT NULL', req.user.company_id).map((s) => s.siret));
      out.establishments = out.establishments.map((e) => ({ ...e, already: have.has(e.siret) }));
      out.not_found = typed.filter((s) => !out.establishments.some((e) => e.siret === s));
      res.json(out);
    } catch (err) { next(err); }
  });

  async function geocode(address) {
    for (const base of GEOCODERS) {
      try {
        const r = await fetchImpl(`${base}?q=${encodeURIComponent(address)}&limit=1&lat=-21.13&lon=55.53`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
        if (!r.ok) continue;
        const f = (await r.json()).features?.[0];
        if (f) return { lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] };
      } catch { /* service suivant */ }
    }
    return null;
  }

  // Ajout des établissements choisis par l'administrateur (revérifiés auprès de l'annuaire)
  app.post('/api/sites/import', auth, role('admin'), async (req, res, next) => {
    try {
      const wanted = new Set((Array.isArray((req.body || {}).sirets) ? req.body.sirets : []).map(String));
      if (!wanted.size) throw bad('Choisissez au moins un établissement');
      const found = await lookup(sirenOf(req.user.company_id, (req.body || {}).siren), [...wanted]);
      const created = [], skipped = [];
      for (const e of found.establishments.filter((x) => wanted.has(x.siret))) {
        if (q.get('SELECT 1 FROM sites WHERE company_id = ? AND siret = ?', req.user.company_id, e.siret)) { skipped.push(e.siret); continue; }
        const pos = e.lat != null && e.lng != null ? { lat: e.lat, lng: e.lng } : await geocode(e.address);
        if (!pos) { skipped.push(e.siret); continue; }
        q.run('INSERT INTO sites (company_id, name, address, lat, lng, radius_m, siret, commune_insee) VALUES (?,?,?,?,?,?,?,?)',
          req.user.company_id, e.name.slice(0, 80), e.address || null, pos.lat, pos.lng, 150, e.siret, Communes.fromAddress(e.address)?.insee || null);
        created.push(e.siret);
      }
      audit(req, 'sites.import', { siren: found.siren, created: created.length });
      res.status(201).json({ created: created.length, skipped });
    } catch (err) { next(err); }
  });
}

module.exports = { register };
