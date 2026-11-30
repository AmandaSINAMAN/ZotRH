'use strict';
// Affichage obligatoire et informations des salariés : liste de contrôle selon l'effectif,
// et panneau imprimable (PDF) reprenant les coordonnées à afficher dans les locaux.
// `verify: true` signale une référence ou un seuil à confirmer sur la fiche officielle Service-Public (F23106).

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const OFFICIAL = 'https://entreprendre.service-public.gouv.fr/vosdroits/F23106';

/**
 * kind : 'info' (coordonnées saisies dans ZotRH, reprises sur le panneau) ou 'document' (PDF déposé).
 * min : effectif à partir duquel l'obligation s'applique. mode : 'affichage' ou 'tout moyen'.
 */
const ITEMS = [
  { key: 'inspection', kind: 'info', label: 'Inspection du travail', content: "Adresse et téléphone de l'inspection du travail, nom de l'inspecteur compétent", ref: 'art. D4711-1 du Code du travail', min: 1, mode: 'affichage',
    fields: [['nom', "Inspecteur ou inspectrice compétent(e)"], ['adresse', 'Adresse'], ['telephone', 'Téléphone']] },
  { key: 'medecine', kind: 'info', label: 'Médecine du travail', content: 'Adresse et téléphone du service de prévention et de santé au travail', ref: 'art. D4711-1 du Code du travail', min: 1, mode: 'affichage',
    fields: [['nom', 'Service de prévention et de santé au travail'], ['adresse', 'Adresse'], ['telephone', 'Téléphone']] },
  { key: 'secours', kind: 'info', label: "Services de secours d'urgence", content: "Numéros des services de secours d'urgence", ref: 'art. D4711-1 du Code du travail', min: 1, mode: 'affichage',
    fields: [['numeros', 'Numéros']], defaults: { numeros: 'SAMU : 15 · Pompiers : 18 · Police : 17 · Numéro d\'urgence européen : 112 · Urgences pour les personnes sourdes ou malentendantes : 114' } },
  { key: 'defenseur', kind: 'info', label: 'Défenseur des droits', content: 'Coordonnées du Défenseur des droits (discriminations, harcèlement)', ref: 'art. L1153-5 du Code du travail', min: 1, mode: 'tout moyen',
    fields: [['coordonnees', 'Coordonnées']], defaults: { coordonnees: 'Défenseur des droits, Libre réponse 71120, 75342 Paris Cedex 07 · 09 69 39 00 00 · defenseurdesdroits.fr' }, verify: true },
  { key: 'referent', kind: 'info', label: 'Référent(e) harcèlement sexuel et agissements sexistes', content: 'Nom et coordonnées du ou des référents (CSE, et employeur à partir de 250 salariés)', ref: 'art. L1153-5 du Code du travail', min: 11, mode: 'tout moyen',
    fields: [['nom', 'Nom'], ['contact', 'Coordonnées']], verify: true },
  { key: 'convention', kind: 'info', label: 'Convention collective et accords', content: 'Intitulé de la convention collective applicable, lieu et modalités de consultation, accords d\'entreprise', ref: 'art. R2262-1 à R2262-3 du Code du travail', min: 1, mode: 'tout moyen',
    fields: [['intitule', 'Convention collective (intitulé, IDCC)'], ['consultation', 'Où la consulter']], verify: true },
  { key: 'horaires', kind: 'info', label: 'Horaires collectifs et repos', content: 'Horaires de travail collectifs, durée des repos, jour de repos hebdomadaire s\'il n\'est pas le dimanche', ref: 'art. L3171-1 du Code du travail', min: 1, mode: 'affichage',
    fields: [['horaires', 'Horaires et repos']], verify: true },
  { key: 'conges', kind: 'info', label: 'Congés payés', content: 'Période de prise des congés payés et ordre des départs', ref: 'art. D3141-5 et D3141-6 du Code du travail', min: 1, mode: 'tout moyen',
    fields: [['periode', 'Période de prise des congés'], ['ordre', 'Ordre des départs']], verify: true },
  { key: 'egalite', kind: 'document', label: 'Égalité de rémunération femmes-hommes', content: 'Texte des articles L3221-1 à L3221-7 du Code du travail', ref: 'art. R3221-2 du Code du travail', min: 1, mode: 'tout moyen', verify: true },
  { key: 'harcelement', kind: 'document', label: 'Harcèlement moral et sexuel', content: 'Texte des articles 222-33 (harcèlement sexuel) et 222-33-2 (harcèlement moral) du Code pénal, actions contentieuses possibles', ref: 'art. L1152-4 et L1153-5 du Code du travail', min: 1, mode: 'tout moyen', verify: true },
  { key: 'discrimination', kind: 'document', label: 'Lutte contre les discriminations', content: 'Texte des articles 225-1 à 225-4 du Code pénal', ref: '', min: 1, mode: 'tout moyen', verify: true },
  { key: 'duerp', kind: 'document', label: 'Document unique d\'évaluation des risques (DUERP)', content: 'Le DUERP, ou ses modalités d\'accès pour les salariés', ref: 'art. R4121-4 du Code du travail', min: 1, mode: 'tout moyen', verify: true },
  { key: 'tabac', kind: 'document', label: 'Interdiction de fumer et de vapoter', content: 'Signalisation de l\'interdiction de fumer et de vapoter dans les locaux', ref: 'Code de la santé publique', min: 1, mode: 'affichage', verify: true },
  { key: 'incendie', kind: 'document', label: 'Consignes de sécurité incendie', content: 'Consignes en cas d\'incendie, plan d\'évacuation, matériel et personnes chargées de l\'évacuation', ref: 'art. R4227-37 à R4227-41 du Code du travail', min: 1, mode: 'affichage', verify: true, note: 'Obligatoire selon le nombre de personnes présentes et les matières utilisées : à vérifier pour chaque site' },
  { key: 'cse', kind: 'document', label: 'CSE : élections et élus', content: 'Information sur les élections, procès-verbaux, liste des élus et leur affectation', ref: '', min: 11, mode: 'affichage', verify: true },
  { key: 'reglement', kind: 'document', label: 'Règlement intérieur', content: 'Règlement intérieur, avec ses notes de service', ref: 'art. L1311-2 du Code du travail', min: 50, mode: 'tout moyen', note: 'Obligatoire à partir de 50 salariés ; recommandé avant pour fixer les règles de discipline' },
  { key: 'index', kind: 'document', label: 'Index de l\'égalité professionnelle', content: 'Note globale de l\'index et de ses indicateurs', ref: '', min: 50, mode: 'tout moyen', verify: true },
];

const safe = (t) => String(t ?? '').replace(/[  ]/g, ' ').replace(/[–—]/g, '-').replace(/[·]/g, '-').replace(/[^\x0A\x20-\x7E -ÿ’€]/g, '');

/** Panneau imprimable : coordonnées et informations à afficher, liste des documents consultables. */
async function renderPanneau({ company, items, docs, date }) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const bordeaux = rgb(0.43, 0.11, 0.17), grey = rgb(0.4, 0.37, 0.35), ink = rgb(0.09, 0.07, 0.07);
  let page = pdf.addPage([595, 842]), y = 790;
  const write = (text, o = {}) => {
    const f = o.bold ? bold : font, size = o.size || 10, width = o.width || 515;
    for (const para of safe(text).split('\n')) {
      let line = '';
      const flush = () => { if (y < 60) { page = pdf.addPage([595, 842]); y = 790; } page.drawText(line, { x: o.x || 40, y, size, font: f, color: o.color || ink }); y -= size * 1.4; line = ''; };
      for (const w of para.split(/\s+/)) { const t = line ? `${line} ${w}` : w; if (f.widthOfTextAtSize(t, size) > width && line) { flush(); line = w; } else line = t; }
      flush();
    }
  };
  page.drawRectangle({ x: 0, y: 812, width: 595, height: 30, color: bordeaux });
  page.drawText(safe('AFFICHAGE OBLIGATOIRE'), { x: 40, y: 822, size: 13, font: bold, color: rgb(1, 1, 1) });
  y = 788;
  write(company.name, { bold: true, size: 14 });
  if (company.address) write(company.address, { color: grey, size: 9 });
  y -= 8;
  for (const it of items) {
    const vals = it.fields.map(([k, l]) => [l, it.values[k]]).filter(([, v]) => v);
    if (!vals.length) continue;
    write(it.label.toUpperCase(), { bold: true, color: bordeaux, size: 10.5 });
    for (const [l, v] of vals) write(it.fields.length > 1 ? `${l} : ${v}` : v);
    if (it.ref) write(it.ref, { size: 7.5, color: grey });
    y -= 6;
  }
  if (docs.length) {
    write('DOCUMENTS CONSULTABLES DANS ZOTRH (COMMUNAUTE > AFFICHAGE)', { bold: true, color: bordeaux, size: 10.5 });
    for (const d of docs) write(`- ${d}`);
    write('Les salariés sans accès à ZotRH peuvent les consulter auprès du service RH.', { size: 9, color: grey });
  }
  page.drawText(safe(`Mis à jour le ${date.split('-').reverse().join('/')} - document généré par ZotRH`), { x: 40, y: 30, size: 7, font, color: grey });
  return Buffer.from(await pdf.save());
}

module.exports = { ITEMS, OFFICIAL, renderPanneau };
