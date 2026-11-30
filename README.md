# ZotRH

Logiciel RH pour les entreprises de La Réunion : badgeage géolocalisé, temps de travail, congés,
éléments variables de paie, virement groupé des salaires et alertes RH. Une même installation sert
plusieurs entreprises clientes, et chacune ne voit que ses propres données.

## Démarrer

```bash
npm install
node scripts/demo.js      # entreprise de démonstration (données fictives)
npm start                 # http://localhost:3000
npm test
```

Démo : `admin@demo.re` / `demo-zotrh-2026` (RH) ; `kevin@demo.re` (salarié, même mot de passe).
Node 22.13 ou plus récent est nécessaire (le module `node:sqlite` est utilisé).

## Ce que fait la version 0.1

| Module | Détail |
|---|---|
| Badgeage | Bouton Arrivée/Départ sur téléphone. La position est lue au moment du badgeage, rapprochée du site le plus proche (rayon paramétrable), puis jetée : seuls le site, la distance et la précision sont conservés. Hors zone : badgeage accepté mais signalé. Mode obligatoire / facultatif / désactivé. |
| Planning | Grille semaine par salarié, créneaux par site et par mission, brouillon puis publication, copie de la semaine précédente, prévu comparé au badgé. Contrôle automatique : 10 h par jour, 48 h par semaine, 11 h de repos quotidien, 35 h de repos hebdomadaire, pause de 20 min après 6 h, dimanche, jours fériés, congés, chevauchements (refusés). Vue « Mon planning » sur téléphone pour les salariés. |
| Coffre-fort | La RH dépose le PDF complet des bulletins du mois. Chaque page est rattachée au salarié (matricule, sinon nom et prénom), la répartition est vérifiée avant distribution. Bulletins chiffrés sur le disque (AES-256-GCM), empreinte d'intégrité, accès réservé au salarié concerné et à l'administrateur RH, tracé dans le journal d'audit. Les responsables et les autres salariés n'y ont pas accès. Les salariés qui refusent le bulletin électronique sont signalés pour une remise papier. |
| Bulletin électronique | À la première connexion, le salarié est informé que ses bulletins sont remis dans ZotRH (art. D3243-7) et choisit « électronique » ou « papier » ; la date est enregistrée et le choix modifiable à tout moment. Alerte RH pour les salariés non informés ou au papier ; au dépôt, signalement des salariés informés depuis moins d'un mois (hors embauche). |
| Documents salarié | Dépôt de tout document dans le coffre-fort (contrat, avenant, attestation de suivi de la médecine du travail, règlement intérieur, chartes, attestations…), pour un salarié ou pour tous. Demande d'accusé de réception ou de signature. |
| Signature électronique simple | Le salarié ouvre le document, coche le consentement et ressaisit son mot de passe. Preuve conservée : empreinte SHA-256 du document, date et heure, IP, navigateur. Un document signé ne peut plus être retiré. Alerte RH après 7 jours sans réponse. |
| Espace Équipe | Informations, réunions, événements, résultats ; pour toute l'équipe ou un site ; épinglage ; « J'ai pris connaissance » pour les informations importantes ; suivi « lu par / pris connaissance » nominatif pour les responsables ; commentaires modérables. |
| Corrections | Un responsable peut ajouter un badgeage oublié, avec un motif obligatoire, tracé dans le journal d'audit. |
| Temps | Totaux par semaine civile ; heures supplémentaires à 25 % puis 50 % (seuil paramétrable) ; heures complémentaires pour le temps partiel ; détection des oublis. |
| Congés | Demande, validation, décompte en jours ouvrables (lundi au samedi, hors fériés), contrôle du solde. |
| Variables de paie | Période paramétrable (26 → 25 par défaut), export CSV (séparateur `;`, décimales à virgule) pour le gestionnaire de paie. |
| Export vers Openpaye | Fichier « extractpayroll_AAAA-MM.csv » attendu par Openpaye (Bulletins → Mode saisie → Importer des variables) : une ligne par salarié identifié par son matricule, heures, heures sup et complémentaires, jours fériés travaillés, primes, frais, absences par motif. Intitulés de colonnes modifiables pour reprendre le modèle et les codes d'absence du dossier Openpaye. Utile pendant la paie à blanc. |
| Paie (bulletins) | Calcul des bulletins sur le **moteur de cotisations officiel de l'Urssaf** (« modèle social », beta.gouv, licence MIT) : cotisations, CSG/CRDS, réduction générale, **LODEOM**, apprentis (ancien et nouveau régime), heures sup, mutuelle, prévoyance par tranche, absences, entrée/sortie en cours de mois, prélèvement à la source (taux transmis ou taux neutre Réunion), gratification des stagiaires (franchise de 15 % du plafond horaire par heure de présence, cotisations sur l'excédent). Variables du mois proposées à partir du badgeage et des congés, corrigeables par la RH. Bulletin PDF au format clarifié. |
| Paie à blanc | Mode parallèle : ZotRH calcule sans publier ; la comparaison avec les bulletins actuels (PDF multi-salariés, lu puis oublié) montre les écarts salarié par salarié. Validé sur 29 bulletins réels d'un organisme de formation (IDCC 1516) : nets identiques à 5 centimes près. |
| Production de la paie | Validation : bulletin publié dans le coffre-fort du salarié, net transmis au virement (SEPA ou banque connectée), bulletin figé. |
| DSN mensuelle | Fichier NEODeS (P26V01) produit à partir des bulletins ZotRH : rémunérations, bases, cotisations individuelles (dont part exonérée des apprentis, LODEOM ventilée URSSAF / retraite complémentaire), prélèvement à la source, versements aux organismes, bordereau et CTP URSSAF. Partie stable (organismes, adhésions, identité et NIR) reprise, chiffrée, de la dernière DSN déposée ; pour un nouvel embauché, identité DSN saisie dans sa fiche (NIR avec contrôle de clé, naissance, adresse, chiffrée) et contrat DSN repris d'un collègue de même catégorie. Contrôles de forme, historique, fichier de test ou réel (réel bloqué en paie à blanc ou en cas d'erreur), comparaison avec la DSN du logiciel actuel. À contrôler avec DSN-VAL puis déposer en test sur net-entreprises. |
| Veille réglementaire | Version du moteur officiel installée et disponible, SMIC et plafond de la Sécurité sociale, rappels (1er janvier, taux AT), sources officielles suivies. |
| Virements | Saisie des nets à payer, génération d'un fichier SEPA pain.001.001.03 (catégorie SALA) à importer en virement groupé dans la banque. IBAN contrôlés (clé 97). |
| Banque connectée | Via Bridge (prestataire agréé d'initiation de paiement) : la RH choisit sa banque parmi celles qui acceptent le virement groupé, clique sur « Payer les salaires », valide dans sa banque ; ZotRH suit le statut (créé, validé, exécuté, refusé). Un seul paiement actif par mois. Le fichier SEPA reste disponible pour les autres banques. |
| Contrôle DSN | Importez la DSN mensuelle (fichier texte Openpaye ou autre) : ZotRH compare chaque salarié déclaré avec sa fiche (matricule, type de contrat, dates, sorties) et propose les corrections, à appliquer d'un clic. Le fichier n'est jamais conservé ; NIR, date de naissance et adresse ne sont pas lus. |
| Règles de pointage | Choisies par l'administrateur RH selon le règlement intérieur : heures sup **payées** ou **en repos compensateur** ; **planning libre** (validé en fin de mois) ou **validation de chaque écart** ; tolérance. Sans heures sup autorisées : pas de badgeage avant le planning sans accord, demande justifiée pour finir plus tard, rappel sonore « allez vous reposer » à l'heure de fin ou quand les heures de la semaine sont atteintes. |
| Pointeuse QR code | Une affiche A4 par site, à imprimer : le salarié scanne le QR code avec l'appareil photo, ZotRH s'ouvre sur la badgeuse, la position confirme qu'il est sur place (une photo de l'affiche ne marche pas à distance). Facultative ou obligatoire sur site ; « Nouveau QR » invalide les anciennes affiches. Aucun matériel à acheter. |
| Badgeage sur le terrain | Un créneau peut avoir un lieu hors site (rendez-vous client, salon, événement) : le salarié y badge directement, sans repasser au bureau. Recherche d'adresse (Base Adresse Nationale), « Ma position » ou coordonnées collées ; liens « Y aller avec Waze » / Google Maps. |
| Créneaux proposés | Le salarié propose un créneau (ex. soirée MEDEF de 17 h à 22 h) ; une fois accepté par le responsable, il compte comme temps de travail et devient badgeable sur place. |
| Retards | Tout retard au-delà de la tolérance doit être justifié par le salarié, sinon la journée n'est pas validée ; mise en garde au salarié et alerte RH à partir d'un seuil de retards dans le mois (5 par défaut). |
| Prévu / réalisé | Planning publié et heures badgées côte à côte, écart par jour (pause prévue non badgée déduite), demandes à accepter ou refuser, validation des écarts ou du mois. Le salarié voit son propre détail. |
| Compteur de repos | Heures sup converties en repos majoré (1 h à 25 % = 1 h 15, 1 h à 50 % = 1 h 30), récupérations décomptées en heures et contrôlées, ajustements RH tracés. |
| Acquisition des CP | 2,5 j par période au prorata de la présence (sans solde : 0, maladie : 2 j/mois), ajoutés automatiquement au solde à la clôture de la période, recalculables. |
| Absences de l'équipe | « Qui est absent ? » visible de tous, sans le motif (réservé aux responsables). Les plannings restent individuels. |
| Organigramme | Arbre hiérarchique avec coordonnées professionnelles ; chaque salarié choisit qui les voit (partout, dans ZotRH seulement, ou RH seulement) ; export PDF qui respecte ce choix. |
| Convention collective | Préréglage **IDCC 1516** (organismes de formation) : contingent de 145 h, repos compensateur dans la limite de 90 h par an (au-delà, heures payées), heures complémentaires à 20 % jusqu'à 1/10 du contrat, maladie à taux plein comptée pour les CP selon l'ancienneté, heures travaillées un jour férié isolées. Valeurs modifiables. |
| Suivi RH | Dossier complet de chaque salarié : intégration et conformité (contrat, visite médicale, mutuelle, droit à l'image, règlement intérieur, fiche de poste, signature du gérant), matériel remis, accès aux outils, formations avec échéances (SST tous les 24 mois), entretiens professionnels (2 ans, état des lieux à 6 ans), notes RH confidentielles, départ (restitution du matériel, fermeture des accès, documents de fin de contrat). |
| Synthèse Qualiopi | Effectif, ETP et apprentis par service, pédagogie / hors pédagogie, formations à jour, SST par site, CV et diplômes des formateurs, entretiens en retard ; registre des compétences exportable (CSV) et imprimable. |
| Reprise de l'historique | Import du tableau de suivi Excel (onglets Salariés, Accès, Actions de compétences, Départs ; colonnes reconnues par leur intitulé), avec aperçu et sans doublon au ré-import ; import de PDF en lot rattachés au salarié et classés d'après le nom du fichier. |
| Multi-sociétés | Groupe de sociétés (SIREN différents) : une RH commune passe d'une société à l'autre, chaque secteur (Réunion, France…) peut avoir ses administrateurs, le gérant a une vue consolidée en lecture seule. Plusieurs établissements (SIRET) d'une même société : une seule gestion. Données, paie et DSN restent séparées par société. |
| Agenda (Google, Outlook, iPhone) | Lien d'abonnement personnel et secret (iCalendar) : créneaux, congés, réunions, et en option les absences des collègues sans motif. Détail complet ou « Occupé » seulement, lien régénérable ou désactivable. Partage du planning au choix (personne, personnes encadrées, service, toute la structure) ; créneaux « privés » affichés « Occupé ». |
| Contrats et avenants | RH › Contrats et avenants : CDI, CDD et avenants (rémunération, durée du travail, poste, lieu, renouvellement de CDD) pré-remplis depuis la fiche du salarié, la convention collective et la mutuelle. Contrôles légaux : période d'essai maximale (CDI selon la catégorie, CDD selon la durée), motif et personne remplacée, terme, 18 mois, renouvellements, temps partiel (répartition, 24 h), SMIC du moteur officiel, mentions obligatoires du CDD. Aperçu « PROJET », signature de l'employeur par mot de passe, dépôt au coffre-fort pour signature du salarié, alerte de transmission du CDD sous 2 jours ouvrables. À la signature, la fiche salarié (contrat, dates, poste, horaires, salaire, site) est mise à jour à la date d'effet. Le contrat d'apprentissage reste sur le Cerfa officiel. |
| Communauté et affichage obligatoire | L'espace équipe devient « Communauté » : fil d'actualité et onglet « Affichage et documents internes ». Liste de contrôle des affichages et informations obligatoires selon l'effectif (inspection du travail, médecine du travail, secours, Défenseur des droits, référent harcèlement, convention collective, horaires, congés, égalité de rémunération, harcèlement, discriminations, DUERP, tabac, incendie, CSE, règlement intérieur, index égalité), avec les références et les points à vérifier sur la fiche officielle Service-Public. Coordonnées saisies une fois et panneau PDF à imprimer pour chaque site. Documents internes (règlement intérieur, DUERP, chartes, notes de service) avec « J'ai pris connaissance », suivi nominatif des lectures, nouvelles versions et archivage. |
| Mutuelle d'entreprise | Onglet « Ma mutuelle » : organisme, garanties, formules, cotisation et part employeur, notice PDF. Le salarié adhère (avec ses ayants droit, chiffrés) ou demande une dispense parmi les cas prévus par la loi (CDD ou apprentissage de moins de 12 mois, temps partiel, C2S, contrat individuel, mutuelle du conjoint, plusieurs employeurs, CDD de 3 mois maximum), avec contrôle de son contrat et justificatif (PDF ou photo). Signature électronique, copie au coffre-fort, mise à jour automatique de la paie. Changement d'avis possible à tout moment. Côté RH : pastille dans le menu, dossiers à transmettre à l'organisme, justificatifs à renouveler chaque année, dispenses arrivées à échéance. |
| Assistant RH (chatbot) | Bulle de discussion dans l'espace salarié, propulsée par Claude (Anthropic) : solde de congés, planning de la semaine, heures badgées, documents à signer, résumé d'un bulletin validé, règles de l'entreprise (convention, heures sup, tolérance de retard, jours fériés), collègues absents (sans motif). L'assistant ne lit que les données du salarié connecté et ne modifie rien ; la conversation n'est pas conservée par ZotRH. Activé par la variable d'environnement `ANTHROPIC_API_KEY` ; repli automatique sur un autre modèle en cas d'indisponibilité. |
| Documents RH à signer | Compte rendu d'entretien professionnel, annuel, état des lieux à 6 ans, courrier de rappel, avertissement, félicitations : rédigés par ZotRH à partir des réponses de la RH, déposés au coffre-fort du salarié avec demande de signature ou d'accusé de réception, reliés au dossier de suivi. |
| Alertes RH | Fin de CDD/apprentissage/stage, visite d'information et de prévention (3 mois, 2 mois pour un apprenti), CDD sans motif, mutuelle à traiter ou dispense sans justificatif, IBAN manquant, anomalies de badgeage, congés en attente, jours fériés à venir. |
| Spécificités Réunion | Fuseau UTC+4, jours fériés dont le 20 décembre, alerte cyclonique (bandeau ; badgeage suspendu en alerte rouge). |

## Configuration de la banque connectée

Variables d'environnement du serveur : `BRIDGE_CLIENT_ID`, `BRIDGE_CLIENT_SECRET` (jamais dans le dépôt), `PUBLIC_URL`
(adresse publique de ZotRH, pour le retour depuis la banque). Sans elles, seul le fichier SEPA est proposé.
Dans un environnement qui passe par un proxy HTTPS, lancer Node avec `NODE_USE_ENV_PROXY=1`.
Côté Bridge : activer « Bank payment » sur l'application, demander l'activation du paiement groupé, déclarer le domaine de retour.

## Sécurité

- IBAN chiffrés en AES-256-GCM (`ZOTRH_DATA_KEY`, 64 caractères hexadécimaux, obligatoire en production) ; jamais renvoyés en clair par l'API.
- Mots de passe hachés (scrypt), session en cookie `HttpOnly` / `SameSite=Strict`, blocage après 5 échecs.
- Rôles : salarié, responsable, administrateur RH. Toutes les requêtes sont filtrées par entreprise (test d'isolation inclus).

## Ce qui reste à faire avant de vendre

1. **Moteur de paie** : bulletins, cotisations, exonérations LODEOM, DSN. Deux voies : partenariat avec un moteur de paie existant (API), ou développement propre avec homologation des DSN sur net-entreprises et veille réglementaire permanente.
2. **Virement « en un clic » sans fichier** : passer par un prestataire agréé d'initiation de paiement (DSP2) ou une banque proposant une API.
3. **Juridique et RGPD** : contrat de sous-traitance (article 28) avec chaque client, hébergement dans l'UE, registre des traitements, analyse d'impact pour la géolocalisation, CGV et limites de responsabilité, mentions d'information des salariés.
4. **Produit** : plannings, badge QR/NFC sur borne, application installable hors connexion, import des salariés, plusieurs conventions collectives, notifications e-mail/SMS, documents (contrats, attestations).
5. **Exploitation** : PostgreSQL, sauvegardes, supervision, HTTPS, tests de charge, audit de sécurité.
