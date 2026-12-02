'use strict';
// Référentiel national qualité (Qualiopi) : 7 critères, 32 indicateurs. Libellés résumés : se référer au
// guide de lecture officiel (travail-emploi.gouv.fr) pour le texte exact et les niveaux attendus.
// scope : indicateurs propres à certaines activités ('certif' = actions certifiantes, 'cfa' = apprentissage,
// 'soustraitance', 'afest' = formation en situation de travail). auto : indicateur alimenté par ZotRH.

const CRITERES = {
  1: 'Information du public sur les prestations, les délais d\'accès et les résultats',
  2: 'Identification des objectifs des prestations et adaptation aux publics',
  3: 'Adaptation aux publics : accueil, accompagnement, suivi et évaluation',
  4: 'Adéquation des moyens pédagogiques, techniques et d\'encadrement',
  5: 'Qualification et développement des compétences des personnels',
  6: 'Inscription et investissement dans l\'environnement professionnel',
  7: 'Recueil et prise en compte des appréciations et des réclamations',
};

const INDICATEURS = [
  [1, 1, 'Informer sur les prestations : prérequis, objectifs, durée, modalités, délais d\'accès, tarifs, contacts, accessibilité'],
  [2, 1, 'Diffuser des indicateurs de résultats adaptés à la prestation'],
  [3, 1, 'Informer sur les taux d\'obtention des certifications, les équivalences, passerelles, suites et débouchés', 'certif'],
  [4, 2, 'Analyser le besoin du bénéficiaire en lien avec l\'entreprise ou le financeur'],
  [5, 2, 'Définir des objectifs opérationnels et évaluables'],
  [6, 2, 'Établir des contenus et des modalités de mise en œuvre adaptés aux objectifs et aux publics'],
  [7, 2, 'S\'assurer de l\'adéquation du contenu aux exigences de la certification visée', 'certif'],
  [8, 2, 'Positionner le public à l\'entrée de la prestation'],
  [9, 3, 'Informer les publics des conditions de déroulement (règlement intérieur, interlocuteurs, horaires…)'],
  [10, 3, 'Adapter la prestation, l\'accompagnement et le suivi aux publics'],
  [11, 3, 'Évaluer l\'atteinte des objectifs par les bénéficiaires'],
  [12, 3, 'Favoriser l\'engagement des bénéficiaires et prévenir les ruptures de parcours'],
  [13, 3, 'Alternance : coordonner les apprentissages avec l\'entreprise (formation en entreprise et au centre)', 'cfa'],
  [14, 3, 'Apprentissage : accompagner l\'exercice de la citoyenneté et du respect des valeurs de la République', 'cfa'],
  [15, 3, 'Apprentissage : informer les apprentis de leurs droits et devoirs, et des règles de santé et sécurité', 'cfa'],
  [16, 3, 'Certification : informer sur les conditions de présentation et s\'assurer qu\'elles sont respectées', 'certif'],
  [17, 4, 'Disposer de moyens humains et techniques adaptés et d\'un environnement approprié', null, true],
  [18, 4, 'Mobiliser et coordonner les différents intervenants internes et externes'],
  [19, 4, 'Mettre à disposition des bénéficiaires des ressources pédagogiques'],
  [20, 4, 'Apprentissage : personnels dédiés à l\'appui à la mobilité, au handicap, aux relations entreprises et à la prévention des ruptures', 'cfa', true],
  [21, 5, 'Déterminer, mobiliser et évaluer les compétences des intervenants internes et externes', null, true],
  [22, 5, 'Entretenir et développer les compétences des salariés', null, true],
  [23, 6, 'Réaliser une veille légale et réglementaire et en exploiter les enseignements', null, true],
  [24, 6, 'Réaliser une veille sur les évolutions des compétences, des métiers et des emplois'],
  [25, 6, 'Réaliser une veille sur les innovations pédagogiques et technologiques'],
  [26, 6, 'Mobiliser l\'expertise et les réseaux pour accueillir et accompagner les personnes en situation de handicap', null, true],
  [27, 6, 'Sous-traitance ou portage salarial : s\'assurer du respect de la conformité au référentiel', 'soustraitance'],
  [28, 6, 'Formation en situation de travail : mobiliser les partenaires socio-économiques', 'afest'],
  [29, 6, 'Apprentissage : développer des actions favorisant l\'insertion professionnelle ou la poursuite d\'études', 'cfa'],
  [30, 7, 'Recueillir les appréciations des parties prenantes (bénéficiaires, financeurs, équipes, entreprises)'],
  [31, 7, 'Traiter les difficultés, les réclamations et les aléas'],
  [32, 7, 'Mettre en œuvre des mesures d\'amélioration à partir de l\'analyse des appréciations et des réclamations'],
].map(([n, critere, label, scope = null, auto = false]) => ({ n, critere, label, scope, auto }));

const SCOPES = { certif: 'Actions certifiantes (RNCP, RS)', cfa: 'Centre de formation d\'apprentis', soustraitance: 'Sous-traitance ou portage salarial', afest: 'Formation en situation de travail (AFEST)' };
const STATUTS = { conforme: 'Conforme (preuves prêtes)', en_cours: 'En cours', a_faire: 'À faire', non_concerne: 'Non concerné' };
const REFERENTS = { handicap: 'Référent handicap', mobilite: 'Référent mobilité', entreprises: 'Référent relations entreprises', ruptures: 'Référent prévention des ruptures' };

/**
 * Évaluation automatique des indicateurs alimentés par ZotRH.
 * d : { synthese (Suivi RH), referents: {clé: nom|null}, veille: { convention_checked_at, engine_ok, auto_update_ok } }
 * @returns {{[n:number]: {status:string, evidence:string[]}}}
 */
function autoEval(d, today) {
  const s = d.synthese, out = {};
  const days = (iso) => (iso ? (Date.parse(today) - Date.parse(iso.slice(0, 10))) / 86400000 : Infinity);
  // 17 : moyens humains
  out[17] = { status: s.pedagogie > 0 ? 'conforme' : 'a_faire', evidence: [`Effectif : ${s.headcount} salarié(s), ${String(s.etp).replace('.', ',')} ETP`, `Pôle pédagogie : ${s.pedagogie} personne(s) ; hors pédagogie : ${s.hors_pedagogie}`, ...(s.pedagogie ? [] : ['Renseignez le pôle « pédagogie » des formateurs dans leur fiche'])] };
  // 20 : référents (apprentissage)
  const ref = Object.entries(REFERENTS).map(([k, l]) => [l, d.referents[k]]);
  const missingRef = ref.filter(([, v]) => !v).map(([l]) => l);
  out[20] = { status: missingRef.length ? (missingRef.length === ref.length ? 'a_faire' : 'en_cours') : 'conforme', evidence: [...ref.filter(([, v]) => v).map(([l, v]) => `${l} : ${v}`), ...(missingRef.length ? [`À désigner : ${missingRef.join(', ')}`] : [])] };
  // 21 : compétences des intervenants
  const t = s.trainers;
  out[21] = { status: !t.count ? 'a_faire' : t.with_cv === t.count && t.with_diploma === t.count ? 'conforme' : 'en_cours', evidence: [`Formateurs : ${t.count}`, `CV au dossier : ${t.with_cv}/${t.count}`, `Diplômes ou certifications au dossier : ${t.with_diploma}/${t.count}`, 'Registre des compétences : Suivi RH › Qualiopi (export)'] };
  // 22 : développement des compétences
  const trained = s.people.filter((p) => p.trainings.some((x) => x.date && days(x.date) <= 365)).length;
  out[22] = { status: s.interviews_overdue ? 'en_cours' : s.headcount ? 'conforme' : 'a_faire', evidence: [`Entretiens professionnels en retard : ${s.interviews_overdue}`, `Salariés formés dans les 12 derniers mois : ${trained}/${s.headcount}`, 'Échéancier : RH › Entretiens'] };
  // 23 : veille légale
  const v = d.veille;
  const convOk = days(v.convention_checked_at) <= 8;
  out[23] = { status: convOk && v.engine_ok ? 'conforme' : 'en_cours', evidence: [convOk ? `Convention collective vérifiée le ${v.convention_checked_at.slice(0, 10).split('-').reverse().join('/')} (veille hebdomadaire ZotRH)` : 'Veille de la convention collective : vérification à relancer (Paie › Veille)',
    v.engine_ok ? 'Règles de paie : moteur officiel de l\'Urssaf à jour (mise à jour automatique)' : 'Règles de paie : vérifier la mise à jour du moteur (Paie › Veille)', 'Actualités officielles : Communauté › Actualités'] };
  // 26 : handicap
  const handiTrained = s.coverage?.handicap?.count || 0;
  out[26] = { status: d.referents.handicap && handiTrained ? 'conforme' : d.referents.handicap || handiTrained ? 'en_cours' : 'a_faire', evidence: [d.referents.handicap ? `Référent handicap : ${d.referents.handicap}` : 'Référent handicap : à désigner', `Salariés formés à l'accueil des personnes en situation de handicap : ${handiTrained}`] };
  return out;
}

module.exports = { CRITERES, INDICATEURS, SCOPES, STATUTS, REFERENTS, autoEval };
