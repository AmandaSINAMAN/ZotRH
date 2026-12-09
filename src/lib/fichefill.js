'use strict';
// Informations de la fiche salarié lues dans ses documents : salaire brut de base (bulletin, contrat, avenant)
// et IBAN (RIB). Prudence : montant plausible, IBAN à la clé de contrôle valide, jamais celui de l'entreprise.

const { normalizeIban, isValidIban } = require('./iban');

const flat = (s) => String(s || '').replace(/[  ]/g, ' ').replace(/\s+/g, ' ');
const n = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** « 2 100,00 » / « 2100.00 » / « 2.100,00 » → 2100 */
function amount(s) {
  let t = String(s).replace(/[\s ]/g, '');
  if (/,\d{1,2}$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
  else if (/\.\d{3}$/.test(t)) t = t.replace(/\./g, '');
  const v = Number(t.replace(/[^\d.]/g, ''));
  return Number.isFinite(v) ? v : null;
}
const NUM = '(\\d{1,2}[\\s .]?\\d{3}(?:[.,]\\d{1,2})?|\\d{3,5}(?:[.,]\\d{1,2})?)';
const plausible = (v) => v != null && v >= 400 && v <= 25000;

/**
 * Salaire de base mensuel brut (en euros).
 * Bulletin : ligne « Salaire de base » (le montant est le dernier nombre de la ligne : base × taux = montant).
 * Contrat / avenant : « rémunération brute mensuelle de 2 100,00 € », « salaire mensuel brut : … ».
 */
function grossFrom(text, kind) {
  const v = grossRaw(text, kind);
  if (v == null) return null;
  // Le net à payer n'est jamais le salaire de base : montant identique au net du document écarté
  const net = netFrom(text);
  if (net != null && Math.abs(net - v) < 1) return null;
  return v;
}
function grossRaw(text, kind) {
  const t = flat(text), low = n(t);
  if (kind === 'bulletin') {
    const i = low.search(/salaire (de )?base|appointements|salaire mensuel/);
    if (i < 0) return null;
    // Nombres qui suivent l'intitulé, jusqu'à la ligne suivante (mot en lettres)
    const after = t.slice(i, i + 160).replace(/^[^\d]*/, '').split(/[A-Za-zÀ-ÿ]{4,}/)[0];
    const nums = [...after.matchAll(/\d{1,3}(?:[\s .]\d{3})*(?:[.,]\d{1,4})?/g)].map((m) => ({ raw: m[0], v: amount(m[0]) })).slice(0, 4);
    // Ligne complète « base × taux = montant » : le montant n'est retenu que si le calcul tombe juste
    for (let k = 0; k + 2 < nums.length; k++) {
      const [b, r, m] = nums.slice(k, k + 3);
      if (b.v > 0 && r.v > 0 && plausible(m.v) && /[.,]\d{2}$/.test(m.raw) && Math.abs(b.v * r.v - m.v) <= Math.max(1, m.v * 0.005)) return m.v;
    }
    // Sinon : un seul montant plausible sur la ligne, sans ambiguïté
    const money = nums.filter((x) => /[.,]\d{2}$/.test(x.raw) && plausible(x.v));
    return money.length === 1 ? money[0].v : null;
  }
  const re = new RegExp(`(?:remuneration|salaire|appointements)(?: de base)?(?: mensuel(?:le)?)?(?: brut(?:e)?)?(?: mensuel(?:le)?)?(?: forfaitaire)?(?: (?:de|d'un montant de|fixee a|s'eleve a|est fixee a|egale a))?\\s*[:=]?\\s*${NUM}\\s*(?:€|eur|euros)`, 'i');
  const m = re.exec(low);
  if (!m) return null;
  // Écarte un taux horaire ou un montant annuel
  const around = low.slice(m.index, m.index + m[0].length + 30);
  if (/horaire|de l.?heure|par heure|annuel|par an/.test(around)) return null;
  // « salaire net », « rémunération nette » : ce n'est pas le brut
  if (/\bnet(te)?\b/.test(low.slice(m.index, m.index + m[0].length + 12))) return null;
  const v = amount(m[1]);
  return plausible(v) ? v : null;
}

/** IBAN valide trouvé dans le texte (hors IBAN exclus, ex. celui de l'entreprise). */
function ibanFrom(text, exclude = []) {
  const ban = new Set(exclude.map(normalizeIban));
  const t = flat(text).toUpperCase();
  for (const m of t.matchAll(/\b([A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?)\b/g)) {
    // Essais du plus long au plus court (un mot collé à la fin n'invalide pas l'IBAN)
    const raw = normalizeIban(m[1]);
    for (let len = Math.min(34, raw.length); len >= 15; len--) {
      const c = raw.slice(0, len);
      if (isValidIban(c)) { if (!ban.has(c)) return c; break; }
    }
  }
  return null;
}

/**
 * Net d'un bulletin (en euros) : « Net à payer avant impôt sur le revenu », sinon « Net payé » / « Net à payer ».
 * Premier montant à deux décimales qui suit l'intitulé (sur la même ligne).
 */
function netFrom(text) {
  const t = flat(text), low = n(t);
  for (const re of [/net a payer avant impot( sur le revenu)?/, /net paye( en euros)?|net verse/, /net a payer/]) {
    const i = low.search(re);
    if (i < 0) continue;
    const after = t.slice(i, i + 140).replace(/^[^\d]*/, '');
    const m = after.match(/\d{1,3}(?:[\s .]\d{3})*[.,]\d{2}(?!\d)/);
    const v = m ? amount(m[0]) : null;
    if (v != null && v >= 50 && v <= 20000) return v;
  }
  return null;
}

module.exports = { grossFrom, netFrom, ibanFrom, amount };
