'use strict';
// Veille de la convention collective : la liste des textes (avenants, accords) publiée par le Code du travail
// numérique du ministère du Travail (code.travail.gouv.fr, données Légifrance/KALI, gratuit, sans clé).
// ZotRH compare chaque semaine la liste à la précédente et signale les nouveaux textes, en particulier
// les avenants « salaires minima », pour mettre à jour la grille.

const crypto = require('node:crypto');

const BASE = process.env.CDTN_URL || 'https://code.travail.gouv.fr';
const UA = { 'User-Agent': 'ZotRH (veille conventionnelle)', Accept: 'text/html,application/json' };
const dec = (s) => s.replace(/&#x27;|&#39;|\\u0027/g, "'").replace(/&quot;|\\"/g, '"').replace(/&amp;/g, '&').replace(/&nbsp;| /g, ' ');

/** Titres des textes et identifiants d'articles présents dans la page de la convention. */
function parsePage(html) {
  const text = dec(String(html || ''));
  const re = /(Avenant|Accord|Annexe|Arrêté|Protocole) (?:n° ?\d+ )?du \d{1,2}(?:er)? [a-zéû]+ \d{4}[^"<\\\n]{0,180}/g;
  const texts = [...new Set((text.match(re) || []).map((t) => t.replace(/\s+/g, ' ').trim().replace(/[,;.\s]+$/, '')))].sort();
  const articles = [...new Set(text.match(/KALIARTI\d{12}/g) || [])].sort();
  return { texts, articles };
}

/** Photographie actuelle de la convention (titre, liens, textes, empreinte). */
async function snapshot(idcc, fetchImpl) {
  const r = await fetchImpl(`${BASE}/api/idcc?q=${encodeURIComponent(idcc)}`, { headers: UA });
  if (!r.ok) throw new Error(`recherche indisponible (${r.status})`);
  const hit = ((await r.json()).hits?.hits || []).map((h) => h._source).find((x) => String(x.num) === String(Number(idcc)));
  if (!hit) throw new Error(`convention ${idcc} introuvable`);
  const pageUrl = `${BASE}/convention-collective/${hit.slug}`;
  const p = await fetchImpl(pageUrl, { headers: UA });
  if (!p.ok) throw new Error(`page de la convention indisponible (${p.status})`);
  const { texts, articles } = parsePage(await p.text());
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify([texts, articles])).digest('hex');
  return { idcc: String(idcc), title: hit.title, short: hit.shortTitle || null, url: pageUrl, legifrance: hit.url || null, texts, articles: articles.length, article_ids: articles, fingerprint };
}

/** Différences entre deux photographies ; message pour l'administrateur. */
function compare(prev, cur) {
  if (!prev || prev.idcc !== cur.idcc) return null; // première vérification : référence, pas d'alerte
  if (prev.fingerprint === cur.fingerprint) return null;
  const added = cur.texts.filter((t) => !prev.texts.includes(t));
  const removed = prev.texts.filter((t) => !cur.texts.includes(t));
  const prevIds = new Set(prev.article_ids || []);
  const newArticles = (cur.article_ids || []).filter((x) => !prevIds.has(x)).length;
  const salaires = added.find((t) => /salaires? minima|salaires? minimaux|grille.*salaire|rémunération.*minimale/i.test(t));
  return { added, removed, new_articles: newArticles, salaires: salaires || null };
}

module.exports = { parsePage, snapshot, compare, BASE };
