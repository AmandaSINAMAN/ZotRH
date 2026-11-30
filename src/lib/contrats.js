'use strict';
// Contrats de travail (CDI, CDD) et avenants générés par ZotRH : contrôles des règles légales
// les plus courantes et rendu PDF. Le contrat d'apprentissage reste établi sur le formulaire officiel (Cerfa).

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const CATEGORIES = { employe: 'Employé(e)', technicien: 'Technicien(ne) ou agent de maîtrise', cadre: 'Cadre' };
// Durée maximale de la période d'essai initiale d'un CDI, en mois (art. L1221-19 du Code du travail)
const ESSAI_CDI = { employe: 2, technicien: 3, cadre: 4 };

const MOTIFS = {
  remplacement: "Remplacement d'un(e) salarié(e) absent(e)",
  accroissement: "Accroissement temporaire de l'activité",
  saisonnier: 'Emploi à caractère saisonnier',
  usage: "Contrat à durée déterminée d'usage (secteur où il est d'usage constant de ne pas recourir au CDI)",
};

const AVENANTS = {
  remuneration: 'Modification de la rémunération',
  duree: 'Modification de la durée ou de la répartition du travail',
  poste: 'Changement de poste ou de classification',
  lieu: 'Changement de lieu de travail',
  renouvellement: 'Renouvellement du contrat à durée déterminée',
};

const frDate = (d) => (d ? d.split('-').reverse().join('/') : '');
const euros = (c) => `${(c / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} €`;
const addMonths = (d, n) => { const [y, m, j] = d.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 + n, j)); return t.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;

/**
 * Contrôles. Renvoie { errors: [], warnings: [] }. `smicHourly` : SMIC horaire en vigueur (moteur officiel).
 */
function check(kind, d, { smicHourly, employee } = {}) {
  const errors = [], warnings = [];
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  if (kind === 'avenant') {
    if (!AVENANTS[d.avenant_type]) errors.push("Type d'avenant inconnu");
    if (!isDate(d.date_effet)) errors.push("Date d'effet obligatoire");
    if (d.avenant_type === 'remuneration' && !(d.salaire_cents > 0)) errors.push('Nouveau salaire obligatoire');
    if (d.avenant_type === 'duree' && !(d.heures > 0 && d.heures <= 48)) errors.push('Nouvelle durée hebdomadaire invalide');
    if (d.avenant_type === 'poste' && !d.poste) errors.push('Nouveau poste obligatoire');
    if (d.avenant_type === 'lieu' && !d.lieu) errors.push('Nouveau lieu obligatoire');
    if (d.avenant_type === 'renouvellement') {
      if (!employee || employee.contract_type !== 'CDD') errors.push('Seul un CDD peut être renouvelé');
      if (!isDate(d.date_fin)) errors.push('Nouvelle date de fin obligatoire');
      else if (employee?.end_date && d.date_fin <= employee.end_date) errors.push('La nouvelle date de fin doit être postérieure à la fin actuelle');
      if (employee && isDate(d.date_fin) && addMonths(employee.start_date, 18) < d.date_fin) warnings.push('Durée totale supérieure à 18 mois, renouvellement compris : vérifiez la durée maximale applicable (art. L1242-8)');
      if ((d.renouvellements_precedents || 0) >= 2) warnings.push('Déjà 2 renouvellements : un 3e n\'est possible que si un accord de branche le prévoit (art. L1243-13)');
      if (employee && isDate(d.date_effet) && employee.end_date && d.date_effet > employee.end_date) errors.push('Le renouvellement doit être signé avant le terme du contrat en cours');
    }
    if (d.avenant_type === 'remuneration' && smicHourly && d.heures_ref && d.salaire_cents < Math.round(smicHourly * d.heures_ref * 52 / 12 * 100)) warnings.push('Salaire inférieur au SMIC pour cette durée de travail');
    return { errors, warnings };
  }
  if (!isDate(d.date_debut)) errors.push("Date d'embauche obligatoire");
  if (!d.poste) errors.push('Intitulé du poste obligatoire');
  if (!CATEGORIES[d.categorie]) errors.push('Catégorie obligatoire');
  if (!(d.heures > 0 && d.heures <= 48)) errors.push('Durée hebdomadaire invalide');
  if (!(d.salaire_cents > 0)) errors.push('Salaire brut mensuel obligatoire');
  if (d.heures < 35) {
    if (!d.repartition) errors.push('Temps partiel : la répartition de la durée entre les jours de la semaine est obligatoire (art. L3123-6)');
    if (d.heures < 24) warnings.push('Temps partiel inférieur à 24 h par semaine : possible seulement dans les cas prévus (demande écrite du salarié, accord de branche…) (art. L3123-27)');
  }
  if (smicHourly && d.heures && d.salaire_cents && d.salaire_cents < Math.round(smicHourly * d.heures * 52 / 12 * 100)) warnings.push(`Salaire inférieur au SMIC pour ${d.heures} h par semaine (minimum ${euros(Math.round(smicHourly * d.heures * 52 / 12 * 100))}) : vérifiez aussi le minimum conventionnel`);
  const essaiMois = d.essai_unite === 'mois' ? Number(d.essai) : d.essai_unite === 'semaines' ? Number(d.essai) / 4.33 : Number(d.essai || 0) / 30;
  if (kind === 'cdi') {
    if (essaiMois > ESSAI_CDI[d.categorie]) errors.push(`Période d'essai trop longue : ${ESSAI_CDI[d.categorie]} mois maximum pour la catégorie ${CATEGORIES[d.categorie].toLowerCase()} (art. L1221-19)`);
  } else {
    if (!MOTIFS[d.motif]) errors.push('Motif du CDD obligatoire');
    if (d.motif === 'remplacement' && (!d.remplace_nom || !d.remplace_qualification)) errors.push('Remplacement : nom et qualification de la personne remplacée obligatoires (art. L1242-12)');
    if (!d.retraite || !d.prevoyance) warnings.push('Un CDD doit mentionner le nom et l\'adresse de la caisse de retraite complémentaire et, le cas échéant, de l\'organisme de prévoyance (art. L1242-12)');
    if (d.motif === 'usage') warnings.push("CDD d'usage : vérifiez que l'emploi relève d'un secteur et d'une activité où l'usage est admis (convention collective)");
    if (d.terme === 'precis') {
      if (!isDate(d.date_fin) || d.date_fin < d.date_debut) errors.push('Date de fin obligatoire et postérieure au début');
      else {
        if (addMonths(d.date_debut, 18) < d.date_fin) warnings.push('CDD de plus de 18 mois : vérifiez la durée maximale applicable (art. L1242-8)');
        // Essai : 1 jour par semaine, dans la limite de 2 semaines (contrat ≤ 6 mois) ou d'un mois (art. L1242-10)
        const days = daysBetween(d.date_debut, d.date_fin);
        const maxJours = days <= 183 ? Math.min(14, Math.floor(days / 7)) : 31;
        const essaiJours = d.essai_unite === 'jours' ? Number(d.essai || 0) : d.essai_unite === 'semaines' ? Number(d.essai) * 7 : Number(d.essai) * 30;
        if (essaiJours > maxJours) errors.push(`Période d'essai trop longue : ${maxJours} jours maximum pour ce CDD (art. L1242-10)`);
      }
    } else if (d.terme === 'imprecis') {
      if (d.motif === 'accroissement') errors.push("Un CDD pour accroissement d'activité doit avoir un terme précis");
      if (!d.duree_min) errors.push('Terme imprécis : durée minimale obligatoire');
    } else errors.push('Choisissez un terme précis ou imprécis');
  }
  return { errors, warnings };
}

const safe = (t) => String(t ?? '').replace(/[  ]/g, ' ').replace(/[–—]/g, '-').replace(/[·]/g, '-').replace(/[^\x0A\x20-\x7E -ÿ’€]/g, '');

/** Articles du contrat ou de l'avenant : [titre, texte][] */
function clauses(kind, d, ctx) {
  const { company, employee } = ctx;
  const nom = `${employee.first_name} ${employee.last_name}`;
  const ccn = company.idcc === '1516' ? 'la Convention collective nationale des organismes de formation (IDCC 1516)' : company.idcc ? `la convention collective IDCC ${company.idcc}` : 'la convention collective applicable';
  const essai = d.essai ? `${d.essai} ${d.essai_unite}` : null;
  const temps = d.heures < 35
    ? `${String(d.heures).replace('.', ',')} heures par semaine (temps partiel), réparties comme suit : ${d.repartition}. Cette répartition peut être modifiée, avec un délai de prévenance de 7 jours ouvrés, en cas de : ${d.cas_modification || 'surcroît temporaire d\'activité, absence d\'un salarié, réorganisation des horaires collectifs'}. Des heures complémentaires peuvent être demandées dans la limite de ${d.heures_comp_pct || 10} % de la durée prévue au contrat.`
    : `${String(d.heures).replace('.', ',')} heures par semaine${d.repartition ? `, selon l'horaire suivant : ${d.repartition}` : ', selon l\'horaire collectif en vigueur dans l\'entreprise'}.`;
  if (kind === 'avenant') {
    const t = {
      remuneration: `À compter du ${frDate(d.date_effet)}, la rémunération brute mensuelle de ${nom} est portée à ${euros(d.salaire_cents)}${d.heures_ref ? ` pour ${String(d.heures_ref).replace('.', ',')} heures par semaine` : ''}.`,
      duree: `À compter du ${frDate(d.date_effet)}, la durée du travail est fixée à ${temps}${d.salaire_cents ? ` La rémunération brute mensuelle correspondante est de ${euros(d.salaire_cents)}.` : ''}`,
      poste: `À compter du ${frDate(d.date_effet)}, ${nom} occupe le poste de ${d.poste}${d.classification ? `, classification : ${d.classification}` : ''}${d.categorie ? ` (${CATEGORIES[d.categorie].toLowerCase()})` : ''}.${d.salaire_cents ? ` Sa rémunération brute mensuelle est portée à ${euros(d.salaire_cents)}.` : ''}`,
      lieu: `À compter du ${frDate(d.date_effet)}, le lieu de travail habituel de ${nom} est fixé à : ${d.lieu}.`,
      renouvellement: `Le contrat à durée déterminée conclu le ${frDate(employee.start_date)}${employee.end_date ? `, dont le terme était fixé au ${frDate(employee.end_date)},` : ''} est renouvelé jusqu'au ${frDate(d.date_fin)} inclus, pour le même motif. Les autres conditions du contrat restent inchangées.`,
    }[d.avenant_type];
    return [
      ['Objet', `Le présent avenant modifie le contrat de travail de ${nom}${employee.start_date ? `, en vigueur depuis le ${frDate(employee.start_date)}` : ''}${d.motif_libre ? `. Motif : ${d.motif_libre}` : ''}.`],
      [AVENANTS[d.avenant_type], t],
      ['Autres clauses', 'Toutes les autres clauses du contrat de travail demeurent inchangées.'],
    ];
  }
  const out = [];
  out.push(['Engagement', kind === 'cdi'
    ? `${company.name} engage ${nom} à compter du ${frDate(d.date_debut)}, pour une durée indéterminée. L'embauche a fait l'objet d'une déclaration préalable à l'embauche auprès de l'URSSAF.`
    : `${company.name} engage ${nom} par contrat à durée déterminée à compter du ${frDate(d.date_debut)}${d.terme === 'precis' ? `, jusqu'au ${frDate(d.date_fin)} inclus` : `, pour une durée minimale de ${d.duree_min}, jusqu'au retour de la personne remplacée ou la fin de l'objet du contrat`}. L'embauche a fait l'objet d'une déclaration préalable à l'embauche auprès de l'URSSAF.`]);
  if (kind === 'cdd') out.push(['Motif du recours', `${MOTIFS[d.motif]}${d.motif === 'remplacement' ? ` : ${d.remplace_nom}, ${d.remplace_qualification}` : ''}${d.motif_precision ? `. ${d.motif_precision}` : ''}.`]);
  if (kind === 'cdd' && d.terme === 'precis') out.push(['Renouvellement', d.renouvelable ? 'Le contrat pourra être renouvelé dans les conditions prévues par la loi et la convention collective, par avenant signé avant son terme.' : 'Le contrat n\'est pas renouvelable.']);
  out.push(['Fonctions et classification', `${nom} occupe le poste de ${d.poste}${d.classification ? `, classification : ${d.classification}` : ''}, catégorie ${CATEGORIES[d.categorie].toLowerCase()}.${d.missions ? ` Principales missions : ${d.missions}` : ''}`]);
  out.push(['Convention collective', `Le contrat est soumis à ${ccn}, consultable dans ZotRH (Communauté › Affichage) et auprès du service RH.`]);
  if (essai) out.push(["Période d'essai", `Le contrat ne deviendra définitif qu'à l'issue d'une période d'essai de ${essai} de travail effectif${d.essai_renouvelable && kind === 'cdi' ? ', renouvelable une fois d\'un commun accord dans la limite prévue par la convention collective' : ''}. Pendant cette période, chaque partie peut rompre le contrat en respectant le délai de prévenance légal.`]);
  out.push(['Lieu de travail', `${d.lieu || 'Au siège de l\'entreprise'}.${d.mobilite ? ` ${nom} accepte toute mutation dans la zone suivante : ${d.mobilite}.` : ''} Des déplacements professionnels peuvent être nécessaires.`]);
  out.push(['Durée du travail', temps]);
  out.push(['Rémunération', `Rémunération brute mensuelle : ${euros(d.salaire_cents)}${d.avantages ? `. ${d.avantages}` : ''}.${kind === 'cdd' && d.motif !== 'saisonnier' && d.motif !== 'usage' ? ' À la fin du contrat, une indemnité de fin de contrat égale à 10 % de la rémunération brute totale sera versée, sauf exceptions prévues par la loi.' : ''}${kind === 'cdd' ? " Une indemnité compensatrice de congés payés sera versée pour les congés non pris." : ''}`]);
  out.push(['Congés payés', `${nom} bénéficie des congés payés prévus par la loi et ${ccn}.`]);
  out.push(['Protection sociale', `Retraite complémentaire : ${d.retraite || 'caisse de retraite complémentaire AGIRC-ARRCO de l\'entreprise'}. Prévoyance : ${d.prevoyance || 'selon le contrat collectif de l\'entreprise'}. Complémentaire santé : ${ctx.mutuelle || 'contrat collectif de l\'entreprise'}, selon les modalités présentées dans ZotRH (Ma mutuelle).`]);
  if (d.confidentialite) out.push(['Confidentialité', `${nom} s'engage à ne divulguer aucune information confidentielle dont il ou elle aurait connaissance dans ses fonctions (données des apprenants, des clients, des partenaires), pendant et après le contrat.`]);
  if (d.exclusivite && d.heures >= 35) out.push(['Exclusivité', `${nom} s'engage à consacrer l'exclusivité de son activité professionnelle à l'entreprise, sauf accord écrit préalable.`]);
  out.push(['Règlement intérieur et documents', `${nom} reconnaît avoir pris connaissance du règlement intérieur, des chartes et des consignes de sécurité en vigueur, disponibles dans ZotRH.`]);
  out.push(['Obligations', `${nom} s'engage à informer le service RH de tout changement de situation (adresse, situation familiale, titre de séjour le cas échéant).`]);
  return out;
}

const TITLES = { cdi: 'CONTRAT DE TRAVAIL A DUREE INDETERMINEE', cdd: 'CONTRAT DE TRAVAIL A DUREE DETERMINEE', avenant: 'AVENANT AU CONTRAT DE TRAVAIL' };

/**
 * PDF. ctx = { company, employee, mutuelle, employerSigned: {name, at} | null, draft }
 */
async function render(kind, d, ctx) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const bordeaux = rgb(0.43, 0.11, 0.17), grey = rgb(0.4, 0.37, 0.35), ink = rgb(0.09, 0.07, 0.07);
  let page, y;
  const newPage = () => {
    page = pdf.addPage([595, 842]); y = 790;
    if (ctx.draft) page.drawText('PROJET', { x: 170, y: 380, size: 90, font: bold, color: rgb(0.85, 0.8, 0.8), opacity: 0.35, rotate: { type: 'degrees', angle: 35 } });
  };
  newPage();
  const write = (text, o = {}) => {
    const f = o.bold ? bold : font, size = o.size || 10, width = o.width || 515;
    for (const para of safe(text).split('\n')) {
      let line = '';
      const flush = () => { if (y < 70) newPage(); page.drawText(line, { x: o.x || 40, y, size, font: f, color: o.color || ink }); y -= size * 1.45; line = ''; };
      for (const w of para.split(/\s+/)) { const t = line ? `${line} ${w}` : w; if (f.widthOfTextAtSize(t, size) > width && line) { flush(); line = w; } else line = t; }
      flush();
    }
  };
  const { company, employee } = ctx;
  write(TITLES[kind], { bold: true, size: 14, color: bordeaux });
  if (kind === 'avenant') write(ctx.title || '', { color: grey });
  y -= 10;
  write('Entre les soussignés :', { bold: true });
  write(`${company.name}${company.siret ? `, SIRET ${company.siret}` : ''}${company.address ? `, ${company.address}` : ''}${company.ape ? `, code APE ${company.ape}` : ''}, représentée par ${ctx.signatory || 'son représentant légal'}, ci-après « l'employeur »,`);
  write('et');
  write(`${d.civilite ? `${d.civilite} ` : ''}${employee.first_name} ${employee.last_name.toUpperCase()}${d.naissance ? `, né(e) le ${frDate(d.naissance)}${d.lieu_naissance ? ` à ${d.lieu_naissance}` : ''}` : ''}${d.nationalite ? `, de nationalité ${d.nationalite}` : ''}${d.adresse ? `, demeurant ${d.adresse}` : ''}, ci-après « le salarié ».`);
  y -= 6;
  write('Il a été convenu ce qui suit :', { bold: true });
  y -= 4;
  clauses(kind, d, ctx).forEach(([t, txt], i) => { write(`Article ${i + 1} - ${t}`, { bold: true, color: bordeaux }); write(txt); y -= 5; });
  y -= 10;
  if (y < 170) newPage();
  write(`Fait en deux exemplaires électroniques, l'un conservé par l'employeur, l'autre déposé dans le coffre-fort ZotRH du salarié.`, { size: 9, color: grey });
  y -= 8;
  const top = y;
  write("Pour l'employeur", { bold: true, width: 240 });
  write(ctx.employerSigned ? `Signé électroniquement par ${ctx.employerSigned.name} le ${frDate(ctx.employerSigned.at.slice(0, 10))}` : 'Signature', { width: 240, size: 9, color: grey });
  y = top;
  write('Le salarié', { bold: true, x: 320, width: 235 });
  write(kind === 'avenant' ? 'Signature électronique via ZotRH, précédée de « Lu et approuvé »' : 'Signature électronique via ZotRH, précédée de « Lu et approuvé, bon pour accord »', { x: 320, width: 235, size: 9, color: grey });
  const pages = pdf.getPages();
  pages.forEach((p, i) => p.drawText(safe(`${company.name} - ${TITLES[kind].toLowerCase()} - ${employee.first_name} ${employee.last_name} - page ${i + 1}/${pages.length}`), { x: 40, y: 30, size: 7, font, color: grey }));
  return Buffer.from(await pdf.save());
}

module.exports = { CATEGORIES, MOTIFS, AVENANTS, ESSAI_CDI, check, clauses, render };
