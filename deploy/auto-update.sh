#!/usr/bin/env bash
# Mise à jour automatique de ZotRH, chaque nuit (minuteur zotrh-update.timer) :
#  1. sauvegarde chiffrée ;
#  2. nouvelle version de l'application (dépôt GitHub), si elle existe ;
#  3. nouvelle version du moteur officiel de paie de l'Urssaf (« modèle social »), même version majeure uniquement ;
#  4. tous les tests de paie doivent passer, sinon retour à la version précédente ;
#  5. redémarrage et vérification ; en cas de problème, retour à la version précédente.
# Le résultat est écrit dans /var/lib/zotrh/maj-auto.json, affiché dans ZotRH (Bulletins de paie › Veille).
# Pour suspendre : systemctl disable --now zotrh-update.timer
set -uo pipefail
if [[ $EUID -ne 0 ]]; then echo "À lancer en root."; exit 1; fi
cd /opt/zotrh || exit 1
STATUS=/var/lib/zotrh/maj-auto.json
PIN=/var/lib/zotrh/moteur-version
LOG=/var/lib/zotrh/maj-auto.log
NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)
exec >>"$LOG" 2>&1
echo "===== $NOW"

status() { # resultat message
  local code engine
  code=$(git log --oneline -1 | sed 's/"/ /g')
  engine=$(node -p "require('modele-social/package.json').version" 2>/dev/null || echo "?")
  printf '{"date":"%s","result":"%s","message":"%s","code":"%s","engine":"%s"}\n' "$NOW" "$1" "$2" "$code" "$engine" > "$STATUS"
  chown zotrh:zotrh "$STATUS" 2>/dev/null || true
  echo "$1 : $2"
}
engine_version() { node -p "require('modele-social/package.json').version" 2>/dev/null || echo ""; }
apply_pin() { if [[ -s "$PIN" ]]; then npm install --no-save --no-audit --no-fund "modele-social@$(cat "$PIN")" >/dev/null; fi; }

PREV=$(git rev-parse HEAD)
PREV_ENGINE=$(engine_version)
rollback() { # message
  git checkout -q "$PREV" 2>/dev/null || git reset -q --hard "$PREV"
  npm ci --omit=dev --no-audit --no-fund >/dev/null
  if [[ -n "$PREV_ENGINE" ]]; then npm install --no-save --no-audit --no-fund "modele-social@$PREV_ENGINE" >/dev/null; echo "$PREV_ENGINE" > "$PIN"; fi
  systemctl restart zotrh.service
  status "echec" "$1 Version précédente conservée."
  exit 1
}

systemctl start zotrh-backup.service || { status "echec" "Sauvegarde impossible : mise à jour annulée."; exit 1; }

changed=""
git fetch -q origin || { status "echec" "Dépôt GitHub injoignable."; exit 1; }
TARGET=$(git rev-parse -q --verify origin/HEAD || git rev-parse origin/main)
if [[ "$TARGET" != "$PREV" ]]; then
  git merge --ff-only -q "$TARGET" || { status "echec" "Nouvelle version non applicable automatiquement (fusion impossible)."; exit 1; }
  npm ci --omit=dev --no-audit --no-fund >/dev/null || rollback "Installation des dépendances en échec."
  apply_pin
  changed="application"
fi

# Moteur officiel de l'Urssaf : dernière version de la même version majeure
CUR=$(engine_version)
LATEST=$(npm view modele-social version 2>/dev/null || echo "")
if [[ -n "$LATEST" && -n "$CUR" && "$LATEST" != "$CUR" ]]; then
  if [[ "${LATEST%%.*}" == "${CUR%%.*}" ]]; then
    npm install --no-save --no-audit --no-fund "modele-social@$LATEST" >/dev/null || rollback "Installation du moteur $LATEST en échec."
    changed="${changed:+$changed et }moteur $LATEST"
  else
    MAJOR_NOTE=" Nouvelle version majeure du moteur ($LATEST) : elle demande une adaptation de ZotRH, elle n'est pas installée automatiquement."
  fi
fi

# OpenFisca (facultatif) : nouvelle version testée contre la paie, sinon retour à la précédente
OF_PREV=""
if [[ -x /opt/openfisca/bin/pip ]]; then
  OF_PREV=$(/opt/openfisca/bin/pip show openfisca-france 2>/dev/null | awk '/^Version/ {print $2}')
  /opt/openfisca/bin/pip install -q --upgrade openfisca-france >/dev/null 2>&1 || true
  OF_NEW=$(/opt/openfisca/bin/pip show openfisca-france 2>/dev/null | awk '/^Version/ {print $2}')
  if [[ -n "$OF_NEW" && "$OF_NEW" != "$OF_PREV" ]]; then
    systemctl restart zotrh-openfisca.service
    for i in $(seq 1 60); do curl -fsS -m 5 http://127.0.0.1:5055/spec >/dev/null 2>&1 && break; sleep 3; done
    changed="${changed:+$changed et }OpenFisca $OF_NEW"
  fi
fi

if [[ -z "$changed" ]]; then status "a_jour" "Aucune nouveauté.${MAJOR_NOTE:-}"; exit 0; fi

# Tous les tests de paie doivent passer avant la mise en service
# (dans un dossier temporaire : les tests n'écrivent jamais dans les vraies données)
TESTDIR=$(mktemp -d /tmp/zotrh-tests.XXXXXX)
OFURL=""; curl -fsS -m 5 http://127.0.0.1:5055/spec >/dev/null 2>&1 && OFURL="http://127.0.0.1:5055"
if ! env -u ZOTRH_DB -u ZOTRH_DATA_KEY -u ZOTRH_BACKUP_KEY ZOTRH_VAULT="$TESTDIR/vault" TMPDIR="$TESTDIR" ZOTRH_OPENFISCA_URL="$OFURL" npm test >/var/lib/zotrh/maj-auto-tests.log 2>&1; then
  rm -rf -- "$TESTDIR"
  if [[ -n "$OF_PREV" && -n "${OF_NEW:-}" && "$OF_NEW" != "$OF_PREV" ]]; then
    /opt/openfisca/bin/pip install -q "openfisca-france==$OF_PREV" >/dev/null 2>&1 || true; systemctl restart zotrh-openfisca.service
  fi
  rollback "Mise à jour ($changed) refusée : des tests de paie échouent."
fi
rm -rf -- "$TESTDIR"
engine_version > "$PIN"
install -m 644 deploy/zotrh.service deploy/zotrh-backup.service deploy/zotrh-backup.timer deploy/zotrh-update.service deploy/zotrh-update.timer /etc/systemd/system/
systemctl daemon-reload
systemctl restart zotrh.service
sleep 3
curl -fsS http://127.0.0.1:3000/healthz >/dev/null || rollback "ZotRH ne répondait pas après la mise à jour ($changed)."
status "ok" "Mise à jour appliquée : $changed.${MAJOR_NOTE:-}"
