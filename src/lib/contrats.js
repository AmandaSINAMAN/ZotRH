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

/** Types de contrat. `officiel` : établi sur le formulaire officiel (Cerfa) ou la convention de l'école ; ZotRH prépare et range. */
const KINDS = {
  cdi: { label: 'Contrat à durée indéterminée (CDI)' },
  cdd: { label: 'Contrat à durée déterminée (CDD)' },
  cdii: { label: 'CDI intermittent' },
  pec: { label: 'Contrat aidé (PEC, contrat unique d\'insertion)' },
  apprentissage: { label: "Contrat d'apprentissage (alternance)", officiel: 'Cerfa FA13 (n° 10103), transmis à l\'OPCO' },
  professionnalisation: { label: 'Contrat de professionnalisation (alternance)', officiel: 'Cerfa EJ20 (n° 12434), transmis à l\'OPCO' },
  stage: { label: 'Stage (convention de stage)', officiel: "convention tripartite fournie par l'établissement d'enseignement" },
  avenant: { label: 'Avenant au contrat' },
};
const PRESCRIPTEURS = { france_travail: 'France Travail', mission_locale: 'Mission locale', cap_emploi: 'Cap emploi', departement: 'Département (bénéficiaire du RSA)' };

// Rémunération minimale de l'apprenti en % du SMIC, selon l'âge et l'année d'exécution (art. D6222-26 du Code du travail)
const APPRENTI_PCT = [[18, [27, 39, 55]], [21, [43, 51, 67]], [26, [53, 61, 78]], [Infinity, [100, 100, 100]]];
function apprentiPct(age, annee) { return APPRENTI_PCT.find(([lim]) => age < lim)[1][Math.min(3, Math.max(1, annee)) - 1]; }
// Contrat de professionnalisation (art. D6325-15 et D6325-18) : % du SMIC selon l'âge et le niveau de formation initial
function proPct(age, bacPro) { if (age < 21) return bacPro ? 65 : 55; if (age < 26) return bacPro ? 80 : 70; return 100; }
function ageAt(birth, date) {
  if (!birth || !date) return null;
  const [by, bm, bd] = birth.split('-').map(Number), [y, m, d] = date.split('-').map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}
const monthlySmicCents = (smicHourly, heures = 35) => Math.round(smicHourly * heures * 52 / 12 * 100);

const AVENANTS = {
  remuneration: 'Modification de la rémunération',
  duree: 'Modification de la durée ou de la répartition du travail',
  poste: 'Changement de poste ou de classification',
  lieu: 'Changement de lieu de travail',
  renouvellement: 'Renouvellement du contrat à durée déterminée',
  cdi_transfo: 'Transformation du CDD en CDI',
  teletravail: 'Mise en place du télétravail',
};

const frDate = (d) => (d ? d.split('-').reverse().join('/') : '');
const euros = (c) => `${(c / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} €`;
const addMonths = (d, n) => { const [y, m, j] = d.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 + n, j)); return t.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;



/** Contrôles des contrats établis sur formulaire officiel (apprentissage, professionnalisation, stage). */
function checkOfficiel(kind, d, { smicHourly, hourlyCap, employee, errors, warnings }) {
  const isDate = (x) => /^\d{4}-\d{2}-\d{2}$/.test(x || '');
  if (!isDate(d.date_debut)) errors.push('Date de début obligatoire');
  if (!isDate(d.date_fin) || d.date_fin < d.date_debut) errors.push('Date de fin obligatoire et postérieure au début');
  if (!d.poste) errors.push(kind === 'stage' ? 'Missions du stage obligatoires' : 'Intitulé du poste obligatoire');
  const birth = d.naissance || employee?.birth_date;
  const age = ageAt(birth, d.date_debut);
  if (age == null) errors.push('Date de naissance obligatoire');
  if (kind === 'stage') {
    if (!d.ecole) errors.push("Établissement d'enseignement obligatoire");
    if (!d.tuteur) errors.push('Tuteur dans l\'entreprise obligatoire');
    if (isDate(d.date_debut) && isDate(d.date_fin) && addMonths(d.date_debut, 6) < d.date_fin) errors.push('Un stage ne peut pas dépasser 6 mois par année d\'enseignement (art. L124-5)');
    const heures = Number(d.heures) || 35;
    const days = isDate(d.date_debut) && isDate(d.date_fin) ? daysBetween(d.date_debut, d.date_fin) : 0;
    const totalH = Math.round(days / 7 * heures);
    const min = hourlyCap ? Math.round(hourlyCap * 0.15 * 100) / 100 : null;
    // Gratification obligatoire au-delà de 2 mois de présence (plus de 308 heures)
    if (totalH > 308 && min && !(d.gratif_horaire >= min)) errors.push(`Stage de plus de 2 mois : gratification obligatoire d'au moins ${min.toFixed(2).replace('.', ',')} € par heure de présence (art. L124-6)`);
    if (heures > 35) warnings.push('Un stagiaire ne peut pas dépasser la durée du travail des salariés de l\'entreprise');
    return { errors, warnings, info: { age, gratif_min: min, heures_totales: totalH, obligatoire: totalH > 308 } };
  }
  if (!d.organisme) errors.push(kind === 'apprentissage' ? 'Centre de formation (CFA) obligatoire' : 'Organisme de formation obligatoire');
  if (!d.diplome) errors.push(kind === 'apprentissage' ? 'Diplôme ou titre préparé obligatoire' : 'Qualification visée obligatoire');
  if (!d.tuteur) errors.push(kind === 'apprentissage' ? "Maître d'apprentissage obligatoire" : 'Tuteur obligatoire');
  const heures = Number(d.heures) || 35;
  let pct = null;
  if (kind === 'apprentissage') {
    if (age != null && age < 16) warnings.push("Apprenti de moins de 16 ans : seulement s'il a terminé la classe de 3e (art. L6222-1)");
    if (age != null && age > 29) warnings.push("Apprenti de plus de 29 ans : seulement dans les cas prévus (travailleur handicapé, sportif de haut niveau, création d'entreprise, diplôme supérieur…)");
    if (age != null) pct = apprentiPct(age, Number(d.annee) || 1);
  } else {
    if (age != null) pct = proPct(age, Boolean(d.bac_pro));
    if (d.pro_nature === 'cdd' && isDate(d.date_debut) && isDate(d.date_fin) && (addMonths(d.date_debut, 6) > d.date_fin)) errors.push('Contrat de professionnalisation : 6 mois minimum');
  }
  const minCents = pct != null && smicHourly ? Math.round(monthlySmicCents(smicHourly, heures) * pct / 100) : null;
  if (minCents && d.salaire_cents && d.salaire_cents < minCents) errors.push(`Salaire inférieur au minimum légal : ${pct} % du SMIC, soit ${euros(minCents)} par mois pour ${heures} h (la convention peut prévoir plus)`);
  if (!d.salaire_cents) errors.push('Salaire brut mensuel obligatoire');
  if (pct === 100 || (kind === 'professionnalisation' && age >= 26)) warnings.push('Vérifiez aussi le minimum conventionnel (au moins 85 % pour un contrat de professionnalisation de 26 ans et plus)');
  return { errors, warnings, info: { age, pct, min_cents: minCents } };
}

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
    if (d.avenant_type === 'cdi_transfo' && (!employee || employee.contract_type !== 'CDD')) errors.push('Seul un CDD peut être transformé en CDI');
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
  if (['apprentissage', 'professionnalisation', 'stage'].includes(kind)) return checkOfficiel(kind, d, { smicHourly, hourlyCap: arguments[2]?.hourlyCap, employee, errors, warnings });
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
  if (kind === 'cdii') {
    if (!(d.duree_annuelle > 0)) errors.push('CDI intermittent : durée annuelle minimale de travail obligatoire (art. L3123-34)');
    if (!d.periodes) errors.push('CDI intermittent : périodes travaillées et répartition des heures obligatoires (art. L3123-34)');
    warnings.push("CDI intermittent : possible seulement si la convention collective ou un accord d'entreprise le prévoit pour cet emploi (art. L3123-33)");
  }
  if (kind === 'pec') {
    if (!PRESCRIPTEURS[d.prescripteur]) errors.push('Contrat aidé : prescripteur obligatoire (France Travail, Mission locale, Cap emploi ou Département)');
    if (!d.convention_num) warnings.push("Contrat aidé : la demande d'aide (Cerfa) doit être signée avec le prescripteur AVANT l'embauche ; indiquez son numéro");
    if (d.heures < 20) errors.push('Contrat aidé : 20 heures par semaine minimum');
    if (!d.tuteur) errors.push('Contrat aidé : un tuteur doit être désigné');
    if (d.pec_nature === 'cdd') {
      if (!isDate(d.date_fin)) errors.push('Date de fin obligatoire');
      else if (addMonths(d.date_debut, 6) > d.date_fin) errors.push('Contrat aidé en CDD : 6 mois minimum');
      else if (addMonths(d.date_debut, 24) < d.date_fin) warnings.push('Contrat aidé en CDD : 24 mois maximum en principe, sauf dérogations');
    }
  }
  if (kind === 'cdi' || kind === 'cdii' || (kind === 'pec' && d.pec_nature !== 'cdd')) {
    if (essaiMois > ESSAI_CDI[d.categorie]) errors.push(`Période d'essai trop longue : ${ESSAI_CDI[d.categorie]} mois maximum pour la catégorie ${CATEGORIES[d.categorie].toLowerCase()} (art. L1221-19)`);
  } else if (kind === 'cdd') {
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
      cdi_transfo: `Le contrat à durée déterminée conclu le ${frDate(employee.start_date)} se poursuit à compter du ${frDate(d.date_effet)} sous la forme d'un contrat à durée indéterminée. L'ancienneté acquise depuis le ${frDate(employee.start_date)} est conservée et aucune période d'essai n'est appliquée. L'indemnité de fin de contrat n'est pas due.${d.salaire_cents ? ` La rémunération brute mensuelle est fixée à ${euros(d.salaire_cents)}.` : ''}`,
      teletravail: `À compter du ${frDate(d.date_effet)}, ${nom} peut exercer ses fonctions en télétravail ${d.jours_teletravail || 'selon les jours convenus avec son responsable'}, depuis ${d.lieu_teletravail || 'son domicile'}. Le salarié reste joignable sur ses horaires habituels et peut revenir sur site à la demande de l'employeur avec un délai de prévenance raisonnable. L'employeur fournit le matériel nécessaire et prend en charge les frais liés selon sa politique en vigueur. Chacune des parties peut mettre fin au télétravail avec un délai de prévenance d'un mois.`,
    }[d.avenant_type];
    return [
      ['Objet', `Le présent avenant modifie le contrat de travail de ${nom}${employee.start_date ? `, en vigueur depuis le ${frDate(employee.start_date)}` : ''}${d.motif_libre ? `. Motif : ${d.motif_libre}` : ''}.`],
      [AVENANTS[d.avenant_type], t],
      ['Autres clauses', 'Toutes les autres clauses du contrat de travail demeurent inchangées.'],
    ];
  }
  const out = [];
  const pecCdd = kind === 'pec' && d.pec_nature === 'cdd';
  out.push(['Engagement', kind === 'cdi' || kind === 'cdii' || (kind === 'pec' && !pecCdd)
    ? `${company.name} engage ${nom} à compter du ${frDate(d.date_debut)}, pour une durée indéterminée${kind === 'cdii' ? ', par contrat de travail intermittent' : ''}. L'embauche a fait l'objet d'une déclaration préalable à l'embauche auprès de l'URSSAF.`
    : pecCdd ? `${company.name} engage ${nom} par contrat à durée déterminée du ${frDate(d.date_debut)} au ${frDate(d.date_fin)} inclus. L'embauche a fait l'objet d'une déclaration préalable à l'embauche auprès de l'URSSAF.`
    : `${company.name} engage ${nom} par contrat à durée déterminée à compter du ${frDate(d.date_debut)}${d.terme === 'precis' ? `, jusqu'au ${frDate(d.date_fin)} inclus` : `, pour une durée minimale de ${d.duree_min}, jusqu'au retour de la personne remplacée ou la fin de l'objet du contrat`}. L'embauche a fait l'objet d'une déclaration préalable à l'embauche auprès de l'URSSAF.`]);
  if (kind === 'pec') out.push(["Contrat aidé (parcours emploi compétences)", `Le présent contrat est conclu dans le cadre d'un contrat unique d'insertion - contrat d'accompagnement dans l'emploi (art. L5134-19-1 et suivants du Code du travail), prescrit par ${PRESCRIPTEURS[d.prescripteur]}${d.convention_num ? ` (demande d'aide n° ${d.convention_num})` : ''}. ${nom} est accompagné(e) par ${d.tuteur}, tuteur désigné. Actions d'accompagnement et de formation prévues : ${d.actions || 'définies avec le prescripteur'}.${pecCdd ? ' Le contrat peut être renouvelé dans les limites prévues par la loi, sous réserve de l\'accord du prescripteur.' : ''}`]);
  if (kind === 'cdii') out.push(['Travail intermittent', `Le contrat alterne des périodes travaillées et non travaillées. Durée annuelle minimale de travail : ${d.duree_annuelle} heures. Périodes de travail et répartition des heures : ${d.periodes}. Les heures dépassant la durée annuelle minimale ne peuvent excéder le tiers de cette durée, sauf accord du salarié. La rémunération est lissée sur l'année, sauf disposition contraire de la convention collective.`]);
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

const TITLES = { cdi: 'CONTRAT DE TRAVAIL A DUREE INDETERMINEE', cdd: 'CONTRAT DE TRAVAIL A DUREE DETERMINEE', cdii: 'CONTRAT DE TRAVAIL INTERMITTENT (CDI)', avenant: 'AVENANT AU CONTRAT DE TRAVAIL',
  pec: 'CONTRAT UNIQUE D\'INSERTION - PARCOURS EMPLOI COMPETENCES', apprentissage: "PREPARATION DU CONTRAT D'APPRENTISSAGE", professionnalisation: 'PREPARATION DU CONTRAT DE PROFESSIONNALISATION', stage: 'PREPARATION DE LA CONVENTION DE STAGE' };

/**
 * Fiche de préparation d'un contrat sur formulaire officiel : toutes les informations à reporter sur le Cerfa
 * ou la convention, et la rémunération minimale calculée. Ce n'est pas le contrat lui-même.
 */
function ficheLines(kind, d, ctx, info = {}) {
  const { company, employee } = ctx;
  const L = [];
  L.push(['Employeur', `${company.name}${company.siret ? `, SIRET ${company.siret}` : ''}${company.address ? `, ${company.address}` : ''}${company.ape ? `, APE ${company.ape}` : ''}${company.idcc ? `, IDCC ${company.idcc}` : ''}`]);
  L.push([kind === 'stage' ? 'Stagiaire' : kind === 'apprentissage' ? 'Apprenti(e)' : 'Salarié(e)', `${employee.first_name} ${employee.last_name.toUpperCase()}${d.naissance || employee.birth_date ? `, né(e) le ${frDate(d.naissance || employee.birth_date)}` : ''}${info.age != null ? ` (${info.age} ans au début du contrat)` : ''}${d.adresse ? `, ${d.adresse}` : ''}`]);
  L.push(['Dates', `du ${frDate(d.date_debut)} au ${frDate(d.date_fin)}${kind === 'professionnalisation' ? ` (${d.pro_nature === 'cdi' ? 'CDI, action de professionnalisation sur cette période' : 'CDD'})` : ''}`]);
  L.push([kind === 'stage' ? 'Missions' : 'Poste', d.poste]);
  if (kind === 'stage') {
    L.push(["Établissement d'enseignement", `${d.ecole}${d.formation ? ` - formation suivie : ${d.formation}` : ''}${d.referent ? ` - enseignant référent : ${d.referent}` : ''}`]);
    L.push(['Tuteur dans l\'entreprise', d.tuteur]);
    L.push(['Présence', `${String(d.heures || 35).replace('.', ',')} h par semaine, environ ${info.heures_totales || '-'} h au total`]);
    L.push(['Gratification', d.gratif_horaire ? `${String(d.gratif_horaire).replace('.', ',')} € par heure de présence${info.gratif_min ? ` (minimum légal : ${Number(info.gratif_min).toFixed(2).replace('.', ',')} €${info.obligatoire ? ', obligatoire : stage de plus de 2 mois' : ', facultative : stage de 2 mois maximum'})` : ''}` : 'aucune (stage de 2 mois maximum)']);
    L.push(['À faire', "Faire signer la convention tripartite fournie par l'établissement (stagiaire, établissement, entreprise) avant le début du stage, l'inscrire dans le registre du personnel (partie stagiaires), puis remettre une attestation de stage à la fin (ZotRH la génère)."]);
    return L;
  }
  L.push([kind === 'apprentissage' ? 'Diplôme ou titre préparé' : 'Qualification visée', `${d.diplome}${d.niveau ? ` (niveau ${d.niveau})` : ''}`]);
  L.push([kind === 'apprentissage' ? 'Centre de formation (CFA)' : 'Organisme de formation', `${d.organisme}${d.uai ? ` - UAI ${d.uai}` : ''}${d.heures_formation ? ` - ${d.heures_formation} h de formation` : ''}${d.formation_debut ? ` - formation du ${frDate(d.formation_debut)} au ${frDate(d.formation_fin)}` : ''}`]);
  L.push([kind === 'apprentissage' ? "Maître d'apprentissage" : 'Tuteur', `${d.tuteur}${d.tuteur_fonction ? `, ${d.tuteur_fonction}` : ''}`]);
  L.push(['Durée du travail', `${String(d.heures || 35).replace('.', ',')} h par semaine (temps de formation inclus)`]);
  L.push(['Rémunération', `${euros(d.salaire_cents)} brut par mois${info.pct ? ` - minimum légal : ${info.pct} % du SMIC${kind === 'apprentissage' ? `, ${d.annee || 1}${(d.annee || 1) == 1 ? 're' : 'e'} année` : ''}${info.min_cents ? `, soit ${euros(info.min_cents)}` : ''}` : ''}`]);
  L.push(['À faire', kind === 'apprentissage'
    ? "Remplir le Cerfa FA13 (n° 10103) avec ces informations, le faire signer par l'apprenti (et son représentant légal s'il est mineur), le transmettre à l'OPCO dans les 5 jours ouvrables suivant le début du contrat, puis déposer le Cerfa signé dans ZotRH. Penser à la DPAE et à la demande d'aide à l'embauche."
    : "Remplir le Cerfa EJ20 (n° 12434) avec ces informations, le faire signer, le transmettre à l'OPCO dans les 5 jours suivant le début du contrat, puis déposer le Cerfa signé dans ZotRH. Penser à la DPAE."]);
  return L;
}

/** Attestation de stage remise à la fin du stage (art. D124-9 du Code de l'éducation). */
function attestationStage({ company, employee, d, gratifTotal }) {
  return [
    ['Attestation', `${company.name}${company.siret ? `, SIRET ${company.siret}` : ''}, atteste que ${employee.first_name} ${employee.last_name.toUpperCase()}${employee.birth_date ? `, né(e) le ${frDate(employee.birth_date)}` : ''}, a effectué un stage au sein de l'entreprise du ${frDate(d.date_debut)} au ${frDate(d.date_fin)}${d.ecole ? `, dans le cadre de sa formation à ${d.ecole}${d.formation ? ` (${d.formation})` : ''}` : ''}.`],
    ['Missions', d.poste || '-'],
    ['Durée effective', `${d.heures_effectives || '-'} heures de présence`],
    ['Gratification', gratifTotal != null ? `Montant total versé : ${euros(gratifTotal)}` : 'Aucune gratification versée'],
    ['Information', "Les stages gratifiés de plus de 2 mois peuvent être pris en compte pour la retraite, sous conditions et sur demande de l'intéressé(e) auprès de sa caisse de retraite, dans les deux ans suivant la fin du stage."],
  ];
}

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
  write(ctx.attestation ? 'ATTESTATION DE STAGE' : TITLES[kind], { bold: true, size: 14, color: bordeaux });
  if (kind === 'avenant') write(ctx.title || '', { color: grey });
  y -= 10;
  if (ctx.fiche || ctx.attestation) {
    const rows = ctx.attestation ? attestationStage(ctx.attestation) : ficheLines(kind, d, ctx, ctx.info || {});
    rows.forEach(([t, txt]) => { write(t, { bold: true, color: bordeaux }); write(txt || '-'); y -= 5; });
    if (ctx.fiche) write(`Document de préparation généré par ZotRH : il ne remplace pas le ${KINDS[kind].officiel}.`, { size: 8, color: grey });
    if (ctx.attestation) { y -= 10; write(`Fait le ${frDate(ctx.attestation.date)}, pour ${company.name}`, { x: 320, width: 235 }); }
    const pg = pdf.getPages();
    pg.forEach((p, i) => p.drawText(safe(`${company.name} - ${employee.first_name} ${employee.last_name} - page ${i + 1}/${pg.length}`), { x: 40, y: 30, size: 7, font, color: grey }));
    return Buffer.from(await pdf.save());
  }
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
  write(ctx.employerSigned ? `« Lu et approuvé » · Signé électroniquement par ${ctx.employerSigned.name} le ${frDate(ctx.employerSigned.at.slice(0, 10))}` : 'Signature', { width: 240, size: 9, color: grey });
  y = top;
  write('Le salarié', { bold: true, x: 320, width: 235 });
  write(kind === 'avenant' ? 'Signature électronique via ZotRH, précédée de « Lu et approuvé »' : 'Signature électronique via ZotRH, précédée de « Lu et approuvé, bon pour accord »', { x: 320, width: 235, size: 9, color: grey });
  const pages = pdf.getPages();
  pages.forEach((p, i) => p.drawText(safe(`${company.name} - ${TITLES[kind].toLowerCase()} - ${employee.first_name} ${employee.last_name} - page ${i + 1}/${pages.length}`), { x: 40, y: 30, size: 7, font, color: grey }));
  return Buffer.from(await pdf.save());
}

module.exports = { KINDS, PRESCRIPTEURS, CATEGORIES, MOTIFS, AVENANTS, ESSAI_CDI, check, checkOfficiel, clauses, render, apprentiPct, proPct, ageAt };
