'use strict';
// Lecture des dates d'un contrat, d'un avenant ou d'un document de fin de contrat (texte du PDF).
// Seules des formules précises sont retenues (« à compter du 01/09/2024 », « jusqu'au 31 août 2025 ») :
// une date isolée (date de signature, de naissance…) n'est jamais prise pour une date de contrat.

const MOIS = { janvier: 1, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12 };
const flat = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ');
const DATE = "(\\d{1,2})(?:er)?\\s?[/.\\- ]\\s?(\\d{1,2}|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\\s?[/.\\- ]\\s?((?:19|20)\\d{2})";

function toIso(d, m, y) {
  const mm = /^\d+$/.test(m) ? Number(m) : MOIS[m];
  const dd = Number(d);
  if (!mm || mm > 12 || !dd || dd > 31) return null;
  const iso = `${y}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  const t = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(t.getTime()) || t.getUTCDate() !== dd ? null : iso;
}
/** Première date qui suit l'une des formules (dans les 40 caractères). */
function after(text, words) {
  const re = new RegExp(`(?:${words})[^0-9]{0,40}?${DATE}`, 'g');
  for (const m of text.matchAll(re)) { const d = toIso(m[1], m[2], m[3]); if (d) return d; }
  return null;
}

const START = "a compter du|a partir du|prend(?:ra)? effet (?:le|au|a compter du)|debut(?:era)? (?:le|du contrat)|date de debut(?: du contrat)?|date d'entree|date d'embauche|embauche(?:e)? (?:le|a compter du)|commencera le|commence le|engage(?:e)? (?:a compter du|le)|du";
const END = "jusqu'au|prendra fin le|prend fin le|se terminera le|terminera le|date de fin(?: du contrat)?|fin du contrat(?: le| :)?|terme (?:le|au|fixe au)|echeance (?:le|au|du)|au";

/**
 * @returns {{ type: string|null, start: string|null, end: string|null, exit: string|null, renewal: boolean }}
 * type : CDI, CDD, APPRENTISSAGE, PROFESSIONNALISATION, STAGE. exit : date de sortie (certificat de travail, solde de tout compte).
 */
function readContract(rawText, kind = 'contrat') {
  const t = flat(rawText).slice(0, 60000);
  const out = { type: null, start: null, end: null, exit: null, renewal: false };
  if (!t.trim()) return out;
  if (/duree indeterminee|\bcdi\b/.test(t)) out.type = 'CDI';
  if (/duree determinee|\bcdd\b/.test(t) && !/transform\w* en (contrat a duree indeterminee|cdi)/.test(t)) out.type = 'CDD';
  if (/contrat d.?apprentissage/.test(t)) out.type = 'APPRENTISSAGE';
  if (/contrat de professionnalisation/.test(t)) out.type = 'PROFESSIONNALISATION';
  if (/convention de stage/.test(t)) out.type = 'STAGE';
  if (kind === 'avenant' && /transform\w* en (contrat a duree indeterminee|cdi)|devient (un )?(contrat a duree indeterminee|cdi)/.test(t)) out.type = 'CDI';
  out.renewal = kind === 'avenant' && /renouvel|prolong/.test(t);

  if (kind === 'fin_contrat') {
    // Certificat de travail : « employé(e) du 01/09/2023 au 31/08/2025 » ; solde de tout compte : « date de sortie »
    const m = t.match(new RegExp(`\\bdu\\s?${DATE}\\s?(?:au|jusqu'au)\\s?${DATE}`));
    if (m) { out.start = toIso(m[1], m[2], m[3]); out.exit = toIso(m[4], m[5], m[6]); }
    out.exit = out.exit || after(t, "date de sortie|date de fin de contrat|dernier jour (?:travaille|de travail|du contrat)|fin du contrat|quitte (?:l'entreprise|ses fonctions) le|jusqu'au");
    return out;
  }
  // Période « du … au … » (CDD, stage, apprentissage)
  const m = t.match(new RegExp(`(?:periode|contrat|stage|formation|conclu|duree)[^.]{0,80}?\\bdu\\s?${DATE}\\s?(?:au|jusqu'au)\\s?${DATE}`));
  if (m) { out.start = toIso(m[1], m[2], m[3]); out.end = toIso(m[4], m[5], m[6]); }
  out.start = out.start || after(t, START.replace('|du', ''));
  if (out.type !== 'CDI') out.end = out.end || after(t, END.replace('|au', ''));
  if (out.start && out.end && out.end < out.start) out.end = null;
  return out;
}

module.exports = { readContract, toIso };
