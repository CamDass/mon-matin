#!/usr/bin/env bash
# Met à jour Mon matin depuis Git, lance les tests, redémarre. Revient à la version précédente si les tests échouent.
#   bash deploy/update.sh
set -euo pipefail
APP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP"
[ "$(id -u)" -eq 0 ] || { echo "À lancer en root." >&2; exit 1; }

ANCIEN=$(git rev-parse HEAD)
git pull --ff-only
NOUVEAU=$(git rev-parse HEAD)
if [ "$ANCIEN" = "$NOUVEAU" ]; then echo "Déjà à jour ($NOUVEAU)."; exit 0; fi

echo "Tests de la nouvelle version…"
if ! node --disable-warning=ExperimentalWarning --test server/test/; then
  echo "Tests en échec : retour à $ANCIEN, service inchangé." >&2
  git reset --hard "$ANCIEN"
  exit 1
fi

# Sauvegarde de la base avant redémarrage (les migrations peuvent la modifier).
. /etc/mon-matin/env
if [ -f "$MONMATIN_DATA/mon-matin.db" ]; then
  sqlite3 "$MONMATIN_DATA/mon-matin.db" ".backup '$MONMATIN_DATA/sauvegardes/avant-maj-$(date +%Y%m%d-%H%M%S).db'"
fi

# Unités systemd (retire l'ancien minuteur du bilan, désormais planifié par l'appli) et Claude Code à jour.
systemctl disable --now mon-matin-bilan.timer >/dev/null 2>&1 || true
bash "$APP/deploy/services.sh"
command -v claude >/dev/null && npm install -g --silent @anthropic-ai/claude-code@latest || true
systemctl restart mon-matin
sleep 2
curl -fsS "http://127.0.0.1:${MONMATIN_PORT:-3080}/api/sante" && echo && echo "Mis à jour : $ANCIEN → $NOUVEAU"
