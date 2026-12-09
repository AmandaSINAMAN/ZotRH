'use strict';
// Dépôt des bulletins : lecture du PDF global du gestionnaire de paie, rattachement
// de chaque page à un salarié (matricule en priorité, puis nom et prénom), découpage.

const { PDFDocument } = require('pdf-lib');

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

/** Texte de chaque page. */
async function extractPages(buffer) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, useSystemFonts: false, verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push({ page: i, text: content.items.map((it) => it.str).join(' ') });
  }
  await doc.destroy();
  return pages;
}

/** Période « YYYY-MM » lue dans « du 01/11/2026 au 30/11/2026 ». */
function findPeriod(text) {
  // Plusieurs « du … au … » peuvent figurer sur un bulletin (période de paie, période de congés, arrêt…) :
  // on retient une période d'un mois au plus, de préférence celle annoncée par « période » ou « paie ».
  const re = /du\s+(\d{2})\/(\d{2})\/(\d{4})\s+au\s+(\d{2})\/(\d{2})\/(\d{4})/gi;
  const found = [];
  let m;
  while ((m = re.exec(String(text || '')))) {
    const a = Date.UTC(+m[3], +m[2] - 1, +m[1]), b = Date.UTC(+m[6], +m[5] - 1, +m[4]);
    if (!(b >= a) || b - a > 31 * 86400000) continue;
    const before = String(text).slice(Math.max(0, m.index - 40), m.index);
    found.push({ p: `${m[6]}-${m[5]}`, pref: /p[ée]riode|paie|bulletin/i.test(before) });
  }
  return (found.find((x) => x.pref) || found[0])?.p || null;
}

/**
 * Net payé au salarié lu sur un bulletin (« Net à payer », « Net payé », « Net à payer au salarié »),
 * en excluant le « net à payer avant impôt ». Le dernier montant de la page est retenu (bas du bulletin).
 * @returns {number|null} montant en centimes
 */
function findNetPaid(text) {
  const re = /net\s+(?:a|à)?\s*pay(?:er|é|e)(?!\s+avant)(?:\s+(?:au|du)\s+salari[ée]+)?(?:\s+en\s+euros)?\s*:?\s*(?:€\s*)?(-?\d{1,3}(?:[\s.\u202f\u00a0]?\d{3})*[.,]\d{2})/gi;
  let m, last = null;
  while ((m = re.exec(String(text || '')))) last = m[1];
  if (last == null) return null;
  const n = Number(last.replace(/[\s\u202f\u00a0]/g, '').replace(/\.(?=\d{3}(?:[.,]|$))/g, '').replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n < 100000 ? Math.round(n * 100) : null;
}

/**
 * Rattache une page à un salarié.
 * @returns {{employee_id:number|null, method:'matricule'|'nom'|null, ambiguous:boolean}}
 */
/** Matricule lu sur un bulletin : le code peut suivre le libellé, ou venir après un bloc de libellés (« Matricule N° sécurité soc Emploi … 000020 »). */
function findMatricule(text) {
  const mat = /matricule[^0-9]{0,200}?(\d[A-Z0-9-]{1,19})\b/i.exec(String(text || ''));
  // Un n° de sécurité sociale (13 à 15 chiffres) n'est jamais un matricule
  return mat && !/^\d{13,15}$/.test(mat[1]) ? mat[1] : null;
}

function matchPage(text, employees) {
  const mat = findMatricule(text);
  if (mat) {
    const found = employees.filter((e) => e.matricule && norm(e.matricule) === norm(mat));
    if (found.length === 1) return { employee_id: found[0].id, method: 'matricule', ambiguous: false, matricule: mat };
  }
  const t = ` ${norm(text)} `;
  const found = employees.filter((e) => t.includes(` ${norm(e.last_name)} `) && t.includes(` ${norm(e.first_name)} `));
  if (found.length === 1) return { employee_id: found[0].id, method: 'nom', ambiguous: false, matricule: mat };
  // Même nom sur plusieurs fiches (fiche en double, ancienne fiche) : on retient la seule fiche « vivante »
  // (en poste, dans l'effectif) s'il n'y en a qu'une ; sinon, choix laissé à l'administrateur
  const live = found.filter((e) => e.active !== 0 && !e.hors_effectif && !e.exit_date);
  if (found.length > 1 && live.length === 1) return { employee_id: live[0].id, method: 'nom', ambiguous: false, matricule: mat };
  return { employee_id: null, method: null, ambiguous: found.length > 1, matricule: mat, candidates: found.map((e) => e.id) };
}

/**
 * Découpe le PDF : un fichier par suite de pages consécutives du même salarié.
 * @param {Array<{page:number, employee_id:number}>} assignments
 * @returns {Promise<Array<{employee_id:number, pages:number[], bytes:Buffer}>>}
 */
async function splitByEmployee(buffer, assignments) {
  const src = await PDFDocument.load(buffer);
  const sorted = [...assignments].sort((a, b) => a.page - b.page);
  const groups = [];
  for (const a of sorted) {
    const last = groups[groups.length - 1];
    if (last && last.employee_id === a.employee_id && last.pages[last.pages.length - 1] === a.page - 1) last.pages.push(a.page);
    else groups.push({ employee_id: a.employee_id, pages: [a.page] });
  }
  for (const g of groups) {
    const out = await PDFDocument.create();
    const copied = await out.copyPages(src, g.pages.map((p) => p - 1));
    copied.forEach((p) => out.addPage(p));
    g.bytes = Buffer.from(await out.save());
  }
  return groups;
}

module.exports = { extractPages, findPeriod, findNetPaid, findMatricule, matchPage, splitByEmployee, norm };
