'use strict';
// Fin de contrat : calcul du solde de tout compte (règles légales ; la convention collective ou le contrat peuvent
// prévoir mieux, l'administrateur garde la main sur chaque montant).
//   - indemnité compensatrice de congés payés : la plus favorable entre le maintien de salaire et le dixième
//   - indemnité de fin de CDD (précarité) : 10 % des salaires bruts du contrat, sauf exceptions
//   - indemnité légale de licenciement (et minimum de la rupture conventionnelle) : à partir de 8 mois d'ancienneté,
//     1/4 de mois par année jusqu'à 10 ans, 1/3 au-delà, sur le salaire de référence le plus favorable
//   - indemnité compensatrice de préavis : préavis non effectué à la demande de l'employeur

const MOTIFS = {
  fin_cdd: { label: 'Fin de CDD (terme prévu)', precarite: true, preavis: false, licenciement: false },
  rupture_cdd_salarie: { label: 'Rupture anticipée du CDD à l\'initiative du salarié', precarite: false, preavis: false, licenciement: false },
  refus_cdi: { label: 'Fin de CDD avec refus d\'un CDI équivalent', precarite: false, preavis: false, licenciement: false },
  cdi_suite: { label: 'Fin de CDD suivie d\'un CDI', precarite: false, preavis: false, licenciement: false },
  fin_apprentissage: { label: 'Fin de contrat d\'apprentissage', precarite: false, preavis: false, licenciement: false },
  essai_employeur: { label: "Fin de période d'essai (employeur)", precarite: false, preavis: false, licenciement: false },
  essai_salarie: { label: "Fin de période d'essai (salarié)", precarite: false, preavis: false, licenciement: false },
  demission: { label: 'Démission', precarite: false, preavis: true, licenciement: false },
  rupture_conventionnelle: { label: 'Rupture conventionnelle', precarite: false, preavis: false, licenciement: true },
  licenciement_personnel: { label: 'Licenciement pour motif personnel', precarite: false, preavis: true, licenciement: true },
  licenciement_economique: { label: 'Licenciement pour motif économique', precarite: false, preavis: true, licenciement: true },
  licenciement_inaptitude: { label: 'Licenciement pour inaptitude', precarite: false, preavis: false, licenciement: true },
  faute_grave: { label: 'Licenciement pour faute grave ou lourde', precarite: false, preavis: false, licenciement: false },
  retraite: { label: 'Départ volontaire à la retraite', precarite: false, preavis: true, licenciement: false },
  autre: { label: 'Autre', precarite: false, preavis: false, licenciement: false },
};

const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
// Ancienneté en mois (mois complets + fraction du mois entamé), du premier jour au lendemain du dernier jour
const monthsBetween = (a, b) => {
  const next = new Date(Date.parse(`${b}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = next.split('-').map(Number);
  let months = (y2 - y1) * 12 + (m2 - m1), days = d2 - d1;
  if (days < 0) { months -= 1; days += 30; }
  return months + days / 30;
};

/** Préavis légal de licenciement (mois) selon l'ancienneté, hors faute grave (la convention peut prévoir plus). */
function legalNotice(seniorityMonths) {
  if (seniorityMonths < 6) return 0; // selon la convention ou les usages
  return seniorityMonths < 24 ? 1 : 2;
}

/**
 * @param {object} p
 * @param {{start_date:string, base_salary_cents:number, contract_type:string, leave_balance_days:number}} p.employee
 * @param {string} p.exit_date dernier jour du contrat
 * @param {string} p.motif clé de MOTIFS
 * @param {number[]} p.monthlyGross salaires bruts mensuels connus, du plus ancien au plus récent (bulletins ZotRH)
 * @param {number} [p.contractGross] total brut du contrat (CDD), si connu
 * @param {number} [p.cpReferenceGross] brut de la période de référence des congés en cours, si connu
 * @param {number} [p.cpAcquired] jours de CP acquis sur la période de référence
 * @param {number} [p.noticeMonthsPaid] préavis non effectué payé (mois)
 * @param {number} [p.precariteRate] taux de l'indemnité de fin de CDD (10 %, 6 % si la convention le prévoit)
 */
function soldeDeToutCompte(p) {
  const m = MOTIFS[p.motif] || MOTIFS.autre;
  const e = p.employee;
  const monthly = (e.base_salary_cents || 0) / 100;
  const seniority = Math.max(0, monthsBetween(e.start_date, p.exit_date)); // en mois
  const years = seniority / 12;
  const known = (p.monthlyGross || []).filter((x) => x > 0);
  const last12 = known.slice(-12), last3 = known.slice(-3);
  const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : monthly);
  const warnings = [];
  if (known.length < 12) warnings.push(`Moyennes calculées sur ${known.length} bulletin(s) connu(s) dans ZotRH, complétées par le salaire de base : vérifiez les montants.`);
  const lines = [];

  // Congés payés non pris
  const cpDays = Math.max(0, Number(e.leave_balance_days || 0));
  if (cpDays > 0) {
    const maintien = r2(monthly / 26 * cpDays); // jours ouvrables : environ 26 par mois
    // Dixième : 10 % du brut de la période de référence, au prorata des jours restants sur les jours acquis
    const refMonths = Math.min(12, Math.max(1, seniority));
    const acquired = Math.max(cpDays, Number(p.cpAcquired || 0) || Math.min(30, 2.5 * refMonths));
    const refGross = Number(p.cpReferenceGross || 0) || r2(avg(last12) * refMonths);
    const dixieme = r2(refGross * 0.1 * cpDays / acquired);
    const amount = Math.max(maintien, dixieme);
    lines.push({ code: 'icp', label: `Indemnité compensatrice de congés payés (${cpDays} j ouvrables)`, amount: r2(amount), treatment: 'brut',
      detail: `maintien de salaire ${maintien.toFixed(2)} € / règle du dixième ${dixieme.toFixed(2)} € : la plus favorable est retenue` });
  }

  // Indemnité de fin de CDD
  if (e.contract_type === 'CDD' && m.precarite) {
    const sumKnown = known.reduce((s, x) => s + x, 0);
    const total = Number(p.contractGross || 0) || (known.length >= Math.floor(seniority) ? r2(sumKnown) : r2(avg(known.length ? known : [monthly]) * Math.max(1, seniority)));
    const rate = Number(p.precariteRate ?? 10);
    lines.push({ code: 'indemnite_precarite', label: `Indemnité de fin de contrat (${rate} % des salaires bruts)`, amount: r2(total * rate / 100), treatment: 'brut',
      detail: `${rate} % de ${total.toFixed(2)} € de salaires bruts sur le contrat${p.contractGross ? '' : ' (estimés)'}` });
  } else if (e.contract_type === 'CDD' && ['rupture_cdd_salarie', 'refus_cdi', 'cdi_suite', 'faute_grave'].includes(p.motif)) {
    warnings.push("Pas d'indemnité de fin de CDD pour ce motif.");
  }

  // Indemnité légale de licenciement (ou minimum de la rupture conventionnelle)
  if (m.licenciement && e.contract_type !== 'APPRENTISSAGE') {
    if (seniority < 8 && p.motif !== 'rupture_conventionnelle') warnings.push("Moins de 8 mois d'ancienneté : pas d'indemnité légale de licenciement (vérifiez la convention).");
    else {
      const ref = Math.max(avg(last12), avg(last3));
      const amount = years <= 10 ? ref * years / 4 : ref * (10 / 4 + (years - 10) / 3);
      const factor = p.motif === 'licenciement_inaptitude' ? 2 : 1; // inaptitude d'origine professionnelle : doublée
      lines.push({ code: 'indemnite_rupture', label: p.motif === 'rupture_conventionnelle' ? 'Indemnité spécifique de rupture conventionnelle (minimum légal)' : 'Indemnité légale de licenciement',
        amount: r2(amount * (p.inaptitudePro ? factor : 1)), treatment: 'frais',
        detail: `salaire de référence ${ref.toFixed(2)} € × ${years.toFixed(2)} an(s) d'ancienneté ; exonérée de cotisations et d'impôt dans les limites légales (à vérifier au-delà)` });
      warnings.push('Votre convention collective ou le contrat peut prévoir une indemnité plus favorable : comparez et ajustez le montant.');
    }
  }

  // Préavis non effectué, payé
  const notice = Number(p.noticeMonthsPaid || 0);
  if (notice > 0) lines.push({ code: 'preavis', label: `Indemnité compensatrice de préavis (${notice} mois)`, amount: r2(monthly * notice), treatment: 'brut', detail: 'préavis non effectué à la demande de l\'employeur' });

  return { motif: m.label, seniority_months: r2(seniority), legal_notice_months: ['licenciement_personnel', 'licenciement_economique'].includes(p.motif) ? legalNotice(seniority) : null,
    lines, total: r2(lines.reduce((s, l) => s + l.amount, 0)), warnings };
}

module.exports = { MOTIFS, soldeDeToutCompte, legalNotice };
