#!/usr/bin/env bash
# Installe Mon matin sur un conteneur LXC VIERGE (Debian 12/13 ou Ubuntu 24.04), en root.
#
#   Depuis un clone du dépôt :  bash deploy/install.sh [--demo]
#   Sans clone :                bash install.sh --depot https://github.com/<toi>/mon-matin.git [--demo]
#
# Options :
#   --depot URL     clone le dépôt dans /opt/mon-matin (si le script n'est pas lancé depuis un clone)
#   --donnees DIR   dossier des données (défaut /var/lib/mon-matin ; ex. le HDD monté dans le conteneur)
#   --archives DIR  dossier sur le HDD pour l'archive des bilans, l'audio des podcasts et les sauvegardes
#                   (la base SQLite reste sur le disque rapide)
#   --demo          remplit la base avec des données fictives (pour tester tout de suite)
#   --sans-tailscale  n'installe pas Tailscale
# Variable facultative : TS_AUTHKEY (clé d'authentification Tailscale, sinon connexion par lien).
set -euo pipefail

DEPOT=""
DONNEES="/var/lib/mon-matin"
ARCHIVES=""
DEMO=0
TAILSCALE=1
PORT=3080
UTILISATEUR="monmatin"
NODE_MAJEUR=24

while [ $# -gt 0 ]; do
  case "$1" in
    --depot) DEPOT="$2"; shift 2 ;;
    --donnees) DONNEES="$2"; shift 2 ;;
    --archives) ARCHIVES="$2"; shift 2 ;;
    --demo) DEMO=1; shift ;;
    --sans-tailscale) TAILSCALE=0; shift ;;
    *) echo "Option inconnue : $1" >&2; exit 2 ;;
  esac
done

etape() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
attention() { printf '\033[1;33m[!] %s\033[0m\n' "$*"; }

[ "$(id -u)" -eq 0 ] || { echo "À lancer en root." >&2; exit 1; }
command -v apt-get >/dev/null || { echo "Système sans apt : non pris en charge." >&2; exit 1; }

etape "Paquets de base"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg git sqlite3 tzdata openssl >/dev/null

etape "Fuseau horaire Europe/Paris"
ln -sf /usr/share/zoneinfo/Europe/Paris /etc/localtime
echo "Europe/Paris" > /etc/timezone

etape "Node.js ${NODE_MAJEUR}"
besoin_node=1
if command -v node >/dev/null; then
  v=$(node -p 'process.versions.node')
  maj=${v%%.*}; min=$(echo "$v" | cut -d. -f2)
  if [ "$maj" -gt 22 ] || { [ "$maj" -eq 22 ] && [ "$min" -ge 13 ]; }; then besoin_node=0; echo "Node $v déjà présent."; fi
fi
if [ "$besoin_node" -eq 1 ]; then
  # Dépôt officiel NodeSource (clé signée).
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJEUR}.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
  apt-get update -qq && apt-get install -y -qq nodejs >/dev/null
  echo "Node $(node -v) installé."
fi

etape "Code de l'appli"
ICI="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." 2>/dev/null && pwd || true)"
if [ -n "$ICI" ] && [ -f "$ICI/server/index.js" ]; then
  case "$ICI" in
    /root/*|/home/*) echo "Le service ne peut pas lire /root ni /home (ProtectHome). Clone le dépôt dans /opt/mon-matin puis relance." >&2; exit 1 ;;
  esac
  APP="$ICI"
  echo "Clone utilisé : $APP"
elif [ -n "$DEPOT" ]; then
  APP=/opt/mon-matin
  if [ -d "$APP/.git" ]; then git -C "$APP" pull --ff-only; else git clone "$DEPOT" "$APP"; fi
else
  echo "Lance ce script depuis un clone du dépôt, ou passe --depot URL." >&2; exit 1
fi

etape "Utilisateur et dossiers"
id "$UTILISATEUR" >/dev/null 2>&1 || useradd --system --home-dir "$DONNEES" --shell /usr/sbin/nologin "$UTILISATEUR"
install -d -o "$UTILISATEUR" -g "$UTILISATEUR" -m 0750 "$DONNEES"
if [ -n "$ARCHIVES" ]; then
  # Archive, audio et sauvegardes sur le HDD ; liens depuis le dossier des données.
  [ -d "$ARCHIVES" ] || { echo "$ARCHIVES introuvable : monte d'abord le HDD dans le conteneur (voir docs/DEPLOIEMENT.md)." >&2; exit 1; }
  for d in bilans audio sauvegardes; do
    install -d -o "$UTILISATEUR" -g "$UTILISATEUR" -m 0750 "$ARCHIVES/$d" || {
      echo "Impossible d'écrire dans $ARCHIVES : droits du point de montage (voir docs/DEPLOIEMENT.md, conteneur non privilégié)." >&2; exit 1; }
    [ -e "$DONNEES/$d" ] || ln -s "$ARCHIVES/$d" "$DONNEES/$d"
  done
else
  install -d -o "$UTILISATEUR" -g "$UTILISATEUR" -m 0750 "$DONNEES/bilans" "$DONNEES/audio" "$DONNEES/sauvegardes"
fi
chmod -R a+rX "$APP"

etape "Configuration /etc/mon-matin/env"
install -d -m 0750 -g "$UTILISATEUR" /etc/mon-matin
if [ ! -f /etc/mon-matin/env ]; then
  JETON=$(openssl rand -hex 32)
  cat > /etc/mon-matin/env <<EOF
# Mon matin : configuration (modifier puis : systemctl restart mon-matin)
MONMATIN_PORT=${PORT}
MONMATIN_HOTE=127.0.0.1
MONMATIN_DATA=${DONNEES}
# Logins Tailscale autorisés, séparés par des virgules (ex. ton-compte@exemple.fr). Vide = tout appareil du tailnet.
MONMATIN_LOGINS=
# Jeton des agents (routes d'ingestion du bilan). Généré à l'installation : ne pas publier.
MONMATIN_JETON_AGENTS=${JETON}
# Adresses iCal secrètes de Google Agenda (Paramètres de l'agenda > Adresse secrète au format iCal), séparées par des virgules.
MONMATIN_ICS_URLS=
EOF
  chmod 0640 /etc/mon-matin/env; chgrp "$UTILISATEUR" /etc/mon-matin/env
  echo "Créée (jeton des agents généré)."
else
  echo "Existe déjà : conservée."
fi

etape "Service systemd"
sed -e "s#@APP@#${APP}#g" -e "s#@DONNEES@#${DONNEES}${ARCHIVES:+ ${ARCHIVES}}#g" -e "s#@UTILISATEUR@#${UTILISATEUR}#g" \
  "$APP/deploy/mon-matin.service" > /etc/systemd/system/mon-matin.service
sed -e "s#@APP@#${APP}#g" -e "s#@DONNEES@#${DONNEES}#g" -e "s#@UTILISATEUR@#${UTILISATEUR}#g" \
  "$APP/deploy/mon-matin-sauvegarde.service" > /etc/systemd/system/mon-matin-sauvegarde.service
cp "$APP/deploy/mon-matin-sauvegarde.timer" /etc/systemd/system/
systemctl daemon-reload

if [ "$DEMO" -eq 1 ]; then
  etape "Données de démonstration"
  ( cd "$APP" && set -a && . /etc/mon-matin/env && set +a && \
    runuser -u "$UTILISATEUR" -- env MONMATIN_DATA="$DONNEES" node --disable-warning=ExperimentalWarning server/seed.js --force )
fi

systemctl enable --now mon-matin.service mon-matin-sauvegarde.timer
sleep 2
if curl -fsS "http://127.0.0.1:${PORT}/api/sante" >/dev/null; then echo "Service en marche."; else
  attention "Le service ne répond pas : journalctl -u mon-matin -n 50"; fi

if [ "$TAILSCALE" -eq 1 ]; then
  etape "Tailscale"
  if [ ! -c /dev/net/tun ]; then
    attention "/dev/net/tun absent : sur l'hôte Proxmox, ajoute à /etc/pve/lxc/<ID>.conf :"
    echo "    lxc.cgroup2.devices.allow: c 10:200 rwm"
    echo "    lxc.mount.entry: /dev/net/tun dev/net/tun none bind,create=file"
    echo "  puis redémarre le conteneur et relance ce script."
  else
    command -v tailscale >/dev/null || curl -fsSL https://tailscale.com/install.sh | sh
    systemctl enable --now tailscaled
    # Même compte que le reste du homelab : le conteneur apparaît comme un nouvel appareil « mon-matin ».
    if ! tailscale status >/dev/null 2>&1; then
      if [ -n "${TS_AUTHKEY:-}" ]; then tailscale up --authkey "$TS_AUTHKEY" --hostname mon-matin
      else tailscale up --hostname mon-matin; fi
    fi
    # HTTPS automatique sur https://mon-matin.<tailnet>.ts.net (MagicDNS + certificats HTTPS activés dans la console Tailscale).
    tailscale serve --bg "http://127.0.0.1:${PORT}" || attention "tailscale serve a échoué : active HTTPS dans la console Tailscale (DNS > HTTPS Certificates)."
    tailscale serve status || true
  fi
fi

etape "Terminé"
echo "Données     : $DONNEES"
echo "Config      : /etc/mon-matin/env"
echo "Journaux    : journalctl -u mon-matin -f"
echo "Mise à jour : bash $APP/deploy/update.sh"
echo "Sur l'iPhone : Tailscale connecté, ouvre l'adresse https://…ts.net ci-dessus dans Safari > Partager > Sur l'écran d'accueil."
