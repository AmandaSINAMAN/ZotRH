'use strict';
// Stagiaire : pas de visite médicale d'embauche, pas de mutuelle obligatoire, pas de bulletin de paie.
// Reconnu par le type de contrat « Stage », ou par le poste (« Stagiaire communication »…) quand la fiche n'est pas encore corrigée.
const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const INTERN = /\bstagiaires?\b/;
// « Responsable des stagiaires », « tutrice de stagiaires » : ce n'est pas un stagiaire
const NOT_INTERN = /\b(des|de|aux|tuteur|tutrice|responsable|referente?|chargee?|gestion|encadrement)\s+(des\s+|de\s+)?stagiaires?\b/;
function isIntern(e) {
  if (!e) return false;
  if (e.contract_type === 'STAGE') return true;
  if (e.contract_type === 'APPRENTISSAGE') return false;
  const t = plain(`${e.job_title || ''} ${e.department || ''}`);
  return INTERN.test(t) && !NOT_INTERN.test(t);
}
module.exports = { isIntern, INTERN, plain };
