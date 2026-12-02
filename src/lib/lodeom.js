'use strict';
// Contrôle de l'exonération LODEOM (Outre-mer, zone Guadeloupe, Guyane, Martinique, La Réunion) :
//  1. droit au dispositif et au barème choisi (effectif, secteur, chiffre d'affaires, obligations à jour) ;
//  2. recalcul indépendant de chaque bulletin avec la formule officielle (seuils et paramètre T du moteur Urssaf) ;
//  3. régularisation progressive : sur l'année, la réduction due se calcule sur le cumul des salaires et du SMIC,
//     l'écart avec les réductions déjà appliquées est à régulariser ;
//  4. comparaison facultative avec le simulateur public de l'Urssaf (API mon-entreprise).
// Sources : fiche Urssaf « Exonération Lodeom », BOSS (exonérations zonées), moteur « modèle social ».

const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const r4 = (x) => Math.round((Number(x) || 0) * 10000) / 10000;

const SECTEURS = {
  non: "Aucun secteur éligible (ex. formation, commerce, services)",
  eligible: 'Secteur éligible au barème de compétitivité (BTP, transport aérien ou maritime, industrie, restauration, presse, agriculture…)',
  renforce: 'Secteur du barème renforcé (industrie, tourisme, hôtellerie, restauration, agriculture, pêche, environnement, énergies renouvelables, R&D, NTIC, centres d\'appel, presse, audiovisuel, nautisme)',
  innovation: 'Barème innovation et croissance (NTIC, R&D, activités innovantes, sous conditions)',
};

/** Coefficient de l'exonération (formule officielle, arrondi à 4 décimales). */
function coefficient({ brut, smic, T, inflexion, intermediaire, sortie, bareme }) {
  if (!brut || !smic) return 0;
  if (brut <= inflexion * smic) return r4(T);
  if (brut >= sortie * smic) return 0;
  if (bareme === 'innovation et croissance' && intermediaire) {
    if (brut < intermediaire * smic) return r4(inflexion * T * smic / brut);
    return r4(inflexion * T / (sortie - intermediaire) * (sortie * smic / brut - 1));
  }
  return r4(inflexion * T / (sortie - inflexion) * (sortie * smic / brut - 1));
}

/** Droit à la LODEOM et au barème choisi, d'après les réponses de l'entreprise. */
function eligibility(c) {
  let info = {}; try { info = JSON.parse(c.lodeom_info || '{}'); } catch { info = {}; }
  const n = Number(c.headcount || 0), issues = [], ok = [];
  const bareme = c.lodeom_bareme || 'aucun (réduction générale)';
  let eligible = null, recommended = null;
  if (!info.secteur) issues.push({ level: 'medium', text: "Répondez au questionnaire LODEOM (secteur, chiffre d'affaires, obligations) pour confirmer le droit à l'exonération." });
  else {
    eligible = n < 11 || info.secteur !== 'non';
    if (!eligible) issues.push({ level: 'high', text: `Avec ${n} salariés et sans secteur éligible, l'entreprise n'a pas droit à la LODEOM : c'est la réduction générale qui s'applique. ZotRH l'applique automatiquement.` });
    else ok.push(n < 11 ? `Moins de 11 salariés (${n}) : barème de compétitivité possible quel que soit le secteur.` : 'Secteur éligible à la LODEOM.');
    if (eligible) {
      const big = n >= 250 || info.ca_50m === false;
      if (info.secteur === 'renforce' && !big) recommended = 'compétitivité renforcée';
      else if (info.secteur === 'innovation' && !big) recommended = 'innovation et croissance';
      else recommended = 'compétitivité';
      if (bareme === 'compétitivité renforcée' && (info.secteur !== 'renforce' || big)) issues.push({ level: 'high', text: 'Barème de compétitivité renforcée choisi sans en remplir les conditions (secteur listé, moins de 250 salariés, chiffre d\'affaires inférieur à 50 M€).' });
      if (bareme === 'innovation et croissance' && (info.secteur !== 'innovation' || big)) issues.push({ level: 'high', text: "Barème innovation et croissance choisi sans en remplir les conditions." });
      if (recommended !== bareme && !issues.some((i) => i.level === 'high')) issues.push({ level: 'medium', text: `D'après vos réponses, le barème « ${recommended} » semble applicable (barème actuel : « ${bareme} »). Faites-le confirmer par l'Urssaf avant de changer.` });
      if (!c.lodeom_bareme) issues.push({ level: 'high', text: `Aucun barème LODEOM choisi dans les paramètres de paie : c'est la réduction générale qui est appliquée. Choisissez le barème « ${recommended} » si l'entreprise a droit à la LODEOM.` });
    }
    if (info.a_jour === false) issues.push({ level: 'high', text: "L'exonération suppose d'être à jour de ses déclarations et paiements Urssaf (ou d'avoir un plan d'apurement respecté) : risque de remise en cause." });
  }
  return { eligible, recommended, bareme, headcount: n, info, issues, ok, secteurs: SECTEURS };
}

/** Recalcul d'un bulletin : la réduction appliquée correspond-elle à la formule ? */
function checkSlip(slip) {
  const d = slip.dsn?.lodeom_detail;
  const applied = r2(slip.totals?.lodeom || 0);
  if (!d) return { status: 'unknown', applied, note: 'Bulletin calculé avant le contrôle détaillé : relancez le calcul.' };
  if (slip.dsn?.apprentice) return { status: 'info', applied, note: 'Apprenti : régime propre (exonération des cotisations salariales et réduction sur la part patronale).' };
  const brut = d.brut_reduction || slip.brut;
  const coef = coefficient({ brut, smic: d.smic_ref, T: d.T, inflexion: d.seuil_inflexion, intermediaire: d.seuil_intermediaire, sortie: d.seuil_sortie, bareme: d.bareme || 'compétitivité' });
  const expected = slip.dsn?.reduction_is_lodeom || applied ? r2(brut * coef) : 0;
  const ratio = d.smic_ref ? r2(brut / d.smic_ref) : null;
  const diff = r2(applied - expected);
  return { status: Math.abs(diff) <= 0.05 ? 'ok' : 'gap', applied, expected, diff, coefficient: coef, ratio, smic: d.smic_ref, brut, bareme: d.bareme || 'compétitivité',
    zone: ratio == null ? null : ratio <= d.seuil_inflexion ? 'maximale' : ratio >= d.seuil_sortie ? 'nulle' : 'dégressive' };
}

/**
 * Régularisation progressive sur l'année : réduction due sur le cumul des salaires et du SMIC,
 * moins les réductions déjà appliquées.
 * @param slips  bulletins de l'année jusqu'au mois contrôlé inclus (ordre chronologique)
 */
function yearToDate(slips) {
  let brut = 0, smic = 0, applied = 0, last = null;
  for (const s of slips) {
    const d = s.dsn?.lodeom_detail; if (!d) continue;
    brut += d.brut_reduction || s.brut || 0; smic += d.smic_ref || 0; applied += s.totals?.lodeom || 0; last = d;
  }
  if (!last || !smic) return null;
  const coef = coefficient({ brut, smic, T: last.T, inflexion: last.seuil_inflexion, intermediaire: last.seuil_intermediaire, sortie: last.seuil_sortie, bareme: last.bareme || 'compétitivité' });
  const due = r2(brut * coef);
  return { months: slips.length, brut: r2(brut), smic: r2(smic), coefficient: coef, due, applied: r2(applied), regul: r2(due - applied) };
}

/** Situation minimale pour le simulateur public de l'Urssaf (deuxième avis). */
function apiSituation(slip, period, company) {
  const d = slip.dsn?.lodeom_detail || {};
  const [y, m] = period.split('-');
  const s = {
    date: `01/${m}/${y}`,
    'salarié . contrat . salaire brut': `${r2(d.brut_reduction || slip.brut)} €/mois`,
    'établissement . commune . département': "'La Réunion'",
    'entreprise . salariés . effectif': String(company.headcount || 1),
  };
  if (company.lodeom_bareme) s['salarié . cotisations . exonérations . lodeom . zone un . barèmes'] = `'${company.lodeom_bareme}'`;
  return s;
}

module.exports = { coefficient, eligibility, checkSlip, yearToDate, apiSituation, SECTEURS };
