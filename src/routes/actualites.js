'use strict';
// Actualités (Aides et droits) : flux officiels (Service-Public.fr, rubrique professionnels) mis en cache,
// et nouvelles calculées par ZotRH (SMIC, plafond de la Sécurité sociale, convention collective).

const FEEDS = (process.env.ACTU_FEEDS || 'Service-Public.fr|https://www.service-public.fr/abonnements/rss/actu-actu-pro.rss,Culture RH|https://culture-rh.com/feed/')
  .split(',').map((x) => { const [name, url] = x.split('|'); return { name: name.trim(), url: (url || '').trim() }; }).filter((f) => /^https:\/\//.test(f.url));
const TTL = 6 * 3600000;
const dec = (s) => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/** Articles d'un flux RSS ou Atom (titre, lien, date, résumé). */
function parseFeed(xml, source) {
  const items = [];
  for (const block of String(xml || '').match(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/g) || []) {
    const get = (tag) => (new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(block) || [])[1];
    const link = get('link') ? dec(get('link')) : (/<link[^>]*href="([^"]+)"/.exec(block) || [])[1];
    const date = get('pubDate') || get('updated') || get('published') || get('dc:date');
    const d = date ? new Date(dec(date)) : null;
    const title = dec(get('title'));
    if (!title || !/^https?:\/\//.test(link || '')) continue;
    // Vignette (enclosure, media:content ou première image du contenu) et rubrique de l'article
    const img = (/<enclosure[^>]*url="([^"]+)"[^>]*>/.exec(block) || /<media:(?:content|thumbnail)[^>]*url="([^"]+)"/.exec(block) || /<img[^>]*src="([^"]+)"/.exec(block) || [])[1];
    const image = img && /^https:\/\/[^\s"<>]+$/.test(dec(img)) && !/\.(mp3|mp4|pdf)(\?|$)/i.test(img) ? dec(img) : null;
    const category = dec(get('category') || '').slice(0, 40) || null;
    items.push({ source, title: title.slice(0, 200), link, date: d && !Number.isNaN(d.getTime()) ? d.toISOString() : null, summary: dec(get('description') || get('summary')).slice(0, 300), image, category });
  }
  return items;
}

/** Thèmes reconnus d'après le titre et le résumé : servent aux filtres « mes thèmes ». */
const THEMES = {
  paie: ['Paie et cotisations', /cotisation|salaire|smic|\bpaie\b|urssaf|plafond de la s|bulletin|prime|gratification|r[ée]mun[ée]ration|net social|allègement|all[eè]gement/],
  contrats: ['Contrats et embauche', /contrat|embauche|recrut|\bcdd\b|\bcdi\b|p[ée]riode d.essai|int[ée]rim|dpae/],
  temps: ['Temps de travail et congés', /cong[ée]|temps de travail|heures? suppl|jour f[ée]ri[ée]|repos|arr[eê]t de travail|absence|t[ée]l[ée]travail|horaire/],
  formation: ['Formation et apprentissage', /formation|apprenti|alternance|\bcpf\b|\bopco\b|qualiopi|stagiaire|\bstage|professionnalisation|comp[ée]tences/],
  sante: ['Santé et sécurité', /sant[ée]|s[ée]curit[ée] au travail|accident du travail|m[ée]decine du travail|maladie|pr[ée]vention|harc[eè]lement|risques? pro/],
  aides: ['Aides et dispositifs', /\baide|subvention|dispositif|cr[ée]dit d.imp[oô]t|exon[ée]ration|bonus|financement/],
  outremer: ['Outre-mer et La Réunion', /outre-mer|r[ée]union|\bdom\b|lodeom|ultramarin|drom/],
  declarations: ['Impôts et déclarations', /imp[oô]t|fiscal|d[ée]claration|\bdsn\b|\btva\b|pr[ée]l[eè]vement [àa] la source|net-entreprises/],
  protection: ['Retraite, santé, chômage', /retraite|pr[ée]voyance|mutuelle|compl[ée]mentaire sant[ée]|ch[oô]mage|france travail|assurance/],
  rupture: ['Départs et ruptures', /licenciement|d[ée]mission|rupture|d[ée]part|fin de contrat|reclassement/],
};
const themesOf = (x) => { const t = `${x.title} ${x.summary || ''}`.normalize('NFC').toLowerCase(); return Object.entries(THEMES).filter(([, [, re]]) => re.test(t)).map(([k]) => k); };
// Sources ajoutées par l'administrateur : flux RSS publics en https uniquement (pas d'adresse interne)
const okFeed = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[)/i.test(x.hostname) && !/^\d+\.\d+\.\d+\.\d+$/.test(x.hostname); } catch { return false; } };

function register(app, ctx) {
  const { auth, clock, fetchImpl, ccn, keyParameters, q, role, bad, audit } = ctx;
  if (q) { try { q.run('ALTER TABLE companies ADD COLUMN actu_feeds TEXT'); } catch { /* déjà présente */ } }
  const extraOf = (cid) => { try { return (JSON.parse(q.get('SELECT actu_feeds FROM companies WHERE id = ?', cid)?.actu_feeds || '[]') || []).filter((f) => okFeed(f.url)); } catch { return []; } };
  const extraCache = new Map(); // url → { at, items, error }
  async function extraItems(cid) {
    const out = [], errors = [];
    for (const f of extraOf(cid).slice(0, 8)) {
      let c = extraCache.get(f.url);
      if (!c || Date.now() - c.at > TTL) {
        c = { at: Date.now(), items: [], error: null };
        try {
          const r = await Promise.race([fetchImpl(f.url, { headers: { 'User-Agent': 'ZotRH (actualites)', Accept: 'application/rss+xml, application/xml, text/xml' } }), new Promise((_, no) => setTimeout(() => no(new Error('délai dépassé')), 5000))]);
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          c.items = parseFeed((await r.text()).slice(0, 2000000), f.name).slice(0, 20);
        } catch (err) { c.error = `${f.name} indisponible (${err.message})`; }
        extraCache.set(f.url, c);
      }
      out.push(...c.items); if (c.error) errors.push(c.error);
    }
    return { items: out, errors };
  }
  if (q && role) {
    app.get('/api/actualites/sources', auth, role('admin'), (req, res) => res.json({ builtin: FEEDS.map((f) => f.name), extra: extraOf(req.user.company_id) }));
    app.put('/api/actualites/sources', auth, role('admin'), (req, res) => {
      const list = (Array.isArray(req.body?.extra) ? req.body.extra : []).slice(0, 8).map((f) => ({ name: String(f.name || '').trim().slice(0, 60) || 'Source', url: String(f.url || '').trim().slice(0, 500) }));
      for (const f of list) if (!okFeed(f.url)) throw bad(`Adresse refusée : ${f.url} (flux RSS public en https://)`);
      q.run('UPDATE companies SET actu_feeds = ? WHERE id = ?', JSON.stringify(list), req.user.company_id);
      for (const f of list) extraCache.delete(f.url);
      audit(req, 'actualites.sources', { n: list.length });
      res.json({ extra: list });
    });
  }
  const cache = { at: 0, items: [], errors: [] };
  let loading = null;
  async function load() {
    const items = [], errors = [];
    for (const f of FEEDS) {
      try {
        const r = await fetchImpl(f.url, { headers: { 'User-Agent': 'ZotRH (actualites)', Accept: 'application/rss+xml, application/xml, text/xml' } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        items.push(...parseFeed(await r.text(), f.name).slice(0, 20));
      } catch (err) { errors.push(`${f.name} indisponible (${err.message})`); }
    }
    Object.assign(cache, { at: Date.now(), items, errors });
  }
  async function feeds() {
    if (Date.now() - cache.at > TTL) { loading = loading || load().finally(() => { loading = null; }); await Promise.race([loading, new Promise((r) => setTimeout(r, 4000))]); }
    return cache;
  }

  // Vignettes des articles : servies par ZotRH (le navigateur des salariés ne contacte pas les sites des sources).
  // Seules les images annoncées par les flux déjà chargés sont acceptées ; petit cache en mémoire.
  const known = new Set(), imgCache = new Map();
  const remember = (items) => { for (const x of items) if (x.image) known.add(x.image); if (known.size > 2000) known.clear(); };
  app.get('/api/actualites/image', auth, async (req, res, next) => {
    try {
      const u = String(req.query.u || '');
      if (!known.has(u)) throw bad('Image inconnue');
      let c = imgCache.get(u);
      if (!c) {
        const r = await Promise.race([fetchImpl(u, { headers: { 'User-Agent': 'ZotRH (actualites)', Accept: 'image/*' } }), new Promise((_, no) => setTimeout(() => no(new Error('délai')), 5000))]);
        const type = String(r.headers?.get?.('content-type') || '');
        if (!r.ok || !/^image\/(jpeg|png|webp|gif|avif)/.test(type)) throw bad('Image indisponible');
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 1500000) throw bad('Image trop lourde');
        c = { type, buf }; imgCache.set(u, c);
        if (imgCache.size > 80) imgCache.delete(imgCache.keys().next().value);
      }
      res.set('Content-Type', c.type); res.set('Cache-Control', 'private, max-age=86400'); res.set('X-Content-Type-Options', 'nosniff');
      res.send(c.buf);
    } catch (err) { next(err); }
  });

  app.get('/api/actualites', auth, async (req, res, next) => {
    try { res.json(await list(req)); } catch (err) { next(err); }
  });
  // Utilisé aussi par l'assistant RH
  app.locals.actualites = (req) => list(req);
  async function list(req) {
    {
      const now = clock(), y = now.getUTCFullYear(), m = String(now.getUTCMonth() + 1).padStart(2, '0');
      const zotrh = [];
      // Repères de paie de l'année (moteur officiel de l'Urssaf)
      try {
        const cur = await keyParameters(`01/${m}/${y}`), next = await keyParameters(`01/01/${y + 1}`);
        zotrh.push({ source: 'ZotRH', title: `SMIC horaire : ${String(cur.smic_hourly).replace('.', ',')} € brut · plafond mensuel de la Sécurité sociale : ${String(cur.pmss).replace('.', ',')} €`, date: `${y}-01-01T00:00:00.000Z`, summary: 'Valeurs en vigueur, issues du moteur officiel de l\'Urssaf utilisé par ZotRH.' });
        if (next.smic_hourly !== cur.smic_hourly || next.pmss !== cur.pmss) zotrh.push({ source: 'ZotRH', title: `Au 1er janvier ${y + 1} : SMIC horaire ${String(next.smic_hourly).replace('.', ',')} €, plafond de la Sécurité sociale ${String(next.pmss).replace('.', ',')} €`, date: now.toISOString(), summary: 'Nouvelles valeurs déjà publiées et intégrées au calcul des bulletins.' });
      } catch { /* moteur indisponible */ }
      // Convention collective (nouveaux textes détectés par la veille)
      if (ccn && req.user.company_id) {
        try { for (const a of ccn.alertsFor(req.user.company_id)) zotrh.push({ source: 'Convention collective', title: a.title, summary: a.detail, date: a.date }); } catch { /* veille indisponible */ }
      }
      const f = await feeds();
      const ex = q && req.user.company_id ? await extraItems(req.user.company_id) : { items: [], errors: [] };
      remember(f.items); remember(ex.items);
      const seen = new Set();
      const items = [...zotrh, ...f.items, ...ex.items].filter((x) => { const k = x.link || x.title; if (seen.has(k)) return false; seen.add(k); return true; })
        .map((x) => ({ ...x, themes: x.source === 'ZotRH' ? ['paie'] : x.source === 'Convention collective' ? ['paie', 'contrats'] : themesOf(x) }))
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      return ({ items, themes: Object.fromEntries(Object.entries(THEMES).map(([k, [l]]) => [k, l])), sources: [...FEEDS.map((x) => x.name), ...(q && req.user.company_id ? extraOf(req.user.company_id).map((x) => x.name) : [])],
        errors: [...f.errors, ...ex.errors], updated_at: f.at ? new Date(f.at).toISOString() : null });
    }
  }
}

module.exports = { register, parseFeed };
