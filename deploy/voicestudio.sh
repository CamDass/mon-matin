#!/usr/bin/env bash
# Installe Voice Studio (synthèse vocale locale, processeur seul) sur une VM ou un conteneur Debian dédié,
# en root. Le conteneur « mon-matin » l'appelle ensuite par le réseau (MONMATIN_VOIX_URL / MONMATIN_VOIX_CLE).
#
#   bash voicestudio.sh [--port 3900] [--ecoute 0.0.0.0]
#
# Conseillé : VM ou LXC Debian 12/13 à part, 4 cœurs, 8 Go de RAM, 20 Go de disque (modèles ~3 Go).
# En LXC : options « nesting » et « keyctl » activées (Docker dans le conteneur).
set -euo pipefail
PORT=3900
ECOUTE=0.0.0.0
IMAGE=ghcr.io/debpalash/voicestudio:stable
while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --ecoute) ECOUTE="$2"; shift 2 ;;
    *) echo "Option inconnue : $1" >&2; exit 2 ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "À lancer en root." >&2; exit 1; }

echo "==> Docker"
command -v docker >/dev/null || { apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io ca-certificates curl openssl >/dev/null; }
systemctl enable --now docker

echo "==> Clé de l'API"
install -d -m 0700 /etc/voicestudio
[ -f /etc/voicestudio/cle ] || openssl rand -hex 32 > /etc/voicestudio/cle
CLE=$(cat /etc/voicestudio/cle)

echo "==> Conteneur Voice Studio ($IMAGE, processeur)"
docker pull "$IMAGE"
docker rm -f voicestudio >/dev/null 2>&1 || true
docker run -d --name voicestudio --restart unless-stopped \
  -p "${ECOUTE}:${PORT}:3900" \
  -e OMNIVOICE_API_KEY="$CLE" \
  -e OMNIVOICE_DATA_DIR=/app/omnivoice_data \
  -e OMNIVOICE_ANALYTICS_DISABLED=1 \
  -v voicestudio-data:/app/omnivoice_data \
  "$IMAGE"

echo "==> Attente du démarrage (premier lancement : téléchargement des modèles, plusieurs minutes)"
for _ in $(seq 1 120); do
  curl -fsS "http://127.0.0.1:${PORT}/health" 2>/dev/null | grep -q '"ok"' && break
  sleep 5
done
curl -fsS "http://127.0.0.1:${PORT}/health" || echo "(pas encore prêt : docker logs -f voicestudio)"

cat <<EOF

Voice Studio écoute sur le port ${PORT}.
À mettre dans /etc/mon-matin/env du conteneur mon-matin :
  MONMATIN_VOIX_URL=http://<adresse de cette machine>:${PORT}
  MONMATIN_VOIX_CLE=${CLE}

Licence du modèle (à faire par toi, une fois) : le modèle OmniVoice est sous licence non commerciale.
Lis-la puis accepte-la dans l'interface (http://<cette machine>:${PORT} → Model Catalogue),
ou en ligne de commande, une fois par modèle demandé par le message « model_licence_required » :
  curl -s -H "Authorization: Bearer ${CLE}" http://127.0.0.1:${PORT}/models/licenses/acceptance/k2-fsa/OmniVoice
  # puis, avec l'empreinte (« fingerprint ») affichée :
  curl -s -X POST -H "Authorization: Bearer ${CLE}" -H "Content-Type: application/json" \\
    -d '{"repo_id":"k2-fsa/OmniVoice","fingerprint":"v2:…","accepted":true}' http://127.0.0.1:${PORT}/models/licenses/accept
EOF
