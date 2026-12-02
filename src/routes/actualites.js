'use strict';
// Actualités (Aides et droits) : flux officiels (Service-Public.fr, rubrique professionnels) mis en cache,
// et nouvelles calculées par ZotRH (SMIC, plafond de la Sécurité sociale, convention collective).

const FEEDS = (process.env.ACTU_FEEDS || 'Service-Public.fr|https://www.service-public.fr/abonnements/rss/actu-actu-pro.rss')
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
    items.push({ source, title: title.slice(0, 200), link, date: d && !Number.isNaN(d.getTime()) ? d.toISOString() : null, summary: dec(get('description') || get('summary')).slice(0, 300) });
  }
  return items;
}

function register(app, ctx) {
  const { auth, clock, fetchImpl, ccn, keyParameters } = ctx;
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

  app.get('/api/actualites', auth, async (req, res, next) => {
    try {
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
      const items = [...zotrh, ...f.items].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      res.json({ items, sources: FEEDS.map((x) => x.name), errors: f.errors, updated_at: f.at ? new Date(f.at).toISOString() : null });
    } catch (err) { next(err); }
  });
}

module.exports = { register, parseFeed };
