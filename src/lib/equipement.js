'use strict';
// Tableau « oui / non » du matériel par salarié, à partir des cellules d'un tableau de suivi
// (« OK », « OK - S4N0CX00V25714D », « Perso - Attestation signé », « Souris / Badge portail / Clef »,
// « Veut souris », « à tout », « Reprend celui de … »).

const ITEMS = [
  { key: 'telephone', label: 'Téléphone', re: /t[eé]l[eé]phone|\btel\b|portable|smartphone/ },
  { key: 'ordinateur', label: 'Ordinateur', re: /ordi|ordinateur|pc\b|laptop/ },
  { key: 'souris', label: 'Souris', re: /souris/ },
  { key: 'badge', label: 'Badge portail', re: /badge/ },
  { key: 'cle', label: 'Clé', re: /\bcl[eé]f?s?\b/ },
  { key: 'rehausseur', label: 'Réhausseur', re: /r[eé]?hausseur/ },
  { key: 'tapis', label: 'Tapis de bureau', re: /tapis/ },
  { key: 'pochette', label: 'Pochette ordinateur', re: /pochette|sacoche|housse/ },
];
const MAIN = ['telephone', 'ordinateur'];
const ACCESSORIES = ['souris', 'badge', 'cle', 'rehausseur', 'tapis', 'pochette'];
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** Colonne ajoutée par l'administrateur : reconnue par les mots de son intitulé (« Casque audio » → casque). */
function custom(label) {
  const words = norm(label).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !['les', 'des', 'pour', 'avec'].includes(w));
  const key = norm(label).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'materiel';
  return { key, label: String(label).trim().slice(0, 40), re: words.length ? new RegExp(words.map((w) => w.replace(/s$/, '')).join('|')) : /^$/, custom: true };
}
/** Colonnes de la structure : liste enregistrée (intitulés), sinon les colonnes par défaut. */
function itemsOf(saved) {
  if (!Array.isArray(saved) || !saved.length) return ITEMS;
  return saved.map((x) => ITEMS.find((i) => i.key === x.key) ? { ...ITEMS.find((i) => i.key === x.key), label: x.label || ITEMS.find((i) => i.key === x.key).label } : custom(x.label || x.key));
}
const STATES = { oui: 'Oui', non: 'Non', demande: 'Demandé', perso: 'Personnel', autre: 'Autre' };
const low = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Cellule d'une colonne « Téléphone » ou « Ordinateur ». */
function mainCell(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  const l = low(t);
  if (/^perso/.test(l)) return { state: 'perso', note: t };
  if (/^ok\b/.test(l)) { const ref = (/^ok\s*[-–:]\s*(.+)$/i.exec(t) || [])[1]?.trim(); return { state: 'oui', ref: ref || null }; }
  if (/^(oui|x|remis|fourni)/.test(l)) return { state: 'oui' };
  if (/^(non|aucun|pas)/.test(l)) return { state: 'non' };
  if (/reprend/.test(l)) return { state: 'oui', note: t };
  return { state: 'autre', note: t };
}

/** Cellule « Autre matériel pro » : un état par accessoire. */
function otherCell(text, items = ITEMS) {
  const acc = items.filter((x) => !MAIN.includes(x.key));
  const out = {};
  const t = String(text || '').trim();
  if (!t) return out;
  const l = low(t);
  if (/(^|\s)(a|à) tout\b|elle a tout|il a tout/.test(l)) for (const it of acc.filter((x) => ACCESSORIES.includes(x.key))) out[it.key] = { state: 'oui' };
  // Morceaux séparés par retour à la ligne, « / », virgule : « Veut … » = demandé
  // « Veut souris / Tapis » : la demande vaut pour toute la ligne qui suit
  const parts = [];
  for (const line of t.split(/\n/)) { let w = false; for (const p of line.split(/\/|,|;/).map(low).filter(Boolean)) { if (/\bveut\b|demande|souhaite/.test(p)) w = true; parts.push([p, w]); } }
  for (const [part, wants] of parts) {
    for (const it of acc) {
      if (it.re.test(norm(part)) || it.re.test(part)) out[it.key] = { state: wants ? 'demande' : 'oui', note: /apprenti/.test(part) ? 'apprenti' : undefined };
    }
  }
  return out;
}

/** États du salarié à partir de ses lignes de matériel (suivi repris du tableau ou inventaire). */
function fromRecords(records, items = ITEMS) {
  const st = {};
  const set = (k, v) => { if (v && (!st[k] || st[k].state === 'non')) st[k] = v; };
  for (const r of records) {
    const title = String(r.title || '');
    const returned = ['restitue', 'perdu', 'hs'].includes(r.status);
    const body = title.replace(/^(t[eé]l[eé]phone|ordinateur)\s*:\s*/i, '');
    if (r.category === 'telephone' || /^t[eé]l[eé]phone\s*:/i.test(title)) { const c = /^(t[eé]l[eé]phone|ordinateur)\s*:/i.test(title) ? mainCell(body) : { state: 'oui', ref: r.ref }; if (c && !returned) set('telephone', { ...c, ref: c.ref || r.ref || null }); continue; }
    if (r.category === 'ordinateur' || /^ordinateur\s*:/i.test(title)) { const c = /^ordinateur\s*:/i.test(title) ? mainCell(body) : { state: 'oui', ref: r.ref }; if (c && !returned) set('ordinateur', { ...c, ref: c.ref || r.ref || null }); continue; }
    if (returned) continue;
    for (const [k, v] of Object.entries(otherCell(title, items))) set(k, v);
  }
  return st;
}

module.exports = { ITEMS, STATES, MAIN, mainCell, otherCell, fromRecords, itemsOf, custom };
