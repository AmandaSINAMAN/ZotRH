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
const ACCESSORIES = ['souris', 'badge', 'cle', 'rehausseur', 'tapis', 'pochette'];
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
function otherCell(text) {
  const out = {};
  const t = String(text || '').trim();
  if (!t) return out;
  const l = low(t);
  if (/(^|\s)(a|à) tout\b|elle a tout|il a tout/.test(l)) for (const k of ACCESSORIES) out[k] = { state: 'oui' };
  // Morceaux séparés par retour à la ligne, « / », virgule : « Veut … » = demandé
  // « Veut souris / Tapis » : la demande vaut pour toute la ligne qui suit
  const parts = [];
  for (const line of t.split(/\n/)) { let w = false; for (const p of line.split(/\/|,|;/).map(low).filter(Boolean)) { if (/\bveut\b|demande|souhaite/.test(p)) w = true; parts.push([p, w]); } }
  for (const [part, wants] of parts) {
    for (const it of ITEMS.filter((x) => ACCESSORIES.includes(x.key))) {
      if (it.re.test(part)) out[it.key] = { state: wants ? 'demande' : 'oui', note: /apprenti/.test(part) ? 'apprenti' : undefined };
    }
  }
  return out;
}

/** États du salarié à partir de ses lignes de matériel (suivi repris du tableau ou inventaire). */
function fromRecords(records) {
  const st = {};
  const set = (k, v) => { if (v && (!st[k] || st[k].state === 'non')) st[k] = v; };
  for (const r of records) {
    const title = String(r.title || '');
    const returned = ['restitue', 'perdu', 'hs'].includes(r.status);
    const body = title.replace(/^(t[eé]l[eé]phone|ordinateur)\s*:\s*/i, '');
    if (r.category === 'telephone' || /^t[eé]l[eé]phone\s*:/i.test(title)) { const c = /^(t[eé]l[eé]phone|ordinateur)\s*:/i.test(title) ? mainCell(body) : { state: 'oui', ref: r.ref }; if (c && !returned) set('telephone', { ...c, ref: c.ref || r.ref || null }); continue; }
    if (r.category === 'ordinateur' || /^ordinateur\s*:/i.test(title)) { const c = /^ordinateur\s*:/i.test(title) ? mainCell(body) : { state: 'oui', ref: r.ref }; if (c && !returned) set('ordinateur', { ...c, ref: c.ref || r.ref || null }); continue; }
    if (returned) continue;
    for (const [k, v] of Object.entries(otherCell(title))) set(k, v);
  }
  return st;
}

module.exports = { ITEMS, STATES, mainCell, otherCell, fromRecords };
