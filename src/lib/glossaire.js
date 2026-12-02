'use strict';
// Dictionnaire RH et paie pour débutants : définitions simples, référence du texte, et micro-formations
// pas à pas qui renvoient vers les écrans de ZotRH. Informations générales : la convention collective ou un
// accord d'entreprise peut prévoir mieux ; en cas de doute, vérifier sur code.travail.gouv.fr.

const T = (terme, cat, def, ref) => ({ terme, cat, def, ref });
const TERMES = [
  // Paie
  T('Salaire brut', 'Paie', "Salaire avant déduction des cotisations salariales. C'est le montant indiqué dans le contrat de travail (salaire de base + primes + heures supplémentaires…).", 'Code du travail, art. L3221-3'),
  T('Salaire net', 'Paie', 'Brut moins les cotisations et contributions salariales. Le « net à payer » est ce que le salarié reçoit réellement, après prélèvement à la source et autres retenues (acomptes, titres-restaurant…).', 'Code de la sécurité sociale'),
  T('Net imposable', 'Paie', "Base de l'impôt sur le revenu : net + CSG non déductible et CRDS + part employeur de la mutuelle. C'est sur ce montant que s'applique le taux de prélèvement à la source.", 'Code général des impôts'),
  T('Prélèvement à la source (PAS)', 'Paie', "Impôt sur le revenu retenu par l'employeur sur le bulletin, au taux transmis par l'administration fiscale dans le compte rendu de la DSN. Sans taux connu, on applique la grille du taux neutre.", 'Code général des impôts, art. 204 A et suivants'),
  T('Cotisations sociales', 'Paie', "Sommes calculées sur le salaire et versées aux organismes sociaux (maladie, vieillesse, chômage, retraite complémentaire…). Une part est payée par le salarié (salariale), une part par l'employeur (patronale).", 'Code de la sécurité sociale'),
  T('Plafond de la Sécurité sociale (PMSS)', 'Paie', "Montant fixé chaque année qui sert de limite pour calculer certaines cotisations (vieillesse plafonnée, tranches de retraite complémentaire). Sa valeur de l'année est rappelée dans Actualités.", 'Code de la sécurité sociale, art. L241-3'),
  T('SMIC', 'Paie', "Salaire minimum horaire en dessous duquel aucun salarié majeur ne peut être payé (sauf apprentis et jeunes, payés en pourcentage). Il est revalorisé au moins chaque 1er janvier.", 'Code du travail, art. L3231-2'),
  T('Minimum conventionnel', 'Paie', "Salaire minimum prévu par la convention collective pour chaque classification. Il doit être respecté s'il est supérieur au SMIC. ZotRH le contrôle avec votre grille de salaires.", 'Convention collective de la branche'),
  T('Réduction générale des cotisations', 'Paie', "Allègement des cotisations patronales sur les salaires proches du SMIC, calculé automatiquement sur le bulletin. Il diminue quand le salaire augmente.", 'Code de la sécurité sociale, art. L241-13'),
  T('LODEOM', 'Paie', "Exonération de cotisations patronales propre aux départements d'outre-mer (dont La Réunion), selon le secteur d'activité et l'effectif. Elle remplace la réduction générale quand elle s'applique.", 'Code de la sécurité sociale, art. L752-3-2'),
  T('CSG et CRDS', 'Paie', 'Contributions prélevées sur presque tous les revenus pour financer la Sécurité sociale et rembourser sa dette. Une partie de la CSG est déductible du revenu imposable, l\'autre non.', 'Code de la sécurité sociale, art. L136-1'),
  T('Heures supplémentaires', 'Paie', "Heures faites au-delà de 35 h par semaine, à la demande de l'employeur. Majorées de 25 % les 8 premières, 50 % ensuite (sauf accord), elles bénéficient d'une réduction de cotisations salariales et d'une exonération d'impôt dans une limite annuelle.", 'Code du travail, art. L3121-28 et L3121-36'),
  T('Contingent annuel d\'heures supplémentaires', 'Temps de travail', 'Nombre maximum d\'heures supplémentaires par an et par salarié sans contrepartie obligatoire en repos : 220 heures sauf accord ou convention.', 'Code du travail, art. D3121-24'),
  T('Avantage en nature', 'Paie', "Bien ou service fourni gratuitement ou à prix réduit au salarié (véhicule de fonction utilisé en privé, logement, repas…). Il est ajouté au brut pour le calcul des cotisations et de l'impôt.", 'Arrêté du 10 décembre 2002'),
  T('Frais professionnels', 'Paie', 'Dépenses engagées par le salarié pour son travail (déplacements, repas…). Remboursées sur justificatifs ou par allocation forfaitaire, elles ne sont pas soumises à cotisations dans les limites autorisées.', 'Arrêté du 20 décembre 2002'),
  T('Indemnité de congés payés', 'Congés et absences', "Salaire versé pendant les congés : on compare le maintien du salaire et le dixième de la rémunération de la période de référence, et on retient le plus favorable au salarié.", 'Code du travail, art. L3141-24'),
  T('Versement mobilité', 'Paie', "Contribution patronale qui finance les transports en commun, due à partir de 11 salariés dans les zones où elle est instituée. Le taux dépend de la commune du lieu de travail.", 'Code général des collectivités territoriales, art. L2333-64'),
  T('Contribution à la formation professionnelle (CFP)', 'Paie', "Contribution patronale : 0,55 % de la masse salariale sous 11 salariés, 1 % à partir de 11. Avec la loi PACTE, le passage à 1 % n'intervient qu'après 5 années civiles consécutives à 11 salariés ou plus.", 'Code du travail, art. L6331-1 et L6331-9 ; CSS, art. L130-1'),
  T('Effectif (loi PACTE)', 'Paie', "Moyenne des effectifs mensuels de l'année précédente ; temps partiels au prorata ; apprentis, contrats de professionnalisation et stagiaires exclus. Un seuil franchi à la hausse ne s'applique qu'après 5 années consécutives.", 'Code de la sécurité sociale, art. L130-1'),
  T('Gratification de stage', 'Paie', 'Somme obligatoire versée au stagiaire dont le stage dure plus de 2 mois. Montant minimal : 15 % du plafond horaire de la Sécurité sociale par heure de stage. Exonérée de cotisations jusqu\'à ce minimum.', 'Code de l\'éducation, art. L124-6'),
  T('Bulletin de paie électronique', 'Paie', "Le bulletin peut être remis sous forme électronique, sauf opposition du salarié, à condition qu'il reste accessible jusqu'à ses 75 ans ou pendant 50 ans.", 'Code du travail, art. L3243-2 et D3243-8'),
  // Absences
  T('Congés payés', 'Congés et absences', "2,5 jours ouvrables par mois de travail effectif, soit 30 jours (5 semaines) par an. Ils s'acquièrent sur une période de référence, en général du 1er juin au 31 mai.", 'Code du travail, art. L3141-3'),
  T('Congés payés pendant un arrêt maladie', 'Congés et absences', "Depuis 2024, un salarié en arrêt pour maladie non professionnelle acquiert 2 jours ouvrables par mois (24 jours par an au maximum). En cas d'accident du travail ou de maladie professionnelle : 2,5 jours par mois.", 'Loi du 22 avril 2024 ; Code du travail, art. L3141-5 et L3141-5-1'),
  T('Arrêt de travail', 'Congés et absences', "Prescrit par un médecin ; le salarié doit l'envoyer à l'employeur sous 48 heures. L'employeur transmet ensuite les éléments de salaire à la CPAM (attestation via la DSN) pour le calcul des indemnités journalières.", 'Code de la sécurité sociale, art. R321-2'),
  T('Indemnités journalières (IJSS)', 'Congés et absences', "Sommes versées par la Sécurité sociale pendant un arrêt maladie, après un délai de carence de 3 jours. En cas de subrogation, l'employeur les perçoit à la place du salarié et maintient le salaire.", 'Code de la sécurité sociale, art. L323-1'),
  T('Maintien de salaire', 'Congés et absences', "Complément versé par l'employeur pendant un arrêt maladie, après 1 an d'ancienneté et un délai de carence de 7 jours (sauf convention plus favorable).", 'Code du travail, art. L1226-1 et D1226-1'),
  T('Subrogation', 'Congés et absences', "L'employeur continue de payer le salaire pendant l'arrêt et reçoit directement les indemnités journalières de la CPAM.", 'Code de la sécurité sociale, art. R323-11'),
  T('Congé de paternité et d\'accueil de l\'enfant', 'Congés et absences', '25 jours calendaires (32 en cas de naissances multiples), en plus des 3 jours de congé de naissance payés par l\'employeur.', 'Code du travail, art. L1225-35'),
  T('Congés pour événements familiaux', 'Congés et absences', "Jours d'absence payés pour un mariage ou PACS (4 jours), une naissance (3 jours), un décès d'un proche (3 à 14 jours selon le lien)… La convention collective peut prévoir plus.", 'Code du travail, art. L3142-4'),
  // Contrats
  T('CDI', 'Contrat', "Contrat à durée indéterminée : la forme normale de la relation de travail. Il peut être à temps plein ou à temps partiel (contrat écrit obligatoire dans ce cas).", 'Code du travail, art. L1221-2'),
  T('CDD', 'Contrat', "Contrat à durée déterminée, autorisé seulement pour un motif précis (remplacement, accroissement temporaire d'activité…), écrit et remis dans les 2 jours ouvrables. À la fin : indemnité de précarité de 10 % en général.", 'Code du travail, art. L1242-2 et L1243-8'),
  T('Période d\'essai', 'Contrat', "Début du contrat pendant lequel chacun peut rompre facilement. Elle doit être prévue par écrit. Durée maximale en CDI : 2 mois (employés), 3 mois (agents de maîtrise), 4 mois (cadres), renouvelable une fois si un accord de branche le prévoit.", 'Code du travail, art. L1221-19'),
  T('Contrat d\'apprentissage', 'Contrat', "Contrat en alternance qui associe formation en CFA et travail en entreprise, avec un maître d'apprentissage. Le salaire est un pourcentage du SMIC selon l'âge et l'année.", 'Code du travail, art. L6221-1'),
  T('Contrat de professionnalisation', 'Contrat', "Contrat en alternance pour acquérir une qualification reconnue ; jeunes de 16 à 25 ans, demandeurs d'emploi de 26 ans et plus.", 'Code du travail, art. L6325-1'),
  T('Avenant', 'Contrat', "Document qui modifie un élément du contrat de travail (salaire, horaires, poste…). Une modification d'un élément essentiel nécessite l'accord écrit du salarié.", 'Code civil, art. 1193'),
  T('DPAE', 'Contrat', "Déclaration préalable à l'embauche, à faire à l'Urssaf au plus tôt 8 jours avant l'embauche et au plus tard avant la prise de poste.", 'Code du travail, art. L1221-10'),
  T('Registre unique du personnel', 'Contrat', "Liste de tous les salariés de l'établissement, dans l'ordre des embauches, tenue à jour et conservée 5 ans après le départ de chacun.", 'Code du travail, art. L1221-13'),
  T('Convention collective (IDCC)', 'Contrat', "Accord négocié pour une branche professionnelle qui complète le Code du travail (salaires minimums, primes, congés…). L'IDCC est son numéro d'identification, à indiquer sur le bulletin.", 'Code du travail, art. L2221-2'),
  T('Mutuelle d\'entreprise', 'Contrat', "Complémentaire santé collective obligatoire, financée au moins à 50 % par l'employeur. Certains salariés peuvent demander une dispense (CDD court, couverture par le conjoint…), avec justificatif.", 'Code de la sécurité sociale, art. L911-7'),
  T('Visite d\'information et de prévention (VIP)', 'Santé et sécurité', "Visite auprès du service de santé au travail, dans les 3 mois qui suivent la prise de poste (avant l'affectation pour certains postes), puis renouvelée au maximum tous les 5 ans.", 'Code du travail, art. R4624-10'),
  // Temps de travail
  T('Durée légale du travail', 'Temps de travail', '35 heures par semaine. Au-delà, les heures sont des heures supplémentaires.', 'Code du travail, art. L3121-27'),
  T('Durées maximales et repos', 'Temps de travail', '10 heures par jour, 48 heures sur une semaine, 44 heures en moyenne sur 12 semaines ; repos quotidien de 11 heures et repos hebdomadaire de 35 heures consécutives.', 'Code du travail, art. L3121-18, L3121-20, L3131-1, L3132-2'),
  T('Temps partiel', 'Temps de travail', "Moins de 35 heures par semaine. Durée minimale de 24 heures sauf exceptions (demande du salarié, étudiant…). Les heures au-delà sont des heures complémentaires, majorées.", 'Code du travail, art. L3123-27'),
  T('Contrepartie obligatoire en repos', 'Temps de travail', "Repos dû pour les heures supplémentaires faites au-delà du contingent annuel (50 % du temps jusqu'à 20 salariés, 100 % au-delà).", 'Code du travail, art. L3121-30 et L3121-38'),
  T('Jours fériés à La Réunion', 'Temps de travail', "Les 11 jours fériés nationaux, plus le 20 décembre (abolition de l'esclavage). Seul le 1er mai est obligatoirement chômé et payé pour tous.", 'Code du travail, art. L3133-1 ; loi du 30 juin 1983'),
  // Déclarations
  T('DSN', 'Déclarations', "Déclaration sociale nominative : fichier mensuel transmis sur net-entreprises avec les salaires et les cotisations, au plus tard le 5 (50 salariés et plus) ou le 15 du mois suivant. Elle remplace la plupart des déclarations sociales.", 'Code de la sécurité sociale, art. L133-5-3'),
  T('Net-entreprises', 'Déclarations', 'Portail officiel où l\'on dépose la DSN et où l\'on récupère les comptes rendus (dont les taux de prélèvement à la source).', 'net-entreprises.fr'),
  T('Documents de fin de contrat', 'Déclarations', "À remettre au départ du salarié : certificat de travail, attestation employeur pour France Travail (transmise via la DSN) et reçu pour solde de tout compte.", 'Code du travail, art. L1234-19, R1234-9, L1234-20'),
  // Santé et sécurité
  T('DUERP', 'Santé et sécurité', "Document unique d'évaluation des risques professionnels : obligatoire dès le premier salarié, mis à jour au moins chaque année à partir de 11 salariés.", 'Code du travail, art. R4121-1 et R4121-2'),
  T('Accident du travail', 'Santé et sécurité', "Accident survenu par le fait ou à l'occasion du travail. L'employeur le déclare à la CPAM dans les 48 heures (hors dimanches et jours fériés).", 'Code de la sécurité sociale, art. R441-3'),
  T('Sauveteur secouriste du travail (SST)', 'Santé et sécurité', 'Salarié formé aux premiers secours ; formation à recycler tous les 24 mois (MAC SST).', 'Code du travail, art. R4224-15'),
  // Formation
  T('Entretien professionnel', 'Formation', "Entretien obligatoire tous les 2 ans sur les perspectives d'évolution (pas une évaluation), et état des lieux récapitulatif tous les 6 ans.", 'Code du travail, art. L6315-1'),
  T('CPF', 'Formation', "Compte personnel de formation : crédité chaque année en euros, utilisable par le salarié sur moncompteformation.gouv.fr.", 'Code du travail, art. L6323-1'),
  T('OPCO', 'Formation', 'Opérateur de compétences : organisme de la branche qui finance l\'alternance et aide les entreprises (surtout de moins de 50 salariés) à financer la formation.', 'Code du travail, art. L6332-1'),
  T('Plan de développement des compétences', 'Formation', "Liste des formations décidées par l'employeur. Les formations obligatoires (sécurité, habilitations) ont lieu pendant le temps de travail et sont payées.", 'Code du travail, art. L6321-1'),
  T('Qualiopi', 'Formation', 'Certification qualité obligatoire pour les organismes de formation qui veulent des financements publics ou mutualisés (OPCO, CPF…). Elle repose sur 7 critères et 32 indicateurs.', 'Code du travail, art. L6316-1'),
  // Rupture
  T('Démission', 'Rupture', 'Le salarié met fin à son CDI par une volonté claire. Il effectue un préavis (sauf dispense) dont la durée dépend de la convention collective.', 'Code du travail, art. L1237-1'),
  T('Rupture conventionnelle', 'Rupture', "Rupture d'un CDI d'un commun accord : entretien(s), convention signée, 15 jours de rétractation, puis homologation par la DREETS. Indemnité au moins égale à l'indemnité légale de licenciement.", 'Code du travail, art. L1237-11 et suivants'),
  T('Licenciement', 'Rupture', "Rupture à l'initiative de l'employeur, pour un motif réel et sérieux : convocation à un entretien préalable (au moins 5 jours ouvrables après), puis lettre recommandée. Procédure stricte : se faire accompagner.", 'Code du travail, art. L1232-1 et suivants'),
  T('Indemnité légale de licenciement', 'Rupture', "Due à partir de 8 mois d'ancienneté : 1/4 de mois de salaire par année jusqu'à 10 ans, 1/3 au-delà (sauf faute grave ou lourde).", 'Code du travail, art. L1234-9 et R1234-2'),
  T('Préavis', 'Rupture', "Délai entre l'annonce de la rupture et la fin du contrat. Pour un licenciement : 1 mois entre 6 mois et 2 ans d'ancienneté, 2 mois au-delà (ou plus selon la convention).", 'Code du travail, art. L1234-1'),
  // Collectif
  T('CSE', 'Collectif', "Comité social et économique : représentants élus du personnel, obligatoire quand l'effectif atteint 11 salariés pendant 12 mois consécutifs.", 'Code du travail, art. L2311-2'),
  T('Règlement intérieur', 'Collectif', "Document obligatoire à partir de 50 salariés (atteints 12 mois consécutifs) : règles d'hygiène, de sécurité et de discipline.", 'Code du travail, art. L1311-2'),
  T('Affichages obligatoires', 'Collectif', "Informations à afficher ou communiquer aux salariés (inspection du travail, médecine du travail, horaires, égalité de rémunération, harcèlement…).", 'Code du travail, art. D1221-3 et suivants'),
  T('RGPD', 'Collectif', "Règlement européen sur les données personnelles : l'employeur informe ses salariés, ne garde que les données utiles, les protège et les conserve une durée limitée. Voir le menu RGPD.", 'Règlement (UE) 2016/679'),
];

/** Micro-formations : quelques étapes, chacune renvoie vers l'écran de ZotRH concerné. */
const MODULES = [
  { key: 'premiere-paie', title: 'Ma première paie, étape par étape', cat: 'Paie', duree: '10 min', steps: [
    ['Vérifier les fiches', 'Salaire de base, heures, contrat, taux de prélèvement à la source : un oubli ici se retrouve sur le bulletin.', '#/salaries'],
    ['Saisir les variables du mois', 'Absences, arrêts, heures supplémentaires, primes, frais : tout ce qui change ce mois-ci.', '#/variables'],
    ['Calculer et contrôler les bulletins', 'ZotRH calcule avec le moteur officiel de l\'Urssaf et signale les écarts (minimum conventionnel, SMIC…). Lisez chaque alerte.', '#/paie'],
    ['Valider et distribuer', 'Les bulletins validés arrivent dans le coffre-fort de chaque salarié.', '#/paie'],
    ['Déposer la DSN', 'Avant le 5 ou le 15 du mois suivant sur net-entreprises, puis importez le compte rendu (taux de prélèvement à la source).', '#/paie'],
    ['Payer les salaires', 'Le fichier de virement reprend le net à payer de chaque bulletin.', '#/virements'],
  ] },
  { key: 'lire-bulletin', title: 'Lire un bulletin de paie', cat: 'Paie', duree: '5 min', steps: [
    ['Le haut du bulletin', 'Employeur, salarié, emploi, classification, convention collective (IDCC), période.'],
    ['Le brut', 'Salaire de base, heures supplémentaires, primes, absences déduites.'],
    ['Les cotisations', 'Regroupées par risque (santé, retraite, chômage…) avec la part salariale et la part patronale.'],
    ['Du net au net à payer', 'Net social, net imposable, prélèvement à la source, puis net à payer.'],
    ['Les congés', 'Compteurs de congés acquis et pris.'],
  ] },
  { key: 'absences', title: 'Gérer congés, absences et arrêts', cat: 'Congés et absences', duree: '6 min', steps: [
    ['Valider les demandes de congés', 'Le salarié demande depuis son espace ; vous validez ou refusez.', '#/conges'],
    ['Enregistrer un arrêt', 'Dates, prolongation ou non, subrogation : ZotRH calcule carence, IJSS et maintien.', '#/arrets'],
    ['Vérifier avant la paie', 'Tout apparaît dans les variables du mois.', '#/variables'],
  ] },
  { key: 'embauche', title: 'Embaucher sans rien oublier', cat: 'Contrat', duree: '8 min', steps: [
    ['Faire la DPAE', 'Avant la prise de poste, sur net-entreprises ou urssaf.fr.', '#/salaries'],
    ['Rédiger le contrat', 'CDI, CDD (motif obligatoire), apprentissage : à partir des modèles, signé électroniquement.', '#/contrats'],
    ['Affilier à la mutuelle', 'Ou recueillir la demande de dispense avec justificatif.', '#/mutuelle-rh'],
    ['Programmer la visite médicale', 'VIP dans les 3 mois (avant la prise de poste pour certains postes).', '#/suivi'],
    ['Accueillir', 'Lettre de bienvenue, matériel remis, accès aux outils, règlement intérieur.', '#/suivi'],
  ] },
  { key: 'depart', title: 'Le départ d\'un salarié', cat: 'Rupture', duree: '6 min', steps: [
    ['Identifier le motif', 'Démission, fin de CDD, rupture conventionnelle, licenciement : chaque cas a sa procédure.'],
    ['Dernier bulletin', 'Indemnité compensatrice de congés payés, indemnités de rupture éventuelles.', '#/paie'],
    ['Documents de fin de contrat', 'Certificat de travail, attestation France Travail (DSN), solde de tout compte.', '#/suivi'],
    ['Matériel et accès', 'Récupérer le matériel, fermer les accès.', '#/materiel'],
  ] },
  { key: 'annuel', title: 'Les rendez-vous de l\'année', cat: 'Collectif', duree: '4 min', steps: [
    ['Le calendrier des obligations', 'DSN mensuelles, entretiens professionnels, visites médicales, DUERP, effectifs…', '#/obligations'],
    ['Les entretiens', 'Entretien professionnel tous les 2 ans, état des lieux à 6 ans.', '#/entretiens'],
    ['Le plan de formation', 'Formations obligatoires à renouveler, souhaits des salariés.', '#/formation'],
  ] },
];

module.exports = { TERMES, MODULES };
