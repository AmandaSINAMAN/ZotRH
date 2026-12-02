#!/usr/bin/env bash
# Installation de ZotRH sur un serveur Ubuntu 24.04 ou Debian 12 neuf.
# Usage (en root) : bash install.sh rh.mon-domaine.re [adresse-du-depot-git]
# Le script peut être relancé sans risque : il ne remplace ni les clés ni les données existantes.
set -euo pipefail

DOMAIN="${1:-}"
REPO="${2:-git@github.com:AmandaSINAMAN/ZotRH.git}"
if [[ -z "$DOMAIN" ]]; then echo "Usage : bash install.sh rh.mon-domaine.re [depot-git]"; exit 1; fi
if [[ $EUID -ne 0 ]]; then echo "À lancer en root (sudo -i)."; exit 1; fi

echo "== Paquets système"
apt-get update -q
apt-get install -y -q git curl tar ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https openssl

node_ok() { command -v node >/dev/null && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'; }
if ! node_ok; then
  echo "== Node.js (22.13 ou plus récent)"
  # Ubuntu récent (26.04…) : la version fournie par Ubuntu peut suffire ; sinon, dépôt officiel NodeSource.
  apt-get install -y -q nodejs npm || true
  if ! node_ok; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y -q nodejs
  fi
  node_ok || { echo "Impossible d'installer Node.js 22.13 ou plus récent."; exit 1; }
fi
command -v npm >/dev/null || apt-get install -y -q npm

if ! command -v caddy >/dev/null; then
  echo "== Caddy (HTTPS automatique)"
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q && apt-get install -y -q caddy
fi

echo "== Utilisateur et dossiers"
id zotrh >/dev/null 2>&1 || useradd --system --home /var/lib/zotrh --shell /usr/sbin/nologin zotrh
install -d -o zotrh -g zotrh -m 700 /var/lib/zotrh /var/lib/zotrh/vault /var/backups/zotrh
install -d -o root -g root -m 700 /etc/zotrh

echo "== Code de l'application"
if [[ ! -d /opt/zotrh/.git ]]; then git clone "$REPO" /opt/zotrh; fi
cd /opt/zotrh
npm ci --omit=dev --no-audit --no-fund
chown -R root:root /opt/zotrh

echo "== Configuration"
ENV=/etc/zotrh/zotrh.env
if [[ ! -f "$ENV" ]]; then
  sed -e "s#^PUBLIC_URL=.*#PUBLIC_URL=https://${DOMAIN}#" \
      -e "s#^ZOTRH_DATA_KEY=.*#ZOTRH_DATA_KEY=$(openssl rand -hex 32)#" \
      -e "s#^ZOTRH_BACKUP_KEY=.*#ZOTRH_BACKUP_KEY=$(openssl rand -hex 32)#" deploy/zotrh.env.exemple > "$ENV"
  chmod 600 "$ENV"
  NEW_KEYS=1
fi

echo "== Services"
install -m 644 deploy/zotrh.service deploy/zotrh-backup.service deploy/zotrh-backup.timer deploy/zotrh-update.service deploy/zotrh-update.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now zotrh.service zotrh-backup.timer zotrh-update.timer
sed "s#NOM_DE_DOMAINE#${DOMAIN}#" deploy/Caddyfile.modele > /etc/caddy/Caddyfile
install -d -o caddy -g caddy /var/log/caddy
systemctl reload caddy || systemctl restart caddy

echo "== Pare-feu (si ufw est installé)"
if command -v ufw >/dev/null; then ufw allow OpenSSH; ufw allow 80/tcp; ufw allow 443/tcp; ufw --force enable; fi

sleep 2
curl -fsS http://127.0.0.1:3000/healthz >/dev/null && echo "ZotRH fonctionne." || { echo "ZotRH ne répond pas : journalctl -u zotrh -n 50"; exit 1; }

echo
echo "Installation terminée : https://${DOMAIN}"
echo "Ouvrez cette adresse et créez le compte administrateur de votre entreprise (seul le premier compte peut créer un espace)."
if [[ "${NEW_KEYS:-}" == "1" ]]; then
  echo
  echo "IMPORTANT : notez MAINTENANT les deux clés ci-dessous et rangez-les hors du serveur (coffre de mots de passe)."
  echo "Sans elles, ni les données ni les sauvegardes ne pourront être relues si le serveur est perdu."
  grep -E '^ZOTRH_(DATA|BACKUP)_KEY=' "$ENV"
fi
