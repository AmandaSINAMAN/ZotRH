#!/usr/bin/env bash
# Repartir de zéro (nouvelle inscription) sans rien détruire : sauvegarde chiffrée, puis la base et le coffre-fort
# actuels sont mis de côté dans /var/lib/zotrh/avant-reset-<date>. Usage (en root) : bash /opt/zotrh/deploy/reset.sh
set -euo pipefail
if [[ $EUID -ne 0 ]]; then echo "À lancer en root (sudo -i)."; exit 1; fi
DATA=/var/lib/zotrh
echo "ATTENTION : toutes les données actuelles de ZotRH (comptes, salariés, documents) seront mises de côté"
echo "et l'application repartira vide, prête pour une nouvelle inscription."
read -r -p "Tapez RECOMMENCER pour confirmer : " ok
if [[ "$ok" != "RECOMMENCER" ]]; then echo "Annulé : rien n'a été modifié."; exit 0; fi
echo "== Sauvegarde chiffrée"
systemctl start zotrh-backup.service
echo "== Arrêt de ZotRH"
systemctl stop zotrh.service
KEEP="$DATA/avant-reset-$(date +%Y%m%d-%H%M%S)"
install -d -o zotrh -g zotrh -m 700 "$KEEP"
for f in zotrh.sqlite zotrh.sqlite-wal zotrh.sqlite-shm vault; do
  if [[ -e "$DATA/$f" ]]; then mv "$DATA/$f" "$KEEP/"; fi
done
install -d -o zotrh -g zotrh -m 700 "$DATA/vault"
echo "== Redémarrage"
systemctl start zotrh.service
sleep 2
if curl -fsS http://127.0.0.1:3000/healthz >/dev/null; then
  echo "C'est prêt : ouvrez https://app.zotrh.com et créez votre espace."
  echo "Anciennes données conservées dans $KEEP (supprimables plus tard avec : rm -r \"$KEEP\")."
else
  echo "ZotRH ne répond pas. Pour revenir en arrière : systemctl stop zotrh ; mv $KEEP/* $DATA/ ; systemctl start zotrh"
  exit 1
fi
