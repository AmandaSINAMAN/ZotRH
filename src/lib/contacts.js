'use strict';
// Contacts utiles de l'administrateur : services officiels gratuits pour les employeurs (rôle et site officiel),
// et contacts propres à l'entreprise (cabinet, avocat, médecine du travail…), saisis par elle.
// Pas de numéro de téléphone pour les services officiels : ils changent, le site officiel fait foi.

const CATEGORIES = {
  droit: 'Droit du travail', social: 'Cotisations et déclarations', sante: 'Santé et arrêts de travail',
  emploi: 'Recrutement et formation', donnees: 'Données personnelles', entreprise: 'Accompagnement des entreprises',
};

const OFFICIAL = [
  { id: 'deets', cat: 'droit', name: 'DEETS La Réunion : renseignements en droit du travail', free: true,
    role: "L'administration du travail à La Réunion. Son service de renseignements répond gratuitement aux employeurs et aux salariés : contrats, durée du travail, salaires, ruptures. L'inspection du travail en fait partie.", link: 'https://reunion.deets.gouv.fr' },
  { id: 'cdtn', cat: 'droit', name: 'Code du travail numérique', free: true,
    role: 'Service officiel du ministère du Travail : réponses personnalisées selon votre convention collective, modèles de documents, simulateurs (indemnités, préavis…).', link: 'https://code.travail.gouv.fr' },
  { id: 'legifrance', cat: 'droit', name: 'Légifrance', free: true,
    role: 'Textes officiels : Code du travail et conventions collectives (convention 1516 : organismes de formation).', link: 'https://www.legifrance.gouv.fr' },
  { id: 'urssaf', cat: 'social', name: 'Urssaf', free: true,
    role: "Cotisations, aides à l'embauche, exonérations, titre emploi service entreprise (TESE). Messagerie dans votre espace employeur.", link: 'https://www.urssaf.fr' },
  { id: 'netent', cat: 'social', name: 'net-entreprises.fr', free: true,
    role: "Dépôt de la DSN, signalements (arrêt de travail, fin de contrat), déclaration d'accident du travail. Assistance en ligne.", link: 'https://www.net-entreprises.fr' },
  { id: 'sp_ent', cat: 'social', name: 'Service public : espace entreprendre', free: true,
    role: "Fiches officielles sur les obligations de l'employeur, à jour des dernières règles.", link: 'https://entreprendre.service-public.fr' },
  { id: 'cgss', cat: 'sante', name: 'CGSS Réunion (assurance maladie)', free: true,
    role: "Arrêts de travail, indemnités journalières, subrogation, accidents du travail et maladies professionnelles, attestations de salaire.", link: 'https://www.cgss.re' },
  { id: 'ft', cat: 'emploi', name: 'France Travail : espace entreprise', free: true,
    role: 'Dépôt d\'offres, recherche de candidats, aides au recrutement, attestation employeur.', link: 'https://www.francetravail.fr' },
  { id: 'alternance', cat: 'emploi', name: "Portail de l'alternance", free: true,
    role: "Contrats d'apprentissage et de professionnalisation, aides à l'embauche d'alternants.", link: 'https://www.alternance.emploi.gouv.fr' },
  { id: 'cnil', cat: 'donnees', name: 'CNIL', free: true,
    role: "RGPD : données des salariés, durée de conservation, vidéosurveillance, géolocalisation. Guides et permanence téléphonique.", link: 'https://www.cnil.fr' },
  { id: 'cci', cat: 'entreprise', name: 'CCI Réunion', free: false,
    role: 'Accompagnement des entreprises (création, développement, ressources humaines). Certains rendez-vous sont gratuits, d\'autres payants : renseignez-vous.', link: 'https://www.reunion.cci.fr' },
];

/** Catégories des contacts propres à l'entreprise. */
const OWN = {
  cabinet: 'Cabinet comptable ou gestionnaire de paie', avocat: 'Avocat ou juriste', medecine: 'Médecine du travail (service de prévention et de santé au travail)',
  mutuelle: 'Mutuelle', prevoyance: 'Prévoyance', opco: 'OPCO (financement de la formation)', patronal: 'Organisation patronale ou syndicat professionnel',
  banque: 'Banque', assurance: 'Assurance', autre: 'Autre',
};

module.exports = { CATEGORIES, OFFICIAL, OWN };
