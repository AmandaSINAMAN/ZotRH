'use strict';
// Complémentaire santé d'entreprise : cas de dispense d'adhésion prévus par la loi et formulaires PDF
// (demande d'affiliation ou demande de dispense), signés électroniquement par le salarié dans ZotRH.

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

/**
 * Cas de dispense. `acte` = le cas n'est possible que s'il est prévu par l'acte de mise en place
 * (décision unilatérale de l'employeur ou accord) : l'administrateur choisit ceux qui s'appliquent.
 * `proof` = justificatif exigé ; `until` = date de fin à indiquer ; `annual` = justificatif à renouveler chaque année.
 */
const CASES = {
  cdd_court: { label: "CDD ou contrat d'apprentissage de moins de 12 mois", ref: 'art. R242-1-6, 2° a) du Code de la sécurité sociale', acte: true, proof: false, contracts: ['CDD', 'APPRENTISSAGE'], maxMonths: 12 },
  cdd_long: { label: "CDD ou contrat d'apprentissage d'au moins 12 mois, et je suis déjà couvert(e) par une complémentaire santé individuelle", ref: 'art. R242-1-6, 2° b) du Code de la sécurité sociale', acte: true, proof: true, contracts: ['CDD', 'APPRENTISSAGE'] },
  temps_partiel: { label: 'Temps partiel ou apprentissage : ma cotisation représenterait au moins 10 % de mon salaire brut', ref: 'art. R242-1-6, 2° c) du Code de la sécurité sociale', acte: true, proof: false },
  css: { label: 'Je bénéficie de la complémentaire santé solidaire (C2S)', ref: 'art. L911-7 III et D911-2 du Code de la sécurité sociale', proof: true, until: 'Fin de mes droits à la C2S' },
  contrat_individuel: { label: "J'étais déjà couvert(e) par une complémentaire santé individuelle à mon embauche (dispense jusqu'à son échéance)", ref: 'art. D911-2 du Code de la sécurité sociale', proof: true, until: 'Échéance de mon contrat individuel' },
  autre_collectif: { label: 'Je suis déjà couvert(e) par une mutuelle collective obligatoire, y compris comme ayant droit (conjoint, concubin, partenaire de PACS, parent)', ref: 'art. D911-2 du Code de la sécurité sociale', proof: true, annual: true },
  multi_employeurs: { label: "J'ai plusieurs employeurs et je suis déjà couvert(e) par la mutuelle obligatoire de l'un d'eux", ref: 'art. D911-2 du Code de la sécurité sociale', proof: true, annual: true },
  cdd_3mois: { label: 'CDD ou contrat de mission de 3 mois maximum, et je suis couvert(e) par une complémentaire santé responsable individuelle', ref: 'art. L911-7-1 et D911-6 du Code de la sécurité sociale', proof: true },
};

const RELATIONS = { conjoint: 'Conjoint, concubin ou partenaire de PACS', enfant: 'Enfant à charge', autre: 'Autre ayant droit' };

/** Nombre de mois (arrondi au supérieur) entre deux dates AAAA-MM-JJ. */
function monthsBetween(a, b) {
  const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = b.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1) + (d2 >= d1 ? 1 : 0);
}

/**
 * Vérifie qu'un cas de dispense est possible pour ce salarié. Renvoie un message d'erreur, ou null.
 * @param {object} c entreprise (mutuelle_cents, mutuelle_employer_pct, mutuelle_info)
 */
function checkCase(key, employee, company, info) {
  const k = CASES[key];
  if (!k) return 'Cas de dispense inconnu';
  if (k.acte && info.dispenses_acte && !info.dispenses_acte.includes(key)) return "Ce cas de dispense n'est pas prévu par l'acte de mise en place de la mutuelle de votre entreprise";
  if (k.contracts && !k.contracts.includes(employee.contract_type)) return 'Ce cas ne concerne que les CDD et les contrats d\'apprentissage';
  if (key === 'cdd_court') {
    if (!employee.end_date) return 'Date de fin de contrat inconnue : contactez le service RH';
    if (monthsBetween(employee.start_date, employee.end_date) >= 12) return 'Votre contrat dure 12 mois ou plus : ce cas ne s\'applique pas';
  }
  if (key === 'cdd_long' && employee.end_date && monthsBetween(employee.start_date, employee.end_date) < 12) return 'Votre contrat dure moins de 12 mois : choisissez le cas « moins de 12 mois »';
  if (key === 'cdd_3mois') {
    if (employee.contract_type !== 'CDD') return 'Ce cas ne concerne que les CDD';
    if (!employee.end_date || monthsBetween(employee.start_date, employee.end_date) > 3) return 'Votre contrat dépasse 3 mois';
  }
  if (key === 'temps_partiel') {
    const share = employeeShareCents(company);
    if (!(employee.weekly_hours < 35 || employee.contract_type === 'APPRENTISSAGE')) return 'Ce cas ne concerne que les temps partiels et les apprentis';
    if (share == null || !employee.base_salary_cents) return 'Cotisation ou salaire inconnu : le service RH doit les renseigner';
    if (share < employee.base_salary_cents * 0.10) return `Votre part de cotisation (${(share / 100).toFixed(2).replace('.', ',')} €) est inférieure à 10 % de votre salaire brut : ce cas ne s'applique pas`;
  }
  return null;
}

/** Part salariale mensuelle de la cotisation (centimes), ou null si inconnue. */
function employeeShareCents(company) {
  if (company.mutuelle_cents == null) return null;
  return Math.round(company.mutuelle_cents * (100 - (company.mutuelle_employer_pct ?? 50)) / 100);
}

const safe = (t) => String(t ?? '').replace(/[  ]/g, ' ').replace(/[–—]/g, '-').replace(/[^\x0A\x20-\x7E -ÿ’€]/g, '');
const frDate = (d) => (d ? d.split('-').reverse().join('/') : '');

/**
 * PDF de la demande. p = { kind: 'affiliation'|'dispense', company, info, employee, request, signedAt, signerEmail }
 */
async function renderRequest({ kind, company, info, employee, request, signedAt, signerEmail }) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const bordeaux = rgb(0.43, 0.11, 0.17), grey = rgb(0.4, 0.37, 0.35), ink = rgb(0.09, 0.07, 0.07);
  const page = pdf.addPage([595, 842]);
  let y = 790;
  const write = (text, o = {}) => {
    const f = o.bold ? bold : font, size = o.size || 10, width = o.width || 515;
    for (const para of safe(text).split('\n')) {
      let line = '';
      const flush = () => { page.drawText(line, { x: o.x || 40, y, size, font: f, color: o.color || ink }); y -= size * 1.45; line = ''; };
      for (const w of para.split(/\s+/)) { const t = line ? `${line} ${w}` : w; if (f.widthOfTextAtSize(t, size) > width && line) { flush(); line = w; } else line = t; }
      flush();
    }
  };
  write(company.name, { bold: true, size: 12 });
  if (company.address) write(company.address, { color: grey, size: 9 });
  if (company.siret) write(`SIRET ${company.siret}`, { color: grey, size: 9 });
  y -= 10;
  write(kind === 'affiliation' ? "DEMANDE D'AFFILIATION A LA COMPLEMENTAIRE SANTE D'ENTREPRISE" : "DEMANDE DE DISPENSE D'ADHESION A LA COMPLEMENTAIRE SANTE D'ENTREPRISE", { bold: true, size: 13, color: bordeaux });
  y -= 4;
  if (info.organisme) write(`Organisme : ${info.organisme}${info.contrat ? ` - contrat n° ${info.contrat}` : ''}`, { color: grey });
  y -= 8;
  write('Salarié(e)', { bold: true, color: bordeaux });
  write(`${employee.first_name} ${employee.last_name.toUpperCase()}${employee.matricule ? ` - matricule ${employee.matricule}` : ''}`);
  write(`${employee.job_title || ''}${employee.job_title ? ' - ' : ''}contrat ${employee.contract_type}${employee.start_date ? ` depuis le ${frDate(employee.start_date)}` : ''}${employee.end_date ? `, jusqu'au ${frDate(employee.end_date)}` : ''}`);
  y -= 8;
  if (kind === 'affiliation') {
    write('Demande', { bold: true, color: bordeaux });
    write(`Je demande mon affiliation au contrat collectif et obligatoire de complémentaire santé de l'entreprise à compter du ${frDate(request.effective_date)}.`);
    if (request.formula) write(`Formule choisie : ${request.formula}`);
    const b = request.beneficiaries || [];
    if (b.length) {
      y -= 4; write('Ayants droit à couvrir', { bold: true, color: bordeaux });
      for (const x of b) write(`- ${RELATIONS[x.relation] || x.relation} : ${x.first_name} ${x.last_name}${x.birth_date ? `, né(e) le ${frDate(x.birth_date)}` : ''}`);
    }
    if (request.previous === 'dispense') { y -= 4; write("J'étais dispensé(e) d'adhésion : je renonce à cette dispense et demande à adhérer."); }
  } else {
    const k = CASES[request.dispense_case];
    write('Motif de la dispense', { bold: true, color: bordeaux });
    write(`${k.label} (${k.ref}).`);
    if (request.coverage_until) write(`${k.until || 'Date de fin'} : ${frDate(request.coverage_until)}`);
    if (request.organisme_autre) write(`Couverture actuelle : ${request.organisme_autre}`);
    write(k.proof ? 'Justificatif joint à la présente demande.' : 'Aucun justificatif requis pour ce cas.');
    y -= 6;
    write('Je reconnais avoir été informé(e) que :', { bold: true });
    write("- je renonce à la complémentaire santé de l'entreprise et à la participation de l'employeur à son financement ;");
    write("- je peux à tout moment demander à adhérer, par exemple si ma situation change ;");
    if (k.annual) write("- je devrai fournir chaque année un justificatif de ma couverture ;");
    if (k.until) write("- la dispense prend fin à la date indiquée ci-dessus : je serai alors affilié(e), sauf nouvelle demande justifiée ;");
    write("- je dois prévenir le service RH de tout changement de ma situation.");
  }
  if (request.comment) { y -= 4; write('Commentaire', { bold: true, color: bordeaux }); write(request.comment); }
  y -= 14;
  write(`Fait le ${frDate(signedAt.slice(0, 10))}.`);
  write(`Signé électroniquement dans ZotRH par ${employee.first_name} ${employee.last_name} (${signerEmail}), après nouvelle saisie de son mot de passe, le ${frDate(signedAt.slice(0, 10))} à ${signedAt.slice(11, 16)} UTC.`, { size: 9, color: grey });
  page.drawText(safe('Document généré par ZotRH. La preuve de signature (date, heure, empreinte du document) est conservée dans le coffre-fort du salarié.'), { x: 40, y: 40, size: 7, font, color: grey });
  return Buffer.from(await pdf.save());
}

module.exports = { CASES, RELATIONS, checkCase, employeeShareCents, renderRequest, monthsBetween };
