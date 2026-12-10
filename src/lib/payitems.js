'use strict';
// Catalogue des éléments de paie : tout ce qu'on peut trouver sur un bulletin. Chaque entreprise active ceux qui la
// concernent (selon sa convention, ses accords, ses usages) et peut créer ses propres éléments.
// Traitement :
//   brut          gain soumis aux cotisations et à l'impôt (ajouté au brut)
//   aen           avantage en nature : soumis comme un salaire, puis déduit du net (déjà fourni)
//   retenue_brut  retenue sur le brut (diminue le salaire soumis)
//   frais         remboursement ou indemnité non soumis, ajouté au net
//   km            kilomètres × tarif au km de l'entreprise, ajouté au net
//   tr            titres-restaurant : nombre × valeur × part salariale, retenu sur le net
//   retenue_net   retenue sur le net à payer (acompte, saisie…)
//   info          information pour le gestionnaire (pas de calcul)
// Unités : '€' (montant), 'h' (heures × taux horaire × pourcentage), 'nb' (nombre × montant unitaire),
//          'km', 'j' (jours, information), 'abo' (prix d'un abonnement de transport × pourcentage pris en charge,
//          au prorata des heures en dessous d'un mi-temps), null (commentaire).

const TREATMENTS = {
  brut: 'Gain soumis aux cotisations', aen: 'Avantage en nature', retenue_brut: 'Retenue sur le brut', frais: 'Non soumis (ajouté au net)',
  km: 'Frais kilométriques', tr: 'Titres-restaurant (part salariale retenue)', retenue_net: 'Retenue sur le net', info: 'Information (pas de calcul)',
};
const CATEGORIES = { gains: 'Primes et gains', aen: 'Avantages en nature', frais: 'Remboursements et indemnités non soumis', retenues: 'Retenues', info: 'Informations' };

const CATALOG = [
  // Primes et gains soumis
  { code: 'prime_objectifs', label: "Prime d'objectifs", cat: 'gains', treatment: 'brut', unit: '€', on: true },
  { code: 'prime', label: 'Prime exceptionnelle', cat: 'gains', treatment: 'brut', unit: '€', on: true },
  { code: 'prime_anciennete', label: "Prime d'ancienneté", cat: 'gains', treatment: 'brut', unit: '€' },
  { code: 'treizieme', label: 'Treizième mois', cat: 'gains', treatment: 'brut', unit: '€' },
  { code: 'prime_fin_annee', label: "Prime de fin d'année", cat: 'gains', treatment: 'brut', unit: '€' },
  { code: 'prime_vacances', label: 'Prime de vacances', cat: 'gains', treatment: 'brut', unit: '€' },
  { code: 'commission', label: 'Commissions sur ventes', cat: 'gains', treatment: 'brut', unit: '€' },
  { code: 'prime_assiduite', label: "Prime d'assiduité", cat: 'gains', treatment: 'brut', unit: '€' },
  { code: 'prime_tutorat', label: "Prime de tutorat (maître d'apprentissage)", cat: 'gains', treatment: 'brut', unit: '€' },
  { code: 'jury', label: "Indemnité de jury / d'examen", cat: 'gains', treatment: 'brut', unit: '€' },
  { code: 'astreinte', label: "Indemnité d'astreinte", cat: 'gains', treatment: 'brut', unit: '€' },
  { code: 'maj_nuit', label: 'Majoration des heures de nuit', cat: 'gains', treatment: 'brut', unit: 'h', rate_pct: 25 },
  { code: 'maj_dimanche', label: 'Majoration du travail le dimanche', cat: 'gains', treatment: 'brut', unit: 'h', rate_pct: 50 },
  { code: 'rappel', label: 'Rappel de salaire', cat: 'gains', treatment: 'brut', unit: '€' },
  { code: 'indemnite_precarite', label: 'Indemnité de fin de contrat (précarité)', cat: 'gains', treatment: 'brut', unit: '€' },
  { code: 'icp', label: 'Indemnité compensatrice de congés payés', cat: 'gains', treatment: 'brut', unit: '€' },
  { code: 'preavis', label: 'Indemnité compensatrice de préavis', cat: 'gains', treatment: 'brut', unit: '€' },
  { code: 'autre', label: 'Autre gain soumis', cat: 'gains', treatment: 'brut', unit: '€', on: true },
  // Avantages en nature
  { code: 'avantage', label: 'Avantage en nature (autre)', cat: 'aen', treatment: 'aen', unit: '€', on: true },
  { code: 'aen_vehicule', label: 'Avantage en nature : véhicule', cat: 'aen', treatment: 'aen', unit: '€', on: true },
  { code: 'aen_logement', label: 'Avantage en nature : logement', cat: 'aen', treatment: 'aen', unit: '€' },
  { code: 'aen_repas', label: 'Avantage en nature : repas', cat: 'aen', treatment: 'aen', unit: '€' },
  { code: 'aen_ntic', label: 'Avantage en nature : téléphone, ordinateur', cat: 'aen', treatment: 'aen', unit: '€' },
  // Non soumis
  { code: 'frais', label: 'Frais professionnels (sur justificatifs)', cat: 'frais', treatment: 'frais', unit: '€', on: true },
  { code: 'km', label: 'Frais kilométriques', cat: 'frais', treatment: 'km', unit: 'km', on: true },
  { code: 'panier', label: 'Prime de panier', cat: 'frais', treatment: 'frais', unit: 'nb', unit_value: null },
  { code: 'teletravail', label: 'Allocation de télétravail', cat: 'frais', treatment: 'frais', unit: '€' },
  { code: 'transport', label: 'Abonnement de transport en commun', cat: 'frais', treatment: 'frais', unit: 'abo', rate_pct: 50, on: true,
    note: "obligatoire, 50 % minimum : calculé automatiquement (au prorata sous le mi-temps). Justificatif à conserver" },
  { code: 'prime_transport', label: 'Prime de transport (carburant, recharge électrique)', cat: 'frais', treatment: 'frais', unit: '€',
    note: "facultative, mêmes règles pour tous (décision écrite). Plafond annuel d'exonération à vérifier sur urssaf.fr" },
  { code: 'fmd', label: 'Forfait mobilités durables (vélo, covoiturage…)', cat: 'frais', treatment: 'frais', unit: '€',
    note: "facultatif, mêmes règles pour tous (décision écrite). Plafond annuel commun avec la prime de transport, à vérifier sur urssaf.fr" },
  { code: 'grand_deplacement', label: 'Indemnité de grand déplacement', cat: 'frais', treatment: 'frais', unit: '€' },
  { code: 'indemnite_rupture', label: 'Indemnité de licenciement ou de rupture conventionnelle', cat: 'frais', treatment: 'frais', unit: '€', note: 'exonérée dans les limites légales : au-delà, part soumise à vérifier' },
  { code: 'ppv', label: 'Prime de partage de la valeur', cat: 'frais', treatment: 'frais', unit: '€', note: 'exonérée sous conditions : à vérifier avec votre gestionnaire' },
  // Retenues
  { code: 'repas', label: 'Titres-restaurant', cat: 'retenues', treatment: 'tr', unit: 'nb', on: true },
  { code: 'acompte', label: 'Acompte déjà versé', cat: 'retenues', treatment: 'retenue_net', unit: '€', on: true },
  { code: 'avance', label: 'Avance sur salaire', cat: 'retenues', treatment: 'retenue_net', unit: '€' },
  { code: 'saisie', label: 'Saisie sur salaire', cat: 'retenues', treatment: 'retenue_net', unit: '€' },
  { code: 'pret', label: 'Remboursement de prêt', cat: 'retenues', treatment: 'retenue_net', unit: '€' },
  { code: 'participation_aen', label: 'Participation du salarié à un avantage (véhicule, logement…)', cat: 'retenues', treatment: 'retenue_net', unit: '€', on: true },
  { code: 'retenue_absence', label: 'Retenue pour absence (montant)', cat: 'retenues', treatment: 'retenue_brut', unit: '€' },
  { code: 'greve', label: 'Retenue pour grève', cat: 'retenues', treatment: 'retenue_brut', unit: '€' },
  // Informations
  { code: 'heures', label: 'Heures particulières (formation, jury…)', cat: 'info', treatment: 'info', unit: 'h', on: true },
  { code: 'absence', label: 'Absence à signaler', cat: 'info', treatment: 'info', unit: 'j', on: true },
  { code: 'commentaire', label: 'Commentaire pour le gestionnaire', cat: 'info', treatment: 'info', unit: null, on: true },
];

/** Éléments de l'entreprise : catalogue avec les choix d'activation et de réglage, plus les éléments créés par elle. */
function companyItems(c) {
  let cfg = {}; try { cfg = JSON.parse(c.pay_items || '{}'); } catch { cfg = {}; }
  const enabled = cfg.enabled ? new Set(cfg.enabled) : null;
  const params = cfg.params || {};
  const all = [...CATALOG, ...(cfg.custom || []).map((x) => ({ ...x, custom: true }))].map((it) => ({
    ...it, ...(params[it.code] || {}), enabled: enabled ? enabled.has(it.code) : Boolean(it.on || it.custom),
  }));
  return { all, byCode: Object.fromEntries(all.map((x) => [x.code, x])) };
}

/** Active un élément du catalogue pour l'entreprise (utilisé dès qu'on le saisit) ; renvoie la nouvelle configuration. */
function enableItem(c, code) {
  let cfg = {}; try { cfg = JSON.parse(c.pay_items || '{}'); } catch { cfg = {}; }
  const cur = companyItems(c).all.filter((x) => x.enabled).map((x) => x.code);
  cfg.enabled = [...new Set([...cur, code])];
  return JSON.stringify(cfg);
}

/** Part du temps de travail pour l'abonnement transport : entière à partir d'un mi-temps, au prorata en dessous. */
const transportProrata = (weekly) => Math.min(1, Number(weekly || 35) / 17.5);

/** Montant d'un élément saisi, selon son unité (null = pas de calcul). */
function amountOf(item, value, hourly, weekly) {
  if (value == null) return null;
  if (item.unit === 'abo') return Math.round(value * (item.rate_pct ?? 50) * transportProrata(weekly)) / 100;
  if (item.unit === '€') return value;
  if (item.unit === 'h' && item.treatment !== 'info' && item.rate_pct != null) return Math.round(value * hourly * item.rate_pct) / 100;
  if (item.unit === 'nb' && item.treatment !== 'tr' && item.unit_value != null) return Math.round(value * item.unit_value * 100) / 100;
  return null;
}

module.exports = { enableItem, CATALOG, TREATMENTS, CATEGORIES, companyItems, amountOf, transportProrata };
