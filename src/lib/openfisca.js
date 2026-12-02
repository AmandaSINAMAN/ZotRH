'use strict';
// Double calcul avec OpenFisca France (moteur libre de l'administration, indépendant du moteur de l'Urssaf),
// installé sur le serveur de l'entreprise : aucune donnée de paie ne part chez un tiers.
// Comparé : cotisations salariales légales (sécurité sociale, retraite complémentaire, chômage), net avant impôt
// quand le bulletin n'a ni mutuelle ni prévoyance, taux du versement mobilité de la commune.
// Non comparé : LODEOM et taxe sur les salaires des Outre-mer (non modélisées par OpenFisca), apprentis, stagiaires,
// temps partiel et mois incomplets (hypothèses trop différentes entre les deux moteurs).

const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const LEGAL = /Sécurité sociale plafonnée|Sécurité sociale déplafonnée|Agirc-Arrco|APEC|Assurance chômage/;

/** Le bulletin se prête-t-il à la comparaison ? */
function comparable(slip, employee) {
  if (slip.regime === 'stage' || employee.contract_type === 'APPRENTISSAGE' || employee.contract_type === 'STAGE') return 'apprenti ou stagiaire';
  if (Number(employee.weekly_hours || 35) < 35) return 'temps partiel';
  const d = slip.dsn || {};
  if (d.absence_hours || d.entry_exit_hours) return 'mois incomplet';
  return null;
}

/** Situation OpenFisca (API /calculate) pour un bulletin. */
function buildCase(slip, employee, { period, headcount, insee }) {
  const P = period;
  const ind = {
    salaire_de_base: { [P]: r2(slip.brut) },
    categorie_salarie: { [P]: employee.cadre ? 'prive_cadre' : 'prive_non_cadre' },
    effectif_entreprise: { [P]: Number(headcount || 1) },
    cotisations_salariales: { [P]: null }, salaire_net: { [P]: null },
  };
  if (insee) { ind.depcom_entreprise = { [P]: insee }; ind.taux_versement_transport = { [P]: null }; }
  return { individus: { s: ind }, familles: { f: { parents: ['s'] } }, foyers_fiscaux: { ff: { declarants: ['s'] } }, menages: { m: { personne_de_reference: ['s'] } } };
}

/** Écarts entre le bulletin ZotRH et OpenFisca. */
function compare(slip, result, { period, vmRate }) {
  const s = result?.individus?.s || {};
  const get = (k) => (s[k] && s[k][period] != null ? Number(s[k][period]) : null);
  const zotLegal = r2((slip.lines || []).filter((l) => LEGAL.test(l.label)).reduce((a, l) => a + (l.employee || 0), 0));
  const ofLegal = get('cotisations_salariales') == null ? null : r2(-get('cotisations_salariales'));
  const d = slip.dsn || {};
  // Mutuelle ou prévoyance (dont la prévoyance obligatoire des cadres, 1,50 %) : non transmises à OpenFisca, net non comparable
  const netComparable = !(d.prev_employer || d.prev_employee || d.mutuelle_employer || d.mutuelle_employee)
    && !(slip.lines || []).some((l) => /Prévoyance|Complémentaire santé/.test(l.label) && (l.employer || l.employee));
  const ofNet = get('salaire_net');
  const out = {
    legal: { zotrh: zotLegal, openfisca: ofLegal, diff: ofLegal == null ? null : r2(zotLegal - ofLegal) },
    net: netComparable && ofNet != null ? { zotrh: r2(slip.totals?.net_before_tax), openfisca: r2(ofNet), diff: r2((slip.totals?.net_before_tax || 0) - ofNet) } : null,
    vm: get('taux_versement_transport') != null && vmRate != null ? { site: vmRate ?? null, openfisca: r2(get('taux_versement_transport') * 100) } : null,
  };
  const gaps = [];
  if (out.legal.diff != null && Math.abs(out.legal.diff) > 0.5) gaps.push(`cotisations salariales : écart de ${out.legal.diff} €`);
  if (out.net && Math.abs(out.net.diff) > 0.5) gaps.push(`net avant impôt : écart de ${out.net.diff} €`);
  if (out.vm && out.vm.site != null && Math.abs(out.vm.site - out.vm.openfisca) > 0.001) gaps.push(`versement mobilité : ${out.vm.site} % saisi, ${out.vm.openfisca} % selon OpenFisca`);
  out.status = gaps.length ? 'gap' : 'ok'; out.gaps = gaps;
  return out;
}

module.exports = { comparable, buildCase, compare };
