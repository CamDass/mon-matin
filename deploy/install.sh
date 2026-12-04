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
#   --config FICHIER  fichier de configuration préparé sur ton PC (modèle : deploy/env.example),
#                   copié en /etc/mon-matin/env s'il n'existe pas encore (jeton des agents généré s'il est vide)
#   --sans-claude   n'installe pas Claude Code (pas de bilan du matin automatique)
#   --notion-parent URL  page Notion où créer les pages manquantes (partagée avec l'intégration)
# Variable facultative : TS_AUTHKEY (clé d'authentification Tailscale, sinon connexion par lien).
set -euo pipefail

DEPOT=""
DONNEES="/var/lib/mon-matin"
ARCHIVES=""
DEMO=0
TAILSCALE=1
CONFIG=""
CLAUDE=1
NOTION_PARENT=""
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
    --config) CONFIG="$(readlink -f "$2")"; shift 2 ;;
    --sans-claude) CLAUDE=0; shift ;;
    --notion-parent) NOTION_PARENT="$2"; shift 2 ;;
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
apt-get install -y -qq ca-certificates curl gnupg git sqlite3 tzdata openssl ffmpeg >/dev/null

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
  if [ -n "$CONFIG" ]; then
    [ -f "$CONFIG" ] || { echo "$CONFIG introuvable." >&2; exit 1; }
    cp "$CONFIG" /etc/mon-matin/env
    echo "Copiée depuis $CONFIG."
  else
    cp "$APP/deploy/env.example" /etc/mon-matin/env
    echo "Créée depuis deploy/env.example : tout y est facultatif : Notion, Claude et le reste se règlent dans l'appli."
  fi
  # Valeurs propres à ce serveur.
  sed -i -e "s#^MONMATIN_PORT=.*#MONMATIN_PORT=${PORT}#" -e "s#^MONMATIN_DATA=.*#MONMATIN_DATA=${DONNEES}#" /etc/mon-matin/env
  if ! grep -q '^MONMATIN_JETON_AGENTS=.\+' /etc/mon-matin/env; then
    JETON=$(openssl rand -hex 32)
    if grep -q '^MONMATIN_JETON_AGENTS=' /etc/mon-matin/env; then
      sed -i "s#^MONMATIN_JETON_AGENTS=.*#MONMATIN_JETON_AGENTS=${JETON}#" /etc/mon-matin/env
    else
      echo "MONMATIN_JETON_AGENTS=${JETON}" >> /etc/mon-matin/env
    fi
    echo "Jeton des agents généré."
  fi
  chmod 0640 /etc/mon-matin/env; chgrp "$UTILISATEUR" /etc/mon-matin/env
else
  echo "Existe déjà : conservée."
fi
if [ "$CLAUDE" -eq 1 ]; then
  etape "Claude Code (agents du bilan du matin)"
  if command -v claude >/dev/null; then echo "Déjà installé : $(claude --version 2>/dev/null | head -1)";
  else npm install -g --silent @anthropic-ai/claude-code && echo "Installé : $(claude --version | head -1)"; fi
  echo "La connexion à ton abonnement Claude se fait dans l'appli (écran d'arrivée), sans clé d'API."
fi

etape "Notion (pages Objectifs, Emploi du temps, Mémoire)"
if grep -q '^MONMATIN_NOTION_TOKEN=.\+' /etc/mon-matin/env; then
  # Vérifie les pages configurées, reprend celles du même nom, crée les autres (sous MONMATIN_NOTION_PARENT ou au choix).
  node "$APP/deploy/notion-init.mjs" --env /etc/mon-matin/env ${NOTION_PARENT:+--parent "$NOTION_PARENT"}     || attention "Notion pas entièrement branché : corrige puis relance « node $APP/deploy/notion-init.mjs --env /etc/mon-matin/env »."
else
  echo "Pas de jeton Notion dans la configuration : tu pourras le coller dans l'appli (écran d'arrivée)."
fi

etape "Services systemd"
UTILISATEUR="$UTILISATEUR" bash "$APP/deploy/services.sh"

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
echo "Ouvre l'appli dans ton navigateur pour finir l'installation : l'écran d'arrivée te guide (Notion, connexion à Claude, À propos de toi)."
echo "Données     : $DONNEES"
echo "Config      : /etc/mon-matin/env"
echo "Journaux    : journalctl -u mon-matin -f"
echo "Mise à jour : bash $APP/deploy/update.sh"
echo "Bilan       : lancé par l'appli chaque jour à l'heure réglée dans Réglages (5 h par défaut) ; suivi dans l'appli"
echo "Sur l'iPhone : Tailscale connecté, ouvre l'adresse https://…ts.net ci-dessus dans Safari > Partager > Sur l'écran d'accueil."
