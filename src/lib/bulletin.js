'use strict';
// Bulletin de paie PDF au format « clarifié » (arrêté du 25 février 2016, art. R3243-1 et suivants).

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const fmt = (n) => (n == null || n === '' ? '' : Number(n).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const fmt4 = (n) => (n == null || n === '' ? '' : Number(n).toLocaleString('fr-FR', { minimumFractionDigits: 4, maximumFractionDigits: 4 }));
// Polices standard PDF : alphabet latin courant uniquement (espaces fines remplacées)
const safe = (t) => String(t ?? '').replace(/[  ]/g, ' ').replace(/[–—]/g, '-').replace(/[^\x20-\x7E -ÿ’€]/g, '');
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
/** Modèles de bulletin proposés (présentation seulement : le contenu légal est identique). */
const MODELS = {
  classique: 'Classique : bandeau de couleur, tableau détaillé',
  moderne: 'Moderne : en-tête aéré, couleur en accent, encadrés arrondis',
  sobre: 'Sobre : noir et blanc, idéal à imprimer',
  compact: 'Compact : lignes resserrées pour les bulletins chargés',
};
function styleOf(company) {
  let st = {}; try { st = JSON.parse(company?.bulletin_style || '{}') || {}; } catch { st = {}; }
  const model = MODELS[st.model] ? st.model : 'classique';
  const color = /^#[0-9a-f]{6}$/i.test(st.color || '') ? st.color : '#6e1c2b';
  return { model, color, show_cost: st.show_cost !== false, show_leave: st.show_leave !== false, show_engine: st.show_engine !== false };
}
const hex = (h) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const tint = (h, k) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255); return rgb(...c.map((x) => 1 - (1 - x) * k)); };

const CONTRACTS = { CDI: 'CDI', CDD: 'CDD', APPRENTISSAGE: "Contrat d'apprentissage", STAGE: 'Convention de stage' };

/**
 * @param {object} p { company, employee, slip (résultat de computePayslip), draft:boolean, leaveBalance }
 * @returns {Promise<Buffer>}
 */
async function renderBulletin({ company, employee, slip, draft = false, leaveBalance = null }) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const st = styleOf(company), sober = st.model === 'sobre', compact = st.model === 'compact', modern = st.model === 'moderne';
  const accent = sober ? rgb(0.15, 0.15, 0.15) : hex(st.color);
  const bordeaux = accent, brown = sober ? rgb(0.2, 0.2, 0.2) : rgb(0.42, 0.29, 0.2), grey = rgb(0.4, 0.37, 0.35), line = rgb(0.85, 0.8, 0.75);
  const headFill = sober ? rgb(0.93, 0.93, 0.93) : modern ? tint(st.color, 0.08) : rgb(0.95, 0.92, 0.88);
  const netFill = sober ? rgb(0.9, 0.9, 0.9) : modern ? tint(st.color, 0.14) : rgb(0.89, 0.93, 0.91);
  const LH = compact ? 9.5 : 11, FS = compact ? 7.5 : 8;
  const T = (text, x, y, o = {}) => page.drawText(safe(text), { x, y, size: o.size || FS, font: o.bold ? bold : font, color: o.color || rgb(0.09, 0.07, 0.07) });
  const R = (text, xRight, y, o = {}) => { const s = safe(text); const w = (o.bold ? bold : font).widthOfTextAtSize(s, o.size || 8); T(s, xRight - w, y, o); };
  const [y0, m0] = slip.period.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y0, m0, 0)).getUTCDate();

  if (draft) page.drawText('PAIE A BLANC - NE PAS DIFFUSER', { x: 70, y: 380, size: 34, font: bold, color: rgb(0.85, 0.75, 0.75), rotate: { type: 'degrees', angle: 35 }, opacity: 0.5 });

  // En-tête (selon le modèle choisi ; le logo est apposé ensuite en haut à droite)
  const periodTxt = `Période du 01/${String(m0).padStart(2, '0')}/${y0} au ${lastDay}/${String(m0).padStart(2, '0')}/${y0}`;
  let y = 795;
  if (modern || sober) {
    page.drawRectangle({ x: 25, y: 806, width: 4, height: 24, color: accent });
    T('Bulletin de paie', 36, 818, { size: 15, bold: true, color: accent });
    T(periodTxt, 36, 807, { size: 8.5, color: grey });
    page.drawLine({ start: { x: 25, y: 800 }, end: { x: 570, y: 800 }, thickness: modern ? 1.2 : 0.6, color: modern ? tint(st.color, 0.35) : rgb(0.6, 0.6, 0.6) });
    y = 786;
  } else {
    page.drawRectangle({ x: 0, y: 812, width: 595, height: 30, color: bordeaux });
    T('BULLETIN DE PAIE', 30, 822, { size: 13, bold: true, color: rgb(1, 1, 1) });
    R(periodTxt, 565, 822, { size: 9, color: rgb(1, 1, 1) });
  }
  T(company.name, 30, y, { size: 10, bold: true });
  T(`${employee.first_name} ${employee.last_name.toUpperCase()}`, 320, y, { size: 10, bold: true });
  y -= 12;
  const left = [company.address, `SIRET ${company.siret || ''}`, company.ape ? `Code APE ${company.ape}` : null,
    company.idcc ? `Convention collective : IDCC ${company.idcc}${company.idcc === '1516' ? ' (organismes de formation)' : ''}` : null].filter(Boolean);
  const right = [`Matricule ${employee.matricule || '-'}`, `Emploi : ${employee.job_title || '-'}`,
    `Contrat : ${CONTRACTS[employee.contract_type] || employee.contract_type}${employee.cadre ? ' - cadre' : ' - non cadre'}`,
    employee.classification ? `Classification : ${employee.classification}` : null,
    `Entrée le ${employee.start_date.split('-').reverse().join('/')}${employee.end_date ? ` - fin le ${employee.end_date.split('-').reverse().join('/')}` : ''}`,
    `Durée du travail : ${fmt(slip.parameters.monthly_hours)} h par mois`].filter(Boolean);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if (left[i]) T(left[i], 30, y, { color: grey });
    if (right[i]) T(right[i], 320, y, { color: grey });
    y -= LH;
  }
  y -= 6;

  // Tableau
  const cols = { label: 30, base: 300, rate: 350, sal: 410, rateP: 470, pat: 565 };
  const head = () => {
    page.drawRectangle({ x: 25, y: y - 4, width: 545, height: 14, color: headFill });
    T('Éléments de paie', cols.label, y, { bold: true, color: brown });
    T('(retenues en positif, allègements en négatif)', cols.label + 75, y, { size: 6.5, color: grey });
    R('Base', cols.base + 20, y, { bold: true, color: brown }); R('Taux', cols.rate + 25, y, { bold: true, color: brown });
    R('Part salarié', cols.sal + 25, y, { bold: true, color: brown }); R('Part employeur', cols.pat, y, { bold: true, color: brown });
    y -= 16;
  };
  head();
  for (const g of slip.gross) {
    T(g.label, cols.label, y); if (g.base != null) R(fmt(g.base), cols.base + 20, y); if (g.rate != null) R(fmt4(g.rate), cols.rate + 25, y);
    R(fmt(g.amount), cols.sal + 25, y); y -= LH;
  }
  page.drawLine({ start: { x: 25, y: y + 6 }, end: { x: 570, y: y + 6 }, thickness: 0.5, color: line });
  T('SALAIRE BRUT', cols.label, y - 2, { bold: true, size: 9 }); R(fmt(slip.brut), cols.sal + 25, y - 2, { bold: true, size: 9 });
  y -= 18;
  let group = null;
  for (const l of slip.lines) {
    if (l.group !== group) { group = l.group; T(group, cols.label, y, { bold: true, color: bordeaux }); y -= LH; }
    T(l.label.length > 70 ? `${l.label.slice(0, 68)}…` : l.label, cols.label + 8, y);
    if (l.employee) R(fmt(l.employee), cols.sal + 25, y);
    if (l.employer) R(fmt(l.employer), cols.pat, y);
    y -= LH;
  }
  page.drawLine({ start: { x: 25, y: y + 6 }, end: { x: 570, y: y + 6 }, thickness: 0.5, color: line });
  T('TOTAL DES COTISATIONS ET CONTRIBUTIONS', cols.label, y - 2, { bold: true });
  R(fmt(slip.totals.employee), cols.sal + 25, y - 2, { bold: true }); R(fmt(slip.totals.employer), cols.pat, y - 2, { bold: true });
  y -= 22;

  // Nets
  const box = (label, value, big) => {
    if (big) page.drawRectangle({ x: 25, y: y - 5, width: 545, height: 17, color: netFill, ...(modern ? { borderColor: accent, borderWidth: 0.8 } : {}) });
    T(label, cols.label, y, { bold: true, size: big ? 10 : 9 }); R(`${fmt(value)} €`, cols.pat, y, { bold: true, size: big ? 11 : 9 });
    y -= big ? 22 : 14;
  };
  box('Montant net social', slip.totals.net_social);
  const detail = slip.totals.expense_lines || [];
  const otherExpenses = Math.round((slip.totals.expenses - detail.reduce((a, l) => a + l.amount, 0)) * 100) / 100;
  for (const l of detail) { T(l.label, cols.label, y); R(fmt(l.amount), cols.pat, y); y -= 12; }
  if (slip.totals.ijss_net) { T('Indemnités journalières nettes (subrogation)', cols.label, y); R(fmt(slip.totals.ijss_net), cols.pat, y); y -= 12; }
  for (const [label, val, sign] of [['Frais professionnels remboursés', otherExpenses > 0.004 ? otherExpenses : 0, 1], ['Avantage en nature (déjà fourni)', slip.totals.aen_deduction, -1],
    ['Titres-restaurant (part salariale)', slip.totals.meals, -1]]) {
    if (!val) continue;
    T(label, cols.label, y); R(`${sign < 0 ? '-' : ''}${fmt(val)}`, cols.pat, y); y -= 12;
  }
  // Retenues sur le net : chaque élément sous son nom (participation véhicule…), le reste en acompte
  const netLines = slip.totals.advance_lines || [];
  for (const l of netLines) { T(l.label, cols.label, y); R(`-${fmt(l.amount)}`, cols.pat, y); y -= 12; }
  const acompte = Math.round(((slip.totals.advance || 0) - netLines.reduce((a, l) => a + l.amount, 0)) * 100) / 100;
  if (acompte > 0.004) { T('Acompte déjà versé', cols.label, y); R(`-${fmt(acompte)}`, cols.pat, y); y -= 12; }
  // Net à payer avant impôt : ce qui revient au salarié, avantage en nature et retenues déjà déduits (comme sur un bulletin classique)
  y -= 4;
  box('NET À PAYER AVANT IMPÔT SUR LE REVENU', slip.totals.net_to_pay ?? Math.round((slip.totals.net_paid + slip.totals.pas) * 100) / 100, true);
  T(`Impôt sur le revenu prélevé à la source - base ${fmt(slip.totals.pas_base)} €, taux ${fmt(slip.totals.pas_rate)} %${slip.totals.pas_neutral ? ' (taux non personnalisé)' : ''}`, cols.label, y);
  R(fmt(slip.totals.pas), cols.pat, y); y -= 12;
  T(`Net imposable : ${fmt(slip.totals.net_taxable)} €`, cols.label, y, { color: grey }); y -= 14;
  box(`NET PAYÉ (virement le ${lastDay}/${String(m0).padStart(2, '0')}/${y0})`, slip.totals.net_paid, true);
  y -= 2;
  if (st.show_cost) T(`Coût total employeur : ${fmt(slip.totals.employer_cost)} €`, cols.label, y, { color: grey });
  if (st.show_cost && slip.totals.exonerations) R(`dont allègements de cotisations : ${fmt(slip.totals.exonerations)} €`, cols.pat, y, { color: grey });
  y -= 12;
  if (leaveBalance != null && st.show_leave) { T(`Congés payés : solde ${fmt(leaveBalance)} jours ouvrables`, cols.label, y, { color: grey }); y -= 12; }
  if (slip.regime) { T(`Régime : ${slip.regime}`, cols.label, y, { color: grey }); y -= 12; }

  // Mentions obligatoires
  const foot = [
    'Dans votre intérêt et pour vous aider à faire valoir vos droits, conservez ce bulletin de paie sans limitation de durée.',
    'Rubrique dédiée au bulletin de paie sur le portail www.service-public.fr.',
    st.show_engine ? `Calcul : ZotRH, moteur de cotisations officiel « modèle social » Urssaf / beta.gouv (version ${slip.engine.version}).` : null,
  ].filter(Boolean);
  let fy = 40;
  for (const t of foot) { T(t, 30, fy, { size: 7, color: grey }); fy -= 9; }
  return Buffer.from(await pdf.save());
}

module.exports = { renderBulletin, MONTHS, MODELS, styleOf };
