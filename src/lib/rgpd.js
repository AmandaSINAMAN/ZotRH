'use strict';
// RGPD de l'employeur qui utilise ZotRH : registre des traitements (article 30) pré-rempli d'après
// ce que fait réellement le logiciel, et note d'information des salariés (articles 13 et 14).
// Durées : référentiel CNIL « gestion du personnel » (2019) et délais légaux cités pour chaque ligne.
// Ces textes sont une base de travail : l'employeur les relit et les complète (contact, sous-traitants).

/**
 * Traitements réalisés avec ZotRH. `when` : condition d'affichage (option utilisée par la structure).
 * Colonnes du registre : finalité, base légale, personnes, données, destinataires, transferts, durée, sécurité.
 */
const TRAITEMENTS = [
  { nom: 'Gestion administrative du personnel', finalite: 'Dossier du salarié, registre unique du personnel, contrats et avenants, DPAE, visites médicales, organigramme et annuaire interne',
    base: "Obligation légale (Code du travail) et exécution du contrat de travail", personnes: 'Salariés, apprentis, stagiaires, anciens salariés',
    donnees: "Identité, coordonnées, NIR, situation familiale si utile, poste, classification, contrat, dates d'entrée et de sortie, diplômes et formations, visites médicales (dates et aptitude, jamais le diagnostic)",
    destinataires: 'Service RH et direction ; médecine du travail, Urssaf et organismes sociaux pour ce qui les concerne ; le gérant en vue de synthèse sans données individuelles détaillées',
    duree: "Durée du contrat, puis 5 ans après le départ (prescription) ; registre unique du personnel : 5 ans après le départ du salarié (R1221-26)" },
  { nom: 'Paie et déclarations sociales', finalite: 'Calcul et édition des bulletins de paie, DSN, prélèvement à la source, virement des salaires, livre de paie et écritures comptables',
    base: 'Obligation légale (Code du travail, Code de la sécurité sociale, Code général des impôts) et exécution du contrat',
    personnes: 'Salariés, apprentis, stagiaires gratifiés', donnees: 'Identité, NIR, IBAN, rémunération, cotisations, taux de prélèvement à la source, absences ayant une incidence sur la paie, mutuelle et prévoyance',
    destinataires: "Service RH et paie ; net-entreprises (DSN), Urssaf, caisses de retraite, mutuelle et prévoyance, administration fiscale ; banque de l'entreprise (fichier de virement) ; expert-comptable (écritures)",
    duree: "Bulletins : double conservé 5 ans par l'employeur (L3243-4) ; bulletins électroniques accessibles au salarié jusqu'à ses 75 ans ou pendant 50 ans (D3243-8) ; éléments de paie : 5 ans ; pièces comptables : 10 ans" },
  { nom: 'Temps de travail, badgeage et planning', finalite: 'Décompte du temps de travail, heures supplémentaires et repos, plannings, contrôle du respect des durées maximales',
    base: 'Obligation légale (décompte du temps de travail, L3171-2 et D3171-8) et intérêt légitime (organisation du travail)',
    personnes: 'Salariés', donnees: "Heures d'arrivée et de départ, site, plannings, corrections et justificatifs de retard ; lors du badgeage sur téléphone : seulement la distance au site et l'indication « dans la zone » (les coordonnées GPS ne sont pas enregistrées)",
    destinataires: 'Service RH, responsable hiérarchique pour son équipe ; inspection du travail sur demande',
    duree: "1 an pour les documents de décompte (D3171-16), 5 ans pour les éléments utilisés dans la paie" },
  { nom: 'Congés, absences et arrêts de travail', finalite: 'Demandes et validation des congés, suivi des absences, arrêts de travail, indemnités journalières et maintien de salaire',
    base: 'Obligation légale et exécution du contrat', personnes: 'Salariés',
    donnees: "Dates et type d'absence, soldes de congés, avis d'arrêt (dates, prolongation ; le motif médical n'est pas demandé), attestations de salaire",
    destinataires: "Service RH, responsable pour validation ; CPAM ; collègues : seulement les dates d'absence, jamais le motif",
    duree: '5 ans (éléments de paie) ; justificatifs d\'arrêt : durée du contrat puis 5 ans' },
  { nom: 'Coffre-fort électronique et signature', finalite: 'Remise et conservation des documents RH (bulletins, contrats, attestations), accusés de lecture et signatures électroniques',
    base: 'Obligation légale (remise des bulletins, D3243-8) et exécution du contrat ; le salarié peut refuser le bulletin électronique',
    personnes: 'Salariés et anciens salariés', donnees: 'Documents RH, horodatage et preuve de lecture ou de signature',
    destinataires: 'Le salarié concerné ; service RH', duree: "Bulletins : voir Paie ; autres documents : durée du contrat puis 5 ans ; preuves de signature : durée de vie du document signé" },
  { nom: 'Entretiens, formation et compétences', finalite: 'Entretiens professionnels et annuels, préparation par le salarié, plan de développement des compétences, Qualiopi',
    base: 'Obligation légale (entretien professionnel L6315-1, formation) et intérêt légitime (gestion des compétences)',
    personnes: 'Salariés', donnees: "Comptes rendus d'entretien, souhaits d'évolution et de formation (privés jusqu'au partage par le salarié), formations suivies, attestations",
    destinataires: 'Service RH, responsable qui conduit l\'entretien ; organismes de formation et OPCO pour ce qui les concerne',
    duree: 'Durée du contrat ; comptes rendus d\'entretien professionnel : 6 ans (état des lieux récapitulatif)' },
  { nom: 'Notes de frais', finalite: 'Remboursement des frais professionnels', base: 'Exécution du contrat et obligation légale (justification comptable et fiscale)',
    personnes: 'Salariés', donnees: 'Montants, justificatifs, trajets déclarés', destinataires: 'Service RH et comptabilité ; expert-comptable',
    duree: '10 ans (pièces comptables)' },
  { nom: 'Matériel professionnel', finalite: 'Inventaire du matériel confié, bons de remise et de restitution', base: 'Intérêt légitime (protection des biens de l\'entreprise)',
    personnes: 'Salariés', donnees: 'Matériel confié, numéro de série, dates de remise et de restitution, bon signé', destinataires: 'Service RH',
    duree: 'Durée de la détention du matériel, puis 5 ans' },
  { nom: 'Communication interne', finalite: 'Annonces, événements, messagerie interne, affichage obligatoire, notifications et e-mails automatiques',
    base: 'Intérêt légitime (information du personnel) et obligation légale (affichage obligatoire)', personnes: 'Salariés',
    donnees: 'Nom, photo de profil facultative, messages, réponses aux événements, adresse e-mail',
    destinataires: 'Salariés de la structure ; prestataire d\'envoi d\'e-mails (Brevo, France)', duree: 'Messages et annonces : 2 ans ; journal des e-mails : 1 an' },
  { nom: 'Recrutement', when: 'recrutement', finalite: 'Publication des offres, réception et suivi des candidatures, entretiens, réponses aux candidats',
    base: 'Mesures précontractuelles à la demande du candidat ; consentement pour conserver le CV au-delà du recrutement',
    personnes: 'Candidats', donnees: 'Identité, coordonnées, CV, lettre de motivation, notes d\'entretien (aucune note ou tri automatique par IA)',
    destinataires: 'Service RH et personnes chargées du recrutement', duree: '2 ans après le dernier contact, puis suppression automatique par ZotRH' },
  { nom: 'Assistant RH (intelligence artificielle)', when: 'assistant', finalite: 'Répondre aux questions des utilisateurs sur leurs propres congés, planning, heures, documents et bulletins, sur la disponibilité d\'un collègue et sur l\'actualité RH et paie',
    base: 'Intérêt légitime (information du salarié) ; usage facultatif', personnes: 'Salariés et administrateurs qui l\'utilisent ; collègues dont la disponibilité est demandée',
    donnees: 'Questions posées et données du salarié lues pour y répondre (soldes, planning, résumé de bulletin) ; pour un collègue : seulement nom, poste, absent ou non (jamais le motif), créneaux de travail publiés et coordonnées professionnelles',
    destinataires: 'Anthropic (sous-traitant, fournisseur du modèle Claude)', transfert: 'États-Unis : encadré par l\'accord de traitement d\'Anthropic (clauses contractuelles types de la Commission européenne / cadre UE–États-Unis) — à vérifier et à joindre',
    duree: 'Non conservé par ZotRH (la conversation reste dans le navigateur) ; durée de conservation chez Anthropic selon son accord de traitement' },
  { nom: 'Lecture des documents scannés par intelligence artificielle', when: 'lecture_ia', finalite: 'Compléter les fiches des salariés (IBAN, date de visite médicale, choix de mutuelle, salaire de base) à partir des documents scannés déjà déposés dans leur coffre-fort, quand la lecture automatique sur le serveur n\'y parvient pas',
    base: 'Intérêt légitime (tenue exacte des dossiers du personnel) ; option activée par l\'administrateur', personnes: 'Salariés en poste dont une information manque',
    donnees: 'Le document concerné (RIB, attestation de suivi médical, document de mutuelle, bulletin ou contrat), sans le nom du salarié dans la demande ; seules les cases vides de la fiche sont remplies, l\'IBAN doit être confirmé avant tout virement',
    destinataires: 'Anthropic (sous-traitant, fournisseur du modèle Claude)', transfert: 'États-Unis : encadré par l\'accord de traitement d\'Anthropic (clauses contractuelles types de la Commission européenne / cadre UE–États-Unis) — à vérifier et à joindre',
    duree: 'Rien n\'est conservé par ZotRH en dehors de la fiche complétée ; durée de conservation chez Anthropic selon son accord de traitement' },
  { nom: 'Sécurité et journalisation', finalite: 'Authentification, double authentification des administrateurs, journal des accès et des actions, sauvegardes',
    base: 'Obligation légale (sécurité des données, article 32 du RGPD) et intérêt légitime', personnes: 'Utilisateurs de ZotRH',
    donnees: 'Identifiant, mot de passe chiffré (jamais lisible), journal des connexions et actions (date, auteur, action)', destinataires: 'Administrateurs de ZotRH',
    duree: 'Journal : 1 an ; sauvegardes chiffrées : rotation selon la configuration du serveur' },
];

const SECURITE = "Hébergement en France (OVH) ; connexion chiffrée (HTTPS) ; documents chiffrés au repos (AES-256) ; sauvegardes chiffrées ; double authentification des administrateurs ; accès par rôle (salarié, responsable, administrateur, gérant en lecture seule) ; journal des accès aux documents ; mots de passe hachés";

/** Lignes du registre pour la structure : options effectivement utilisées. */
function registre({ assistant = false, recrutement = false, lectureIa = false } = {}) {
  return TRAITEMENTS.filter((t) => !t.when || (t.when === 'assistant' ? assistant : t.when === 'lecture_ia' ? lectureIa : recrutement))
    .map((t) => ({ ...t, transfert: t.transfert || 'Aucun (données hébergées en France)', securite: SECURITE }));
}

/** Note d'information des salariés (modèle ZotRH, à envoyer avec accusé de lecture). */
const NOTE_RGPD = `**Information sur vos données personnelles**

{{entreprise}}, votre employeur, traite des données personnelles vous concernant pour gérer votre emploi. Ce document vous explique lesquelles, pourquoi, avec qui elles sont partagées, combien de temps elles sont gardées et quels sont vos droits.

# Qui est responsable
{{entreprise}}, SIRET {{siret}}, {{adresse_entreprise}}. Contact pour vos données : [à compléter : nom ou service, e-mail].

# L'outil utilisé
Nous utilisons ZotRH, un logiciel RH hébergé en France. Vos documents y sont chiffrés et seules les personnes habilitées y accèdent selon leur rôle.

# Pourquoi nous traitons vos données
- **Gestion de votre contrat** : dossier du personnel, registre unique du personnel, contrats, visites médicales, formations, entretiens professionnels.
- **Paie et déclarations** : bulletins de paie, déclaration sociale nominative (DSN), prélèvement à la source, virement de votre salaire.
- **Temps de travail** : badgeage, plannings, heures supplémentaires et repos, comme la loi l'impose.
- **Congés et absences** : demandes, soldes, arrêts de travail (nous ne vous demandons jamais le motif médical).
- **Documents** : remise de vos bulletins et documents dans votre coffre-fort électronique, signature électronique.
- **Communication interne** : annonces, événements, messages et e-mails automatiques.

Ces traitements reposent sur nos obligations légales d'employeur et sur l'exécution de votre contrat de travail ; la communication interne et la gestion du matériel reposent sur notre intérêt légitime.

# Le badgeage sur téléphone
Quand vous badgez avec votre téléphone, ZotRH vérifie seulement que vous êtes à proximité de votre site, au moment du badgeage. Votre position n'est pas suivie en continu et vos coordonnées GPS ne sont pas enregistrées : seule la distance au site est gardée avec l'heure. [à compléter : si une autre façon de badger est possible, indiquez-la.]

# L'assistant RH
L'espace salarié peut proposer un assistant à intelligence artificielle (Claude, de la société Anthropic, aux États-Unis) qui répond à vos questions sur vos congés, votre planning ou vos documents, et peut indiquer à un collègue si vous êtes absent ou au travail (jamais le motif), vos horaires publiés et vos coordonnées professionnelles. Son usage est facultatif. Il ne voit que vos propres données, ne décide rien et ne garde pas vos conversations dans ZotRH. [à compléter ou supprimer selon que l'assistant est activé.]

# La lecture des documents scannés
Pour tenir votre dossier à jour, le service RH peut faire lire par l'intelligence artificielle (Claude, de la société Anthropic, aux États-Unis) un document scanné déjà déposé dans votre coffre-fort (RIB, attestation de visite médicale, document de mutuelle, bulletin ou contrat), quand la lecture automatique n'y parvient pas. Votre nom n'est pas transmis avec le document. Seules les cases vides de votre fiche sont remplies, et un IBAN lu de cette façon est toujours confirmé avec vous avant un virement. [à compléter ou supprimer selon que cette option est activée.]

# Qui reçoit vos données
Le service RH et la direction ; votre responsable pour ce qui concerne votre équipe ; les organismes sociaux et fiscaux (Urssaf, caisses de retraite, mutuelle, prévoyance, administration fiscale) ; la médecine du travail ; notre banque pour le virement de votre salaire ; notre expert-comptable. Vos collègues ne voient que les informations de l'annuaire et les dates de vos absences, jamais leur motif.

# Combien de temps
- Dossier du personnel : pendant votre contrat, puis 5 ans après votre départ.
- Bulletins de paie : 5 ans chez l'employeur ; dans votre coffre-fort, accessibles jusqu'à vos 75 ans ou pendant 50 ans.
- Badgeage et décompte des heures : 1 an, 5 ans pour ce qui sert à la paie.
- Pièces comptables (notes de frais) : 10 ans.

# Vos droits
Vous pouvez demander l'accès à vos données, leur rectification, leur effacement quand la loi le permet, la limitation de leur traitement, et vous opposer aux traitements fondés sur notre intérêt légitime. Vous retrouvez la plupart de vos données et documents directement dans votre espace ZotRH. Pour exercer vos droits, contactez [à compléter]. Si vous estimez que vos droits ne sont pas respectés, vous pouvez saisir la CNIL (www.cnil.fr).

Fait le {{date_du_jour}}.`;

/** Note d'information remplie selon l'entreprise : contact, paragraphes gardés ou retirés selon les options activées. */
function noteFor({ contact = '', geoloc = false, assistant = false, lectureIa = false } = {}) {
  let t = NOTE_RGPD;
  const section = (title) => new RegExp(`# ${title}\\n[\\s\\S]*?(?=\\n# )`);
  if (contact) t = t.replace('[à compléter : nom ou service, e-mail]', contact).replace('contactez [à compléter]', `contactez ${contact}`);
  t = geoloc ? t.replace(' [à compléter : si une autre façon de badger est possible, indiquez-la.]', ' Si vous ne pouvez pas ou ne souhaitez pas badger avec votre téléphone, signalez-le au contact indiqué plus haut : une autre façon de badger vous sera proposée.')
    : t.replace(section('Le badgeage sur téléphone'), '');
  t = assistant ? t.replace(' [à compléter ou supprimer selon que l\'assistant est activé.]', '') : t.replace(section('L\'assistant RH'), '');
  t = lectureIa ? t.replace(' [à compléter ou supprimer selon que cette option est activée.]', '') : t.replace(section('La lecture des documents scannés'), '');
  return t.replace(/\n{3,}/g, '\n\n');
}

module.exports = { TRAITEMENTS, SECURITE, registre, NOTE_RGPD, noteFor };
