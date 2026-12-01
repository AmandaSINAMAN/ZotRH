'use strict';
// Badgeage sur site par QR code et badgeage sur le lieu d'un rendez-vous (salariés de terrain),
// propositions de créneaux par les salariés, recherche d'adresses.

const crypto = require('node:crypto');
const QRCode = require('qrcode');
const R = require('../lib/reunion');

// Base Adresse Nationale (couvre La Réunion) : service de l'IGN (Géoplateforme), puis ancienne adresse en secours.
const GEOCODERS = process.env.GEOCODER_URL ? [process.env.GEOCODER_URL] : ['https://data.geopf.fr/geocodage/search', 'https://api-adresse.data.gouv.fr/search/'];
const FIELD_RADIUS_M = 200;

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, ownEmployee, clock, fetchImpl } = ctx;

  // ---------- QR code de site ----------
  // Le QR code contient l'identifiant du site et une signature : il ne peut pas être fabriqué,
  // et le régénérer rend les anciennes affiches inutilisables.
  function siteSecret(site) {
    if (site.qr_secret) return site.qr_secret;
    const sec = crypto.randomBytes(24).toString('hex');
    q.run('UPDATE sites SET qr_secret = ? WHERE id = ?', sec, site.id);
    return sec;
  }
  const sign = (site) => crypto.createHmac('sha256', siteSecret(site)).update(`zotrh-site:${site.id}`).digest('base64url').slice(0, 22);
  const tokenFor = (site) => `${site.id}.${sign(site)}`;

  /** Site correspondant à un QR code scanné, ou erreur. */
  function siteFromQr(companyId, token) {
    const m = /^(\d+)\.([A-Za-z0-9_-]{22})$/.exec(String(token || ''));
    const site = m && q.get('SELECT * FROM sites WHERE id = ? AND company_id = ?', Number(m[1]), companyId);
    if (!site || !site.qr_secret) throw bad("QR code invalide ou remplacé : scannez l'affiche du site.");
    const a = Buffer.from(sign(site)), b = Buffer.from(m[2]);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw bad("QR code invalide ou remplacé : scannez l'affiche du site.");
    return site;
  }

  const ownSite = (req) => {
    const s = q.get('SELECT * FROM sites WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!s) throw new HttpError(404, 'Site introuvable');
    return s;
  };
  const origin = (req) => `${req.protocol}://${req.get('host')}`;

  app.get('/q/:token', (req, res) => res.redirect(`/?qr=${encodeURIComponent(req.params.token)}#/badger`));

  app.post('/api/sites/:id/qr/rotate', auth, role('admin'), (req, res) => {
    const s = ownSite(req);
    q.run('UPDATE sites SET qr_secret = ? WHERE id = ?', crypto.randomBytes(24).toString('hex'), s.id);
    audit(req, 'site.qr_rotate', { site_id: s.id });
    res.json({ ok: true });
  });

  // Affiche à imprimer (A4) avec le QR code du site
  app.get('/api/sites/:id/qr-poster', auth, role('admin'), async (req, res, next) => {
    try {
      const s = ownSite(req);
      const c = q.get('SELECT name FROM companies WHERE id = ?', req.user.company_id);
      const url = `${origin(req)}/q/${tokenFor(s)}`;
      const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#161212', light: '#ffffff' } });
      const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
      res.set('Content-Type', 'text/html; charset=utf-8').send(`<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Pointeuse — ${esc(s.name)}</title>
<style>
  :root { color-scheme: light; } body { margin: 0; font: 16px/1.4 system-ui, sans-serif; background: #fbf8f4; color: #161212; }
  .sheet { max-width: 700px; margin: 24px auto; background: #fff; padding: 40px; text-align: center; border-top: 14px solid #6e1b2c; }
  h1 { margin: 0 0 4px; font-size: 2.1rem; } h2 { margin: 0 0 24px; color: #6b4a32; font-weight: 600; }
  .qr { width: 360px; max-width: 100%; margin: 0 auto 20px; } .qr svg { width: 100%; height: auto; display: block; }
  ol { text-align: left; max-width: 460px; margin: 0 auto 20px; font-size: 1.1rem; } .foot { color: #6a5f58; font-size: .85rem; }
  .brand { font-weight: 800; font-size: 1.3rem; margin-bottom: 18px; } .brand b { background: #6e1b2c; color: #fff; padding: 0 6px; border-radius: 6px; }
  button { font: inherit; padding: 10px 18px; border-radius: 10px; border: 0; background: #6e1b2c; color: #fff; cursor: pointer; margin-top: 12px; }
  @media print { body { background: #fff; } .sheet { margin: 0; max-width: none; } button { display: none; } }
</style></head><body><div class="sheet">
  <div class="brand">Zot<b>RH</b></div>
  <h1>Pointeuse</h1><h2>${esc(c.name)} — ${esc(s.name)}</h2>
  <div class="qr">${svg}</div>
  <ol><li>Ouvrez l'appareil photo de votre téléphone et visez ce code.</li>
    <li>Touchez le lien qui apparaît : ZotRH s'ouvre sur la badgeuse.</li>
    <li>Appuyez sur <strong>Arrivée</strong> ou <strong>Départ</strong> (votre position confirme que vous êtes sur place).</li></ol>
  <p class="foot">Code personnel au site, non transférable. Une photo de cette affiche ne permet pas de badger à distance : la position est vérifiée.</p>
  <button onclick="window.print()">Imprimer l'affiche</button>
</div></body></html>`);
      audit(req, 'site.qr_poster', { site_id: s.id });
    } catch (err) { next(err); }
  });

  // ---------- Lieux de badgeage du jour : sites + lieux des créneaux hors site ----------
  function fieldPlaces(employeeId, date) {
    return q.all(`SELECT * FROM shifts WHERE employee_id = ? AND date = ? AND published = 1 AND lat IS NOT NULL AND lng IS NOT NULL`, employeeId, date)
      .map((s) => ({ id: null, shift_id: s.id, name: s.label || s.address || 'Rendez-vous', lat: s.lat, lng: s.lng, radius_m: s.radius_m || FIELD_RADIUS_M }));
  }

  // ---------- Propositions de créneaux par les salariés ----------
  app.get('/api/shifts/proposals', auth, role('admin', 'manager'), (req, res) => {
    res.json(q.all(`SELECT sh.*, e.first_name, e.last_name FROM shifts sh JOIN employees e ON e.id = sh.employee_id
      WHERE sh.company_id = ? AND sh.proposed_by IS NOT NULL AND (sh.published = 0 OR (sh.informed = 1 AND sh.seen_at IS NULL)) ORDER BY sh.date, sh.start_time`, req.user.company_id));
  });

  app.post('/api/shifts/:id/seen', auth, role('admin', 'manager'), (req, res) => {
    const s = q.get('SELECT * FROM shifts WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!s) throw new HttpError(404, 'Créneau introuvable');
    q.run("UPDATE shifts SET seen_at = datetime('now') WHERE id = ?", s.id);
    res.json({ ok: true });
  });

  app.post('/api/shifts/:id/approve', auth, role('admin', 'manager'), (req, res) => {
    const s = q.get('SELECT * FROM shifts WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!s) throw new HttpError(404, 'Créneau introuvable');
    q.run('UPDATE shifts SET published = 1 WHERE id = ?', s.id);
    audit(req, 'shift.approve', { id: s.id, employee_id: s.employee_id, date: s.date });
    res.json({ ok: true });
  });

  // ---------- Recherche d'adresse (Base Adresse Nationale, couvre La Réunion) ----------
  app.get('/api/geocode', auth, async (req, res, next) => {
    try {
      const text = String(req.query.q || '').trim();
      if (text.length < 3) throw bad('Saisissez au moins 3 caractères');
      // Priorité aux résultats proches du centre de l'île
      let data = null;
      for (const base of GEOCODERS) {
        try {
          const r = await fetchImpl(`${base}?q=${encodeURIComponent(text)}&limit=5&lat=-21.13&lon=55.53`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
          if (r.ok) { data = await r.json(); break; }
        } catch { /* service suivant */ }
      }
      if (!data) throw new HttpError(502, "Recherche d'adresse indisponible : utilisez « Ma position » ou collez les coordonnées.");
      res.json((data.features || []).map((f) => ({ label: f.properties.label, context: f.properties.context, lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] })));
    } catch (err) { next(err); }
  });

  return { siteFromQr, fieldPlaces, tokenFor, FIELD_RADIUS_M };
}

module.exports = { register };
