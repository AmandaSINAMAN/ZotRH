'use strict';
// Moteur de paie ZotRH, appuyé sur le moteur de calcul officiel de l'Urssaf et de beta.gouv
// (« modèle social », publicodes, licence MIT : https://github.com/betagouv/mon-entreprise).
// Les taux légaux, le SMIC, le plafond de la Sécurité sociale, la réduction générale et la LODEOM
// viennent de ce moteur, mis à jour par l'Urssaf. ZotRH y ajoute ce qu'il ne couvre pas :
// prévoyance conventionnelle, absences, maintien de salaire, prélèvement à la source au taux transmis.

const CP = require('./conges');

let loaded = null;
/** Charge le moteur officiel (module ES) une seule fois. */
let base = null;
/** Moteur prêt à l'emploi, sans situation (copie du moteur analysé une fois). */
const fresh = () => base.shallowCopy();
async function load() {
  if (!loaded) {
    loaded = (async () => {
      const [{ default: Engine }, { default: rules }] = await Promise.all([import('publicodes'), import('modele-social')]);
      const pkg = require('modele-social/package.json');
      // Les règles officielles sont analysées une seule fois ; chaque calcul part d'une copie légère (bien plus rapide)
      base = new Engine(rules, { logger: quiet });
      return { Engine, rules, version: pkg.version };
    })();
  }
  return loaded;
}

const quiet = { log() {}, warn() {}, error() {} };
const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const euro = (x) => `${r2(x)} €/mois`;

// Lignes du bulletin, dans l'ordre et avec les libellés du bulletin clarifié (arrêté du 25 février 2016)
const LINES = [
  { group: 'Santé', label: 'Sécurité sociale - Maladie, maternité, invalidité, décès', sal: 'salarié . cotisations . maladie . salarié', pat: 'salarié . cotisations . maladie . employeur' },
  { group: 'Santé', label: 'Complémentaire santé (mutuelle)', sal: 'salarié . cotisations . prévoyances . santé . salarié', pat: 'salarié . cotisations . prévoyances . santé . employeur' },
  { group: 'Accidents du travail - maladies professionnelles', label: 'Accidents du travail - maladies professionnelles', pat: 'salarié . cotisations . ATMP' },
  { group: 'Retraite', label: 'Sécurité sociale plafonnée', sal: 'salarié . cotisations . vieillesse . plafonnée . salarié', pat: 'salarié . cotisations . vieillesse . plafonnée . employeur' },
  { group: 'Retraite', label: 'Sécurité sociale déplafonnée', sal: 'salarié . cotisations . vieillesse . déplafonnée . salarié', pat: 'salarié . cotisations . vieillesse . déplafonnée . employeur' },
  { group: 'Retraite', label: 'Complémentaire Agirc-Arrco (tranche 1 et 2, CEG, CET)', sal: 'salarié . cotisations . retraite complémentaire-CEG-CET . salarié', pat: 'salarié . cotisations . retraite complémentaire-CEG-CET . employeur' },
  { group: 'Retraite', label: 'APEC (cadres)', sal: 'salarié . cotisations . APEC . salarié', pat: 'salarié . cotisations . APEC . employeur' },
  { group: 'Famille', label: 'Famille - Sécurité sociale', pat: 'salarié . cotisations . allocations familiales' },
  { group: 'Assurance chômage', label: 'Assurance chômage (y compris AGS)', pat: 'salarié . cotisations . assurance chômage' },
  { group: "Autres contributions dues par l'employeur", label: "Autres contributions dues par l'employeur", detail: "FNAL, CSA, formation professionnelle, taxe d'apprentissage, dialogue social", pat: 'salarié . cotisations . autres employeur' },
  { group: 'CSG / CRDS', label: "CSG déductible de l'impôt sur le revenu", sal: 'salarié . cotisations . CSG-CRDS . CSG . déductible' },
  { group: 'CSG / CRDS', label: "CSG/CRDS non déductible de l'impôt sur le revenu", sal: 'salarié . cotisations . CSG-CRDS . sur revenus imposables non déductible' },
  { group: 'CSG / CRDS', label: 'CSG/CRDS sur heures supplémentaires défiscalisées', sal: 'salarié . cotisations . CSG-CRDS . sur revenus non imposables' },
];

/**
 * Calcule le bulletin d'un salarié pour un mois.
 * @param {object} p
 * @param {string} p.period 'YYYY-MM'
 * @param {object} p.company { at_rate, lodeom_bareme, headcount, mutuelle_cents, mutuelle_employer_pct,
 *   prev_employer_pct, prev_employee_pct, prev_cadre_employer_pct }
 * @param {object} p.employee { contract_type, cadre, weekly_hours, base_salary_cents, start_date, mutuelle, pas_rate }
 * @param {object} p.vars { overtime_25, overtime_50, complementary, absence_hours_unpaid, sick_hours, sick_maintain_pct,
 *   ijss_cents, bonus_cents, holiday_hours }
 */
async function computePayslip({ period, company, employee, vars = {} }) {
  if (employee.contract_type === 'STAGE') return computeStage({ period, company, employee, vars });
  const { Engine, rules, version } = await load();
  const e = fresh();
  const warnings = [];
  const [y, m] = period.split('-');
  const weekly = Number(employee.weekly_hours || 35);
  const monthlyHours = Math.round(weekly * 52 / 12 * 100) / 100; // 151,67 h pour 35 h
  const base = (employee.base_salary_cents || 0) / 100;
  if (!base) warnings.push('Salaire de base non renseigné dans la fiche du salarié.');
  const hourly = monthlyHours ? base / monthlyHours : 0;

  // Éléments de brut calculés par ZotRH (absences, maintien de salaire, prime, férié travaillé)
  const gross = [{ label: 'Salaire de base', base: monthlyHours, rate: r2(hourly * 10000) / 10000, amount: r2(base), unit: 'h' }];
  const unpaid = Number(vars.absence_hours_unpaid || 0), sick = Number(vars.sick_hours || 0);
  let subrogationGross = 0;
  let cpInfo = null; // congés payés pris dans le mois : méthode retenue
  let subrogationNet = 0; // IJSS nettes reçues par l'employeur de la CGSS (subrogation), reversées au salarié avec le salaire
  const entryExit = Number(vars.entry_exit_hours || 0);
  if (entryExit) gross.push({ label: 'Absences entrée / sortie', base: entryExit, rate: r2(hourly * 10000) / 10000, amount: -r2(entryExit * hourly), unit: 'h' });
  if (unpaid) gross.push({ label: 'Absence non rémunérée', base: unpaid, rate: r2(hourly * 10000) / 10000, amount: -r2(unpaid * hourly), unit: 'h' });
  if (sick) {
    gross.push({ label: 'Absence maladie', base: sick, rate: r2(hourly * 10000) / 10000, amount: -r2(sick * hourly), unit: 'h' });
    const pct = Number(vars.sick_maintain_pct ?? 0);
    if (Array.isArray(vars.sick_phases)) {
      // Arrêt de travail déclaré : maintien par taux (carence et jours non indemnisés exclus), IJSS déduites
      const ijGross = (vars.ijss_cents || 0) / 100, ijNet = vars.ijss_net_cents != null ? vars.ijss_net_cents / 100 : r2(ijGross * (1 - 0.067));
      let maintained = 0;
      const phaseLines = [];
      for (const ph of vars.sick_phases) {
        const amount = r2(Number(ph.hours) * hourly * Number(ph.pct) / 100);
        if (!amount) continue;
        maintained += amount;
        phaseLines.push({ label: `Maintien de salaire (${String(ph.pct).replace('.', ',')} %)`, base: Number(ph.hours), rate: r2(hourly * Number(ph.pct) / 100 * 10000) / 10000, amount, unit: 'h' });
      }
      maintained = r2(maintained);
      const ijDays = vars.ij_days ? ` (${vars.ij_days} j)` : '';
      if (vars.subrogation) {
        // Subrogation : l'employeur verse le salaire maintenu et reçoit les IJSS de la CPAM
        gross.push(...phaseLines);
        const ded = Math.min(ijGross, maintained);
        if (ded) gross.push({ label: `Indemnités journalières de Sécurité sociale brutes${ijDays}`, amount: -r2(ded) });
        subrogationGross = r2(ded);
        subrogationNet = maintained ? r2(ijNet * (ijGross ? ded / ijGross : 0)) : 0;
        if (ijGross > maintained) warnings.push("Subrogation : les IJSS dépassent le salaire maintenu ; vérifiez le maintien ou reversez l'excédent au salarié.");
      } else if (maintained) {
        // Sans subrogation : la CPAM paie les IJSS au salarié, l'employeur verse le complément
        const compl = Math.max(0, r2(maintained - ijGross));
        gross.push({ label: `Complément employeur (maintien ${vars.sick_phases.map((p) => `${String(p.pct).replace('.', ',')} %`).join(' puis ')}${ijGross ? ', IJSS déduites' : ''})`, amount: compl });
      }
      if (vars.sick_phases.length && !vars.ijss_cents) warnings.push("Arrêt de travail : montant des IJSS inconnu, maintien calculé sans les déduire (renseignez-le dans l'arrêt).");
    } else if (pct) {
      // Maintien de salaire conventionnel, sous déduction des indemnités journalières de la Sécurité sociale
      const ijss = (vars.ijss_cents || 0) / 100;
      const maintain = Math.max(0, r2(sick * hourly * pct / 100 - ijss));
      gross.push({ label: `Maintien de salaire (${pct} %)${ijss ? ', IJSS déduites' : ''}`, amount: maintain });
      if (!vars.ijss_cents) warnings.push('Arrêt maladie : indemnités journalières (IJSS) non saisies, maintien calculé sans les déduire.');
    }
  }
  // Congés payés pris : absence au taux horaire, puis indemnité la plus favorable (maintien ou dixième)
  const cpDays = Number(vars.cp_days || 0);
  if (cpDays > 0) {
    const ref = vars.cp_ref || {};
    const ind = CP.indemnity({ cpDays, hourly, weekly, refGross: ref.gross ?? null, refDays: ref.days || 0 });
    gross.push({ label: `Absence congés payés (${String(cpDays).replace('.', ',')} j)`, base: ind.hours, rate: r2(hourly * 10000) / 10000, amount: -ind.maintien, unit: 'h' });
    gross.push({ label: `Indemnité de congés payés (${ind.method === 'dixieme' ? 'règle du dixième' : 'maintien de salaire'})`, base: ind.hours, amount: ind.amount, unit: 'h' });
    cpInfo = { days: cpDays, ...ind, ref_label: ref.label || null, ref_complete: Boolean(ref.complete) };
    if (ref.gross == null || !ref.days) warnings.push('Congés payés : base de la période de référence inconnue, seul le maintien de salaire est appliqué (renseignez la reprise dans la fiche du salarié).');
    else if (!ref.complete) warnings.push(`Congés payés : période de référence incomplète (${ref.months || 0} mois de bulletins), comparaison avec le dixième à vérifier.`);
  }
  const prime = (vars.bonus_cents || 0) / 100;
  if (prime) gross.push({ label: 'Prime', amount: r2(prime) });
  // Avantage en nature : soumis à cotisations et à l'impôt comme un salaire, puis déduit du net (il a été fourni en nature)
  const aen = (vars.aen_cents || 0) / 100;
  if (aen) gross.push({ label: 'Avantage en nature', amount: r2(aen) });
  // Éléments du catalogue (préparation de la paie) : gains soumis, avantages en nature, retenues sur le brut
  const itemList = Array.isArray(vars.items) ? vars.items : [];
  const transportPart = Math.min(1, weekly / 17.5);
  const amt = (it) => (it.unit === 'abo' ? r2(Number(it.value) * (it.rate_pct ?? 50) / 100 * transportPart) : it.unit === '€' ? Number(it.value) : it.unit === 'h' && it.rate_pct != null ? r2(Number(it.value) * hourly * it.rate_pct / 100)
    : it.unit === 'nb' && it.unit_value != null ? r2(Number(it.value) * it.unit_value) : null);
  let itemBrut = 0, itemAen = 0;
  for (const it of itemList) {
    const a = amt(it);
    if (a == null && ['brut', 'aen', 'retenue_brut', 'frais', 'retenue_net'].includes(it.treatment)) { warnings.push(`« ${it.label} » : montant à préciser (réglage de l'élément de paie)`); continue; }
    if (it.unit === 'abo') {
      if ((it.rate_pct ?? 50) < 50) warnings.push(`« ${it.label} » : la prise en charge de l'abonnement doit être d'au moins 50 %.`);
      if ((it.rate_pct ?? 50) > 50) warnings.push(`« ${it.label} » : prise en charge au-delà de 50 %, la part en plus peut être soumise aux cotisations : vérifiez sur urssaf.fr.`);
      it.label = `${it.label} : ${it.rate_pct ?? 50} % de ${String(Number(it.value).toFixed(2)).replace('.', ',')} €${transportPart < 1 ? ', au prorata (moins d\'un mi-temps)' : ''}`;
    }
    if (it.treatment === 'brut') { gross.push({ label: it.label, amount: r2(a), ...(it.unit === 'h' ? { base: Number(it.value), unit: 'h' } : {}) }); itemBrut += a; }
    else if (it.treatment === 'aen') { gross.push({ label: it.label, amount: r2(a) }); itemAen += a; }
    else if (it.treatment === 'retenue_brut') gross.push({ label: it.label, amount: -r2(a) });
  }
  const bonus = prime + aen + itemBrut + itemAen;
  const holidayH = Number(vars.holiday_hours || 0);
  if (holidayH) gross.push({ label: 'Majoration jour férié travaillé (100 %)', base: holidayH, rate: r2(hourly * 10000) / 10000, amount: r2(holidayH * hourly) });
  // Repos compensateur « heure pour heure » (accord d'entreprise) : la majoration des heures converties reste payée
  const rccMaj = Number(vars.rcc_maj_hours || 0);
  if (rccMaj) gross.push({ label: 'Majoration des heures sup remplacées par un repos', base: rccMaj, rate: r2(hourly * 10000) / 10000, amount: r2(rccMaj * hourly), unit: 'h' });
  const brutHorsHeures = r2(gross.reduce((s, g) => s + g.amount, 0));
  // Primes et commissions : déclarées au moteur comme primes (exclues du prorata d'un mois incomplet)
  const salaireContrat = r2(brutHorsHeures - bonus);
  const hoursProrata = monthlyHours ? (monthlyHours - entryExit - unpaid - sick) / monthlyHours : 1;

  // Présence au contrat sur le mois (entrée ou sortie en cours de mois), en jours calendaires
  const mStart0 = `${y}-${m}-01`, mEnd0 = new Date(Date.UTC(Number(y), Number(m), 0)).toISOString().slice(0, 10);
  const from0 = employee.start_date > mStart0 ? employee.start_date : mStart0, to0 = employee.end_date && employee.end_date < mEnd0 ? employee.end_date : mEnd0;
  const contractRatio = Math.max(0, Math.min(1, (Math.round((Date.parse(to0) - Date.parse(from0)) / 86400000) + 1) / Number(mEnd0.slice(8))));
  const SMIC_H = (() => { const g = fresh(); g.setSituation({ date: `01/${m}/${y}` }); return g.evaluate('SMIC . horaire').nodeValue || 0; })();
  const contract = { CDI: "'CDI'", CDD: "'CDD'", APPRENTISSAGE: "'apprentissage'", STAGE: "'stage'" }[employee.contract_type] || "'CDI'";
  const otHours = Number(vars.overtime_25 || 0) + Number(vars.overtime_50 || 0);
  const situation = {
    date: `01/${m}/${y}`,
    'salarié . contrat': contract,
    'salarié . contrat . salaire brut': euro(salaireContrat),
    'salarié . contrat . statut cadre': employee.cadre ? 'oui' : 'non',
    'salarié . contrat . date d\'embauche': employee.start_date.split('-').reverse().join('/'),
    'établissement . commune . département': "'La Réunion'",
    'entreprise . salariés . effectif': String(company.headcount || 1),
  };
  // Versement mobilité : taux de l'intercommunalité où se trouve l'établissement du salarié (dû à partir de 11 salariés)
  if (employee.vm_rate != null && Number(employee.vm_rate) > 0) situation['établissement . commune . taux versement mobilité'] = `${Number(employee.vm_rate)}%`;
  // CDD : le moteur officiel répartit les indemnités de fin de contrat sur chaque mois ; en paie réelle, elles
  // sont versées à la fin du contrat. ZotRH les neutralise et prévient le dernier mois.
  if (employee.contract_type === 'CDD') {
    situation['salarié . rémunération . indemnités CDD'] = '0 €/mois';
    if (employee.end_date && employee.end_date.slice(0, 7) === period) warnings.push("Dernier mois du CDD : ajoutez l'indemnité de fin de contrat (10 % des salaires bruts du contrat) et l'indemnité compensatrice de congés payés non pris (champ « Prime »).");
  }
  if (company.lodeom_bareme) situation['salarié . cotisations . exonérations . lodeom . zone un . barèmes'] = `'${company.lodeom_bareme}'`;
  // Aucun barème LODEOM choisi : réduction générale (sans ce réglage, le moteur appliquait la LODEOM sous 11 salariés
  // et aucune réduction au-delà)
  if (!company.lodeom_bareme) situation['salarié . cotisations . exonérations . lodeom'] = 'non';
  // Entreprise sans droit à la LODEOM (11 salariés ou plus, hors secteurs éligibles) : réduction générale
  if (company.lodeom_info) {
    try {
      const li = JSON.parse(company.lodeom_info);
      if (li.secteur === 'non' && Number(company.headcount || 0) >= 11) situation['salarié . cotisations . exonérations . lodeom'] = 'non';
    } catch { /* questionnaire illisible : LODEOM par défaut */ }
  }
  if (company.at_rate != null) situation['établissement . taux ATMP'] = `${company.at_rate}%`;
  if (weekly < 35) {
    situation['salarié . contrat . temps de travail . temps partiel'] = 'oui';
    situation['salarié . contrat . temps de travail . temps partiel . heures par semaine'] = `${weekly} heures/semaine`;
  }
  // Mois incomplet (entrée, sortie, absence) : le SMIC de référence des exonérations est proratisé
  if (entryExit || unpaid || sick) situation['salarié . mois incomplet . rémunération équivalente mois complet'] = euro(base);
  if (bonus) situation['salarié . rémunération . primes . activité . base'] = euro(bonus);
  // Mois incomplet : SMIC de la réduction (LODEOM / réduction générale) proratisé selon les heures rémunérées
  if (hoursProrata < 1) situation['salarié . temps de travail . SMIC'] = euro(SMIC_H * (monthlyHours * hoursProrata + otHours));
  if (otHours) situation['salarié . temps de travail . heures supplémentaires'] = `${r2(otHours)} heure/mois`;
  if (vars.complementary) situation['salarié . temps de travail . heures complémentaires'] = `${r2(vars.complementary)} heure/mois`;
  const mutuelle = employee.mutuelle === 'adherent' ? (company.mutuelle_cents || 0) / 100 : 0;
  situation['salarié . cotisations . prévoyances . santé . montant'] = euro(mutuelle);
  if (mutuelle) situation['salarié . cotisations . prévoyances . santé . taux employeur'] = `${company.mutuelle_employer_pct ?? 50}%`;
  if (employee.pas_rate != null && employee.pas_rate !== '') {
    situation['impôt . méthode de calcul'] = "'taux personnalisé'";
    situation['impôt . taux personnalisé'] = `${employee.pas_rate}%`;
  } else {
    situation['impôt . méthode de calcul'] = "'taux neutre'";
    if (employee.contract_type !== 'APPRENTISSAGE') warnings.push('Taux de prélèvement à la source non transmis : taux neutre (barème Réunion) appliqué.');
  }
  // Apprentis sous contrat conclu avant le 1er mars 2025 : ancien régime (exonération des cotisations salariales
  // jusqu'à 79 % du SMIC, pas de CSG/CRDS). Le moteur officiel n'applique que le nouveau régime : ZotRH corrige.
  const oldApprentice = employee.contract_type === 'APPRENTISSAGE' && employee.start_date < '2025-03-01';
  if (oldApprentice) {
    e.setSituation({ date: situation.date });
    // SMIC mensuel du temps de travail du salarié (le moteur le proratise déjà en cas de mois incomplet)
    const smicM = r2((e.evaluate('SMIC . horaire').nodeValue || 0) * 151.67 * Math.min(1, weekly / 35));
    // Seuil d'exonération sur le SMIC du mois complet, même en cas d'entrée ou d'absence (pratique constatée)
    situation['salarié . contrat . apprentissage . assiette réduite apprentissage'] = euro(Math.max(0, brutHorsHeures - 0.79 * smicM * contractRatio));
    situation['salarié . contrat . apprentissage . assiette réduite apprentissage . CSG-CRDS'] = '0 €/mois';
  }
  e.setSituation(situation);
  const v = (name) => { try { return r2(e.evaluate(name).nodeValue || 0); } catch { return 0; } };
  const raw = (name) => { try { return Number(e.evaluate(name).nodeValue) || 0; } catch { return 0; } }; // sans arrondi (coefficients)

  const brut = v('salarié . rémunération . brut');
  const otAmount = r2(brut - brutHorsHeures);
  if (otAmount > 0.004) gross.push({ label: 'Heures supplémentaires / complémentaires majorées', base: r2(otHours + Number(vars.complementary || 0)), amount: otAmount, unit: 'h' });

  const lines = LINES.map((l) => ({ group: l.group, label: l.label, employee: l.sal ? v(l.sal) : 0, employer: l.pat ? v(l.pat) : 0 }))
    .filter((l) => l.employee || l.employer);

  // Prévoyance conventionnelle (non couverte par le moteur officiel) : taux de l'entreprise sur la tranche 1
  // (jusqu'au plafond de la Sécurité sociale) et sur la tranche 2 (au-delà)
  const pmss = v('plafond sécurité sociale');
  const t1 = Math.min(brut, pmss), t2 = Math.max(0, brut - pmss);
  const rate = (k, k2) => [Number(company[k] || 0), Number(company[k2] ?? company[k] ?? 0)];
  const [pe1, pe2] = rate('prev_employer_pct', 'prev_employer_pct_t2'), [ps1, ps2] = rate('prev_employee_pct', 'prev_employee_pct_t2');
  // Montant fixe (€ par mois) quand l'entreprise l'a renseigné, sinon pourcentage des tranches
  const fixedE = company.prev_employer_cents != null && company.prev_employer_cents !== '' ? Number(company.prev_employer_cents) / 100 : null;
  const fixedS = company.prev_employee_cents != null && company.prev_employee_cents !== '' ? Number(company.prev_employee_cents) / 100 : null;
  const prevE = fixedE != null ? r2(fixedE) : r2((t1 * pe1 + t2 * pe2) / 100), prevS = fixedS != null ? r2(fixedS) : r2((t1 * ps1 + t2 * ps2) / 100);
  const prevCadre = employee.cadre ? v('salarié . cotisations . prévoyances . employeur . cadres') : 0;
  if (prevE || prevS || prevCadre) {
    const lastHealth = lines.reduce((k, l, i) => (l.group === 'Santé' ? i : k), -1);
    lines.splice(lastHealth + 1, 0, { group: 'Santé', label: 'Prévoyance incapacité, invalidité, décès', employee: prevS, employer: r2(prevE + prevCadre) });
  }
  // La part patronale de prévoyance entre dans l'assiette de la CSG/CRDS (9,70 %)
  // Apprentis : pas de CSG/CRDS sur la prévoyance patronale sous l'ancien régime, ni sous 50 % du SMIC
  const apprenticeCsgFree = employee.contract_type === 'APPRENTISSAGE' && (oldApprentice
    || brutHorsHeures <= 0.5 * v('SMIC . horaire') * 151.67 * Math.min(1, weekly / 35) * contractRatio);
  const csgPrev = apprenticeCsgFree ? 0 : r2(prevE * 0.097);
  if (csgPrev) lines.push({ group: 'CSG / CRDS', label: 'CSG/CRDS sur prévoyance patronale', employee: csgPrev, employer: 0 });

  const exoEmployer = v('salarié . cotisations . exonérations . employeur');
  const exoEmployee = v('salarié . cotisations . exonérations . salarié');
  const lodeom = v('salarié . cotisations . exonérations . lodeom . montant');
  const rgdu = v('salarié . cotisations . exonérations . RGDU');
  if (exoEmployer) lines.push({ group: 'Exonérations, écrêtements et allègements de cotisations', label: lodeom >= rgdu && lodeom ? 'Exonération LODEOM (Outre-mer)' : 'Réduction générale des cotisations', employee: 0, employer: -exoEmployer });
  if (exoEmployee) lines.push({ group: 'Exonérations, écrêtements et allègements de cotisations', label: 'Réduction de cotisations salariales (heures supplémentaires)', employee: -exoEmployee, employer: 0 });

  const extraEmployee = r2(prevS + csgPrev);
  const totalEmployee = r2(lines.reduce((s, l) => s + l.employee, 0));
  // Versement mobilité : sorti des « autres contributions » pour figurer sur sa propre ligne
  const vmAmount = v('salarié . cotisations . versement mobilité');
  if (vmAmount) {
    const other = lines.find((l) => l.label === "Autres contributions dues par l'employeur");
    if (other) other.employer = r2(other.employer - vmAmount);
    lines.splice(other ? lines.indexOf(other) + 1 : lines.length, 0, { group: "Autres contributions dues par l'employeur", label: `Versement mobilité (${String(Number(employee.vm_rate)).replace('.', ',')} %)`, employee: 0, employer: vmAmount });
  }
  const totalEmployer = r2(lines.reduce((s, l) => s + l.employer, 0));
  const netBefore = r2(v('salarié . rémunération . net . à payer avant impôt') - extraEmployee);
  // Net imposable = net à payer + CSG/CRDS non déductible + part patronale de la complémentaire santé
  // (la prévoyance patronale obligatoire n'est pas imposable)
  const csgNonDed = v('salarié . cotisations . CSG-CRDS . sur revenus imposables non déductible') + (apprenticeCsgFree ? 0 : r2(prevE * 0.029));
  // IJSS versées par subrogation : imposables (après CSG déductible de 3,8 %), pour moitié en accident du travail
  const ijTaxable = subrogationGross ? r2(subrogationGross * 0.962 * Number(vars.ij_taxable_pct ?? 100) / 100) : 0;
  const netTaxable = r2(netBefore + csgNonDed + v('salarié . cotisations . prévoyances . santé . employeur') + ijTaxable);
  // Salaire d'apprenti exonéré d'impôt sur le revenu dans la limite du SMIC : base du prélèvement réduite
  const pasBase = employee.contract_type === 'APPRENTISSAGE' ? Math.max(0, r2(netTaxable - v('SMIC'))) : netTaxable;
  const pasRate = employee.pas_rate != null && employee.pas_rate !== '' ? Number(employee.pas_rate) : null;
  const neutral = () => { // grille officielle du taux neutre « Guadeloupe, Réunion, Martinique » sur la base du prélèvement
    const g = fresh();
    g.setSituation({ date: situation.date, 'établissement . commune . département': "'La Réunion'", 'impôt . méthode de calcul': "'taux neutre'", 'impôt . revenu imposable': euro(pasBase) });
    try { return r2(g.evaluate("impôt . taux neutre d'impôt sur le revenu . barème Guadeloupe Réunion Martinique").nodeValue || 0); } catch { return 0; }
  };
  const appliedRate = pasRate != null ? pasRate : neutral();
  const pas = r2(pasBase * appliedRate / 100);
  // Frais professionnels remboursés (non soumis à cotisations ni à l'impôt) : ajoutés au net payé
  // Frais kilométriques (barème de l'entreprise) : remboursement non soumis, ajouté aux frais
  const kmQty = Number(vars.km || 0) + itemList.filter((it) => it.treatment === 'km').reduce((s, it) => s + Number(it.value || 0), 0);
  const kmAmount = r2(kmQty * Number(company.km_rate || 0));
  if (kmQty && !company.km_rate) warnings.push('Frais kilométriques saisis sans tarif au km : renseignez-le dans les paramètres de paie.');
  const itemFrais = itemList.filter((it) => it.treatment === 'frais').reduce((s, it) => s + (amt(it) || 0), 0);
  const expenses = r2((vars.expenses_cents || 0) / 100 + kmAmount + itemFrais);
  // Détail des remboursements non soumis, une ligne par élément sur le bulletin (transport, primes de mobilité…)
  const expenseLines = itemList.filter((it) => it.treatment === 'frais' && amt(it)).map((it) => ({ label: it.label, amount: r2(amt(it)) }));
  if (kmAmount) expenseLines.push({ label: `Frais kilométriques (${kmQty} km)`, amount: kmAmount });
  // Retenues sur le net : acompte déjà versé, part salariale des titres-restaurant, avantage en nature déjà fourni
  const advance = r2((vars.advance_cents || 0) / 100 + itemList.filter((it) => it.treatment === 'retenue_net').reduce((s, it) => s + (amt(it) || 0), 0));
  // Détail des retenues sur le net, une ligne par élément (participation à un avantage, remboursement de prêt…)
  const netLines = itemList.filter((it) => it.treatment === 'retenue_net' && amt(it)).map((it) => ({ label: it.label, amount: r2(amt(it)) }));
  const mealCount = Number(vars.meal_count || 0) + itemList.filter((it) => it.treatment === 'tr').reduce((s, it) => s + Number(it.value || 0), 0);
  const meals = r2(mealCount * ((company.tr_value_cents || 0) / 100) * (1 - (company.tr_employer_pct ?? 50) / 100));
  if (mealCount && !company.tr_value_cents) warnings.push('Titres-restaurant saisis sans valeur du titre : renseignez-la dans les paramètres de paie.');
  const aenTotal = r2(aen + itemAen);
  const netPaid = r2(netBefore - pas + expenses - aenTotal - advance - meals + subrogationNet);
  const netSocial = r2(v('salarié . rémunération . montant net social') - prevS);

  if (Math.abs(totalEmployee - r2(brut - netBefore)) > 0.05) warnings.push(`Contrôle : écart de ${r2(totalEmployee - (brut - netBefore))} € entre cotisations salariales et brut − net.`);
  return {
    engine: { name: 'modèle social (Urssaf / beta.gouv)', version },
    period, gross, brut, lines,
    totals: {
      employee: totalEmployee, employer: totalEmployer, net_before_tax: netBefore, net_taxable: netTaxable,
      expenses, expense_lines: expenseLines, ijss_net: subrogationNet, conges: cpInfo, km_amount: kmAmount, aen_deduction: aenTotal, advance, advance_lines: netLines, meals, pas_rate: appliedRate, pas_neutral: pasRate == null, pas_base: pasBase, pas, net_paid: netPaid, net_to_pay: r2(netPaid + pas), net_social: netSocial, employer_cost: r2(brut + totalEmployer),
      exonerations: r2(exoEmployer), lodeom: r2(lodeom),
    },
    parameters: { smic_hourly: v('SMIC . horaire'), pmss: v('plafond sécurité sociale'), monthly_hours: monthlyHours },
    // Éléments nécessaires à la DSN (bases et ventilations), calculés une fois pour toutes
    dsn: (() => {
      const smicFull = r2(v('SMIC . horaire') * 151.67 * Math.min(1, weekly / 35));
      const prorata = hoursProrata;
      const smicP = r2(smicFull * prorata);
      const apprentice = employee.contract_type === 'APPRENTISSAGE';
      // Part exonérée de l'apprenti : sur le SMIC du mois complet (le SMIC proratisé ne sert qu'à la réduction)
      const exempt = apprentice ? r2(Math.min(brut, (oldApprentice ? 0.79 : 0.5) * smicFull * contractRatio)) : 0;
      // Plafond proratisé en jours calendaires (entrée, sortie, absence) et selon le temps partiel
      const mStart = `${y}-${m}-01`, mEnd = new Date(Date.UTC(Number(y), Number(m), 0)).toISOString().slice(0, 10);
      const dim = Number(mEnd.slice(8));
      const from = employee.start_date > mStart ? employee.start_date : mStart, to = employee.end_date && employee.end_date < mEnd ? employee.end_date : mEnd;
      const calDays = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1 - Math.round((unpaid + sick) / (weekly / 5)));
      const pmssP = r2(pmss * calDays / dim * Math.min(1, weekly / 35));
      const T = v('salarié . cotisations . exonérations . T'), Trc = v('salarié . cotisations . exonérations . T . retraite complémentaire');
      const lod = r2(v('salarié . cotisations . exonérations . lodeom . montant') || v('salarié . cotisations . exonérations . RGDU'));
      // Part de la réduction imputée sur la retraite complémentaire (le coefficient T_rc est exprimé en %)
      const lodRc = T ? r2(lod * (Trc / 100) / T) : 0;
      return {
        smic_prorata: smicP, pmss_prorata: pmssP, days: calDays, plafonnee: r2(Math.min(brut, pmssP)), exempt, apprentice, old_apprentice: oldApprentice,
        csg_base: r2(v('salarié . cotisations . CSG-CRDS . assiette de base') + (apprenticeCsgFree ? 0 : prevE)),
        maladie_rate: brut ? r2(v('salarié . cotisations . maladie . employeur') / (brut - exempt * 0) * 100) : 7,
        af_rate: brut ? r2(v('salarié . cotisations . allocations familiales') / brut * 100) : 3.45,
        reduction: lod, reduction_rc: lodRc, reduction_urssaf: r2(lod - lodRc), reduction_is_lodeom: Boolean(v('salarié . cotisations . exonérations . lodeom . montant')),
        // Contrôle de la LODEOM : éléments du calcul officiel (SMIC de référence du mois, coefficient, paramètre T, barème)
        lodeom_detail: { smic_ref: r2(raw('salarié . temps de travail . SMIC')), coefficient: raw('salarié . cotisations . exonérations . lodeom . montant . coefficient'),
          T: raw('salarié . cotisations . exonérations . T'), bareme: company.lodeom_bareme || null, seuil_inflexion: raw('salarié . cotisations . exonérations . lodeom . montant . seuil inflexion'),
          seuil_intermediaire: raw('salarié . cotisations . exonérations . lodeom . montant . seuil intermédiaire'), seuil_sortie: raw('salarié . cotisations . exonérations . lodeom . montant . seuil sortie'),
          brut_reduction: r2(raw('salarié . rémunération . brut')) },
        vm: vmAmount, vm_rate: employee.vm_rate ?? null, vm_insee: employee.vm_insee ?? null,
        prev_employer: prevE, prev_employee: prevS, mutuelle_employer: v('salarié . cotisations . prévoyances . santé . employeur'),
        mutuelle_employee: v('salarié . cotisations . prévoyances . santé . salarié'), at_rate: company.at_rate ?? null,
        hours: r2(monthlyHours - entryExit - unpaid - sick), absence_hours: r2(unpaid + sick), entry_exit_hours: entryExit,
        base_salary: r2(base), base_after_absence: r2(base - (entryExit + unpaid + sick) * hourly),
      };
    })(),
    regime: oldApprentice ? 'apprenti, contrat antérieur au 1er mars 2025 (exonération jusqu\'à 79 % du SMIC)' : null,
    warnings,
  };
}

/**
 * Gratification de stage. Exonérée dans la limite de 15 % du plafond horaire de la Sécurité sociale par heure
 * de présence (franchise) ; seule la part au-delà est soumise à cotisations et CSG/CRDS. Pas d'assurance chômage,
 * de retraite complémentaire ni de mutuelle obligatoire. Le plafond horaire vient du moteur officiel.
 */
async function computeStage({ period, company, employee, vars }) {
  const { Engine, rules, version } = await load();
  const [y, m] = period.split('-');
  const e = fresh();
  e.setSituation({ date: `01/${m}/${y}` });
  const v = (n) => { try { return r2(e.evaluate(n).nodeValue || 0); } catch { return 0; } };
  const warnings = [];
  const weekly = Number(employee.weekly_hours || 35);
  const monthlyHours = Math.round(weekly * 52 / 12 * 100) / 100;
  const base = (employee.base_salary_cents || 0) / 100;
  if (!base) warnings.push('Montant mensuel de la gratification non renseigné dans la fiche du stagiaire (champ « salaire de base »).');
  const hourly = monthlyHours ? base / monthlyHours : 0;
  const absent = Number(vars.entry_exit_hours || 0) + Number(vars.absence_hours_unpaid || 0) + Number(vars.sick_hours || 0);
  const presence = Number(vars.stage_hours ?? Math.max(0, monthlyHours - absent));
  const gross = [{ label: 'Gratification de stage', base: monthlyHours, rate: r2(hourly * 10000) / 10000, amount: r2(base), unit: 'h' }];
  if (absent) gross.push({ label: 'Absences non gratifiées', base: absent, rate: r2(hourly * 10000) / 10000, amount: -r2(absent * hourly), unit: 'h' });
  const bonus = (vars.bonus_cents || 0) / 100;
  if (bonus) gross.push({ label: 'Complément de gratification', amount: r2(bonus) });
  const brut = r2(gross.reduce((t, g) => t + g.amount, 0));
  const hourlyCap = v('plafond sécurité sociale . horaire') || 30;
  const franchiseRate = r2(hourlyCap * 0.15 * 100) / 100; // 4,50 € pour un plafond horaire de 30 €
  const franchise = r2(franchiseRate * presence);
  const excess = r2(Math.max(0, brut - franchise));
  const minimum = r2(franchiseRate * presence);
  if (brut + 0.005 < minimum) warnings.push(`Gratification inférieure au minimum légal (${String(franchiseRate).replace('.', ',')} € par heure de présence) : ${minimum} € attendus pour ${presence} h.`);
  const at = company.at_rate ?? 1.25;
  const csgBase = r2(excess * 0.9825);
  const lines = excess ? [
    { group: 'Santé', label: 'Sécurité sociale - Maladie, maternité, invalidité, décès', employee: 0, employer: r2(excess * 0.13) },
    { group: 'Accidents du travail - maladies professionnelles', label: 'Accidents du travail - maladies professionnelles', employee: 0, employer: r2(excess * at / 100) },
    { group: 'Retraite', label: 'Sécurité sociale plafonnée', employee: r2(excess * 0.069), employer: r2(excess * 0.0855) },
    { group: 'Retraite', label: 'Sécurité sociale déplafonnée', employee: r2(excess * 0.004), employer: r2(excess * 0.0211) },
    { group: 'Famille', label: 'Famille - Sécurité sociale', employee: 0, employer: r2(excess * 0.0345) },
    { group: "Autres contributions dues par l'employeur", label: "Autres contributions dues par l'employeur", employee: 0, employer: r2(excess * (0.003 + 0.001 + 0.00016)) },
    { group: 'CSG / CRDS', label: "CSG déductible de l'impôt sur le revenu", employee: r2(csgBase * 0.068), employer: 0 },
    { group: 'CSG / CRDS', label: "CSG/CRDS non déductible de l'impôt sur le revenu", employee: r2(csgBase * 0.029), employer: 0 },
  ] : [];
  const totalEmployee = r2(lines.reduce((t, l) => t + l.employee, 0)), totalEmployer = r2(lines.reduce((t, l) => t + l.employer, 0));
  const netBefore = r2(brut - totalEmployee);
  const csgNonDed = excess ? r2(csgBase * 0.029) : 0;
  const netTaxable = r2(netBefore + csgNonDed);
  // Gratification exonérée d'impôt sur le revenu dans la limite du SMIC annuel
  const pasBase = Math.max(0, r2(netTaxable - v('SMIC . horaire') * 151.67));
  const pasRate = employee.pas_rate != null && employee.pas_rate !== '' ? Number(employee.pas_rate) : 0;
  const pas = r2(pasBase * pasRate / 100);
  const expenses = r2((vars.expenses_cents || 0) / 100);
  return {
    engine: { name: 'modèle social (Urssaf / beta.gouv)', version }, period, gross, brut, lines,
    totals: {
      employee: totalEmployee, employer: totalEmployer, net_before_tax: netBefore, net_taxable: netTaxable, expenses,
      pas_rate: pasRate, pas_neutral: false, pas_base: pasBase, pas, net_paid: r2(netBefore - pas + expenses), net_social: netBefore,
      employer_cost: r2(brut + totalEmployer), exonerations: 0, lodeom: 0,
    },
    parameters: { smic_hourly: v('SMIC . horaire'), pmss: v('plafond sécurité sociale'), monthly_hours: monthlyHours, stage_hourly_franchise: franchiseRate },
    dsn: { stage: true, franchise, excess, csg_base: csgBase, at_rate: at, hours: presence, days: null, base_salary: r2(base), base_after_absence: r2(base - absent * hourly), absence_hours: absent, entry_exit_hours: Number(vars.entry_exit_hours || 0) },
    regime: `stage : gratification exonérée jusqu'à ${String(franchiseRate).replace('.', ',')} € par heure de présence (${presence} h), cotisations sur ${String(excess).replace('.', ',')} €`,
    warnings,
  };
}

/** Valeurs réglementaires clés du moteur à une date donnée (pour la veille). */
async function keyParameters(dateStr) {
  const { Engine, rules, version } = await load();
  const e = fresh();
  e.setSituation({ date: dateStr });
  const v = (n) => { try { return r2(e.evaluate(n).nodeValue); } catch { return null; } };
  return { version, date: dateStr, smic_hourly: v('SMIC . horaire'), pmss: v('plafond sécurité sociale'), hourly_cap: v('plafond sécurité sociale . horaire') };
}

module.exports = { computePayslip, keyParameters, load };
