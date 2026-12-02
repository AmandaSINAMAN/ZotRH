#!/usr/bin/env bash
# Installation facultative d'OpenFisca France (double calcul de la paie), sur le même serveur que ZotRH.
# Service local uniquement (127.0.0.1:5055) : les salaires ne quittent pas le serveur.
# Usage (en root) : bash /opt/zotrh/deploy/openfisca-install.sh
set -euo pipefail
if [[ $EUID -ne 0 ]]; then echo "À lancer en root."; exit 1; fi
AVAIL=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
if [[ "${AVAIL:-0}" -lt 600 && "${FORCE:-0}" != "1" ]]; then
  echo "Mémoire disponible : ${AVAIL} Mo. OpenFisca a besoin d'environ 500 Mo : installation annulée (FORCE=1 pour forcer)."; exit 1
fi
echo "== Python"
apt-get install -y -q python3-venv >/dev/null
echo "== OpenFisca France (quelques minutes)"
[[ -d /opt/openfisca ]] || python3 -m venv /opt/openfisca
/opt/openfisca/bin/pip install -q --upgrade pip
/opt/openfisca/bin/pip install -q --upgrade openfisca-france 'openfisca-core[web-api]'
install -m 644 /opt/zotrh/deploy/zotrh-openfisca.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now zotrh-openfisca.service
echo "== Démarrage (jusqu'à 3 minutes)"
for i in $(seq 1 60); do
  if curl -fsS -m 5 http://127.0.0.1:5055/spec >/dev/null 2>&1; then
    echo "OpenFisca prêt : $(/opt/openfisca/bin/pip show openfisca-france | awk '/^Version/ {print $2}')"
    echo "Dans ZotRH : Paramètres › Moteurs et contrôles › adresse http://127.0.0.1:5055"
    exit 0
  fi
  sleep 3
done
echo "OpenFisca ne répond pas : journalctl -u zotrh-openfisca -n 50"; exit 1
