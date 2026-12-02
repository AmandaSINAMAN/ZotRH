'use strict';
// Taxe sur les salaires (art. 231 du code général des impôts) : due par les employeurs qui ne facturent pas
// de TVA, ou seulement sur une partie de leur chiffre d'affaires (associations, organismes de formation exonérés
// de TVA, CFA, professions de santé…). À La Réunion, en Guadeloupe et en Martinique : taux unique de 2,95 %
// (pas de taux majorés). Déclarée et payée aux impôts (impots.gouv, formulaires 2501 et 2502), pas à l'Urssaf.
// Franchise : rien à payer si la taxe de l'année ne dépasse pas 1 200 € ; décote jusqu'à 2 040 €.

const RATE_DOM = 2.95;
const FRANCHISE = 1200, DECOTE_MAX = 2040;
const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;

/** Part des rémunérations soumise : 100 % sans TVA, 100 % - rapport d'assujettissement en cas de TVA partielle. */
function ratioOf(c) {
  if (c.tva_regime === 'non') return 1;
  if (c.tva_regime === 'partiel') return Math.max(0, Math.min(1, 1 - Number(c.tva_ratio || 0) / 100));
  return 0;
}

/** Taxe du mois pour un bulletin (provision ; la franchise et la décote se calculent sur l'année). */
function monthly(c, slip, employee) {
  const ratio = ratioOf(c);
  if (!ratio || !slip || slip.regime === 'stage') return null;
  // Apprentis : rémunération exonérée de taxe sur les salaires
  if (employee && employee.contract_type === 'APPRENTISSAGE') return { base: 0, amount: 0, rate: RATE_DOM, ratio, note: 'apprenti : exonéré' };
  const d = slip.dsn || {};
  const base = r2((slip.brut || 0) + (d.prev_employer || 0) + (d.mutuelle_employer || 0));
  return { base, amount: r2(base * ratio * RATE_DOM / 100), rate: RATE_DOM, ratio };
}

/** Taxe de l'année : cumul des provisions, puis franchise et décote. */
function annual(total) {
  const t = r2(total);
  if (t <= FRANCHISE) return { gross: t, due: 0, note: 'franchise : moins de 1 200 € sur l\'année, rien à payer' };
  if (t < DECOTE_MAX) return { gross: t, due: r2(t - 0.75 * (DECOTE_MAX - t)), note: 'décote appliquée (taxe entre 1 200 € et 2 040 €)' };
  return { gross: t, due: t, note: null };
}

/** Rythme de paiement selon le montant de l'année précédente. */
const rhythm = (lastYear) => (lastYear > 10000 ? 'mensuel' : lastYear >= 4000 ? 'trimestriel' : 'annuel');

module.exports = { RATE_DOM, ratioOf, monthly, annual, rhythm };
