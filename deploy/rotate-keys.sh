#!/usr/bin/env bash
# Changement des clés de chiffrement de ZotRH (données et sauvegardes). À lancer en root : bash /opt/zotrh/deploy/rotate-keys.sh
# ZotRH est arrêté une minute ; aucune clé n'est affichée à l'écran.
set -uo pipefail
ENV=/etc/zotrh/zotrh.env
APP=/opt/zotrh
if [[ $EUID -ne 0 ]]; then echo "À lancer en root (après sudo -i)."; exit 1; fi
if [[ ! -f "$ENV" ]]; then echo "Fichier de configuration introuvable : $ENV"; exit 1; fi
echo "Changement des clés de chiffrement de ZotRH."
echo "ZotRH sera arrêté environ une minute. Une sauvegarde de sécurité est faite avant toute modification."
read -r -p "Tapez OUI pour continuer : " ANSWER
[[ "${ANSWER^^}" == "OUI" ]] || { echo "Annulé."; exit 1; }
systemctl stop zotrh-update.timer zotrh-backup.timer 2>/dev/null || true
systemctl stop zotrh
cd "$APP"
if node scripts/rotate-keys.js "$ENV"; then
  systemctl start zotrh
  PORT=$(grep -E '^PORT=' "$ENV" | cut -d= -f2); PORT=${PORT:-3000}
  OK=0
  for i in 1 2 3 4 5 6 7 8 9 10; do sleep 2; if curl -fsS "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1; then OK=1; break; fi; done
  systemctl start zotrh-update.timer zotrh-backup.timer 2>/dev/null || true
  if [[ $OK -eq 1 ]]; then
    echo ""
    echo "ZotRH a redémarré avec les nouvelles clés."
    echo "1. Vérifiez dans ZotRH qu'un document du coffre-fort s'ouvre bien."
    echo "2. Notez les nouvelles clés dans votre gestionnaire de mots de passe (voir les instructions reçues), sans capture d'écran."
    echo "3. Ensuite, supprimez l'ancienne configuration : rm $ENV.avant-changement-de-cles"
  else
    echo ""
    echo "ATTENTION : ZotRH ne répond pas après le changement. Ne supprimez rien et demandez de l'aide."
    echo "Journal : journalctl -u zotrh -n 50 --no-pager"
    exit 1
  fi
else
  echo "Le changement a échoué avant toute modification : ZotRH redémarre avec ses clés actuelles."
  systemctl start zotrh
  systemctl start zotrh-update.timer zotrh-backup.timer 2>/dev/null || true
  exit 1
fi
