#!/usr/bin/env bash
# Mise à jour de ZotRH : sauvegarde, nouvelle version, vérification. Usage (en root) : bash /opt/zotrh/deploy/update.sh
set -euo pipefail
if [[ $EUID -ne 0 ]]; then echo "À lancer en root."; exit 1; fi
cd /opt/zotrh
echo "== Sauvegarde avant mise à jour"
if ! systemctl start zotrh-backup.service; then
  echo
  echo "!! La sauvegarde a échoué. Raison (dernières lignes du journal) :"
  journalctl -u zotrh-backup.service -n 15 --no-pager -o cat | grep -v -i 'key=' || true
  echo
  echo "!! Place libre sur le disque :"
  df -h / /var/backups/zotrh 2>/dev/null | sort -u
  echo
  echo "!! Taille des sauvegardes :"
  du -sh /var/backups/zotrh 2>/dev/null || true
  ls -1t /var/backups/zotrh/*.zrb 2>/dev/null | wc -l | xargs echo "   nombre de sauvegardes :"
  echo
  if [[ "${1:-}" == "--sans-sauvegarde" ]]; then
    echo "== On continue sans sauvegarde (option --sans-sauvegarde)."
  else
    echo "Mise à jour arrêtée, rien n'a été modifié. Envoie une capture de ces lignes."
    exit 1
  fi
fi
PREV=$(git rev-parse HEAD)
echo "== Nouvelle version"
git fetch -q origin
git merge --ff-only -q origin/HEAD 2>/dev/null || git pull --ff-only -q
npm ci --omit=dev --no-audit --no-fund
# Moteur de paie retenu par la mise à jour automatique (même version majeure, testée)
if [[ -s /var/lib/zotrh/moteur-version ]]; then npm install --no-save --no-audit --no-fund "modele-social@$(cat /var/lib/zotrh/moteur-version)"; fi
install -m 644 deploy/zotrh.service deploy/zotrh-backup.service deploy/zotrh-backup.timer deploy/zotrh-update.service deploy/zotrh-update.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now zotrh-update.timer >/dev/null 2>&1 || true
systemctl restart zotrh.service
sleep 2
if curl -fsS http://127.0.0.1:3000/healthz >/dev/null; then
  echo "Mise à jour terminée : $(git log --oneline -1)"
else
  echo "ZotRH ne répond pas : retour à la version précédente ($PREV)."
  git checkout -q "$PREV" && npm ci --omit=dev --no-audit --no-fund && systemctl restart zotrh.service
  exit 1
fi
