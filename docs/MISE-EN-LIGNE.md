# Mettre ZotRH en ligne pour votre structure

Ce guide installe ZotRH sur un serveur loué en France, accessible en HTTPS depuis les sites, les ordinateurs et les téléphones. Comptez environ une heure la première fois.

## 1. Ce qu'il faut préparer

| Élément | Conseil | Coût indicatif |
|---|---|---|
| Un serveur (VPS) | Hébergeur français, centre de données en France, **Ubuntu 24.04 ou plus récent**, 2 Go de mémoire, 40 Go de disque, sauvegarde automatique du serveur si proposée | quelques euros à une quinzaine d'euros par mois |
| Un nom de domaine | Un sous-domaine de votre site suffit, par exemple `rh.votre-domaine.re` | environ 10 € par an pour un domaine |
| Un coffre de mots de passe | Pour ranger les deux clés de chiffrement générées à l'installation | gratuit (Bitwarden, KeePass…) |

## 2. Faire pointer le domaine vers le serveur

Chez le gestionnaire du domaine, créez un enregistrement **A** : `rh` → adresse IPv4 du serveur (indiquée par l'hébergeur). Attendez quelques minutes que ce soit pris en compte.

## 3. Donner au serveur l'accès au code (lecture seule)

Le dépôt GitHub est privé. Connectez-vous au serveur (`ssh root@adresse-du-serveur`), puis :

```bash
ssh-keygen -t ed25519 -N "" -f /root/.ssh/zotrh_deploy
```

```bash
printf 'Host github.com\n  IdentityFile /root/.ssh/zotrh_deploy\n' >> /root/.ssh/config
```

```bash
cat /root/.ssh/zotrh_deploy.pub
```

Copiez la ligne affichée dans GitHub : dépôt ZotRH → *Settings* → *Deploy keys* → *Add deploy key*, **sans** cocher « Allow write access ».

## 4. Installer

```bash
git clone git@github.com:AmandaSINAMAN/ZotRH.git /opt/zotrh
```

```bash
bash /opt/zotrh/deploy/install.sh rh.votre-domaine.re
```

Le script installe Node.js 22 et Caddy (certificat HTTPS automatique), crée le service ZotRH qui redémarre tout seul, programme une sauvegarde chiffrée chaque nuit à 2 h 30 et ouvre uniquement les ports nécessaires.

**À la fin, il affiche deux clés : copiez-les tout de suite dans votre coffre de mots de passe.** Sans elles, ni les données chiffrées (IBAN, NIR, documents) ni les sauvegardes ne pourront être relues si le serveur est perdu. Ne les envoyez jamais par e-mail.

## 5. Premier accès

Ouvrez `https://rh.votre-domaine.re`, cliquez sur « Créer un espace pour mon entreprise » et créez le compte administrateur. **Seul ce premier compte peut créer un espace** : ensuite, les salariés reçoivent leur accès depuis ZotRH (RH › Salariés).

Puis, dans l'ordre :
1. Paramètres : sites (adresse, position), convention collective 1516, règles de temps de travail.
2. Import de votre fichier de suivi (Suivi RH › Importer) et de vos documents.
3. Paie : paramètres (adresse, taux AT, LODEOM, mutuelle, prévoyance), puis import de votre dernière DSN (DSN de référence).
4. Création des accès salariés, avec l'information sur le badgeage et le bulletin électronique.

Vos données réelles sont importées directement sur votre serveur : elles ne transitent par aucun autre service.

## 6. Paie à blanc (2 à 3 mois)

Gardez votre gestionnaire de paie actuel. Chaque mois dans ZotRH : calculer la paie, comparer avec vos bulletins actuels (bouton « Comparer »), générer la DSN de **test** et la déposer en test sur net-entreprises, contrôler avec DSN-VAL. Quand les écarts sont nuls deux mois de suite, cochez « Production » dans les paramètres de paie.

## 7. Sauvegardes

- Chaque nuit, un fichier chiffré `zotrh-AAAA-MM-JJ-HH-MM.zrb` est créé dans `/var/backups/zotrh` (30 jours conservés).
- **Gardez aussi une copie hors du serveur** : option de sauvegarde de l'hébergeur, ou copie régulière vers un autre stockage. Les fichiers sont chiffrés : ils peuvent être stockés ailleurs sans risque.
- Sauvegarde immédiate : `systemctl start zotrh-backup.service`

### Restaurer

```bash
cd /opt/zotrh && set -a && . /etc/zotrh/zotrh.env && set +a && node scripts/restore.js /var/backups/zotrh/LE-FICHIER.zrb /root/restauration
```

Le fichier est vérifié avant d'être extrait. Puis, service arrêté :

```bash
systemctl stop zotrh
```

```bash
mv /var/lib/zotrh /var/lib/zotrh.avant-restauration && mkdir -p /var/lib/zotrh && mv /root/restauration/zotrh.sqlite /root/restauration/vault /var/lib/zotrh/ && chown -R zotrh:zotrh /var/lib/zotrh && chmod 700 /var/lib/zotrh
```

```bash
systemctl start zotrh
```

Sur un serveur neuf, réinstallez d'abord (étapes 3 et 4) puis remettez dans `/etc/zotrh/zotrh.env` **les deux clés d'origine** avant de restaurer.

## 8. Mises à jour

```bash
bash /opt/zotrh/deploy/update.sh
```

Le script fait une sauvegarde, installe la nouvelle version, vérifie que ZotRH répond et revient automatiquement à la version précédente sinon.

## 9. En cas de souci

- État du service : `systemctl status zotrh`
- Derniers messages : `journalctl -u zotrh -n 100`
- Certificat HTTPS : `journalctl -u caddy -n 100` (vérifiez que le domaine pointe bien vers le serveur)

## 10. Obligations à ne pas oublier (RGPD et droit du travail)

- Inscrire ZotRH dans votre **registre des traitements** (gestion du personnel, paie, badgeage).
- **Informer les salariés** du badgeage géolocalisé (la position n'est lue qu'au moment du badgeage) et, s'il y a un CSE, le consulter avant la mise en place.
- Assistant RH (facultatif) : ajoutez `ANTHROPIC_API_KEY=…` dans `/etc/zotrh/zotrh.env`, puis `systemctl restart zotrh`.

## Repartir de zéro (nouvelle inscription)

Pour tester à nouveau l'inscription depuis le début, sur le serveur, en root :

```bash
bash /opt/zotrh/deploy/reset.sh
```

Le script demande de taper `RECOMMENCER`, fait d'abord une sauvegarde chiffrée, puis met la base et le coffre-fort
de côté dans `/var/lib/zotrh/avant-reset-<date>` (rien n'est effacé). ZotRH redémarre vide : la page d'accueil
propose de créer l'espace.

## Mises à jour automatiques

Chaque nuit à 3 h 30 (heure de La Réunion), le serveur :
1. fait une sauvegarde chiffrée ;
2. récupère la nouvelle version de ZotRH et la dernière version du moteur officiel de paie de l'Urssaf (« modèle social », même version majeure) ;
3. lance tous les tests de paie dans un dossier temporaire : si un seul échoue, rien n'est installé ;
4. redémarre ZotRH et vérifie qu'il répond, sinon il revient à la version précédente.

Le résultat s'affiche dans Bulletins de paie › Veille réglementaire. Commandes utiles (en root) :

```bash
systemctl list-timers zotrh-update.timer
```

```bash
cat /var/lib/zotrh/maj-auto.json
```

```bash
bash /opt/zotrh/deploy/auto-update.sh
```

Pour suspendre les mises à jour automatiques :

```bash
systemctl disable --now zotrh-update.timer
```

## Application installable

ZotRH s'installe sur téléphone et ordinateur depuis le navigateur (menu « Installer l'application », ou sur iPhone : Partager › « Sur l'écran d'accueil »). L'application installée se met à jour toute seule à chaque nouvelle version du serveur. Les notifications s'activent dans « Application et notifications ».

## Double calcul avec OpenFisca (facultatif)

OpenFisca France est le moteur libre de l'administration, indépendant de celui de l'Urssaf. Installé sur le même serveur (environ 500 Mo de mémoire), il recalcule chaque bulletin : cotisations salariales, net, taux de versement mobilité. Les salaires ne quittent pas le serveur.

```bash
bash /opt/zotrh/deploy/openfisca-install.sh
```

Puis dans ZotRH : Paramètres › Moteurs et contrôles › adresse `http://127.0.0.1:5055` › Tester › Enregistrer. La mise à jour automatique de la nuit met aussi OpenFisca à jour, testé contre la paie avant d'être gardé.
