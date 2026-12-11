#!/usr/bin/env bash
# Lancé en root par mon-matin-maj.service quand l'appli dépose maj.demande (bouton « Mise à jour »).
# Exécute update.sh et écrit maj.etat (JSON) et maj.log, que l'appli lit.
set -uo pipefail
APP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UTILISATEUR="${UTILISATEUR:-monmatin}"
. /etc/mon-matin/env
DONNEES="${MONMATIN_DATA:-/var/lib/mon-matin}"
ETAT="$DONNEES/maj.etat"
LOG="$DONNEES/maj.log"

# D'abord la demande, sinon l'unité .path relancerait la mise à jour en boucle.
rm -f "$DONNEES/maj.demande"

DEBUT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
AVANT=$(git -C "$APP" rev-parse --short HEAD 2>/dev/null || echo "")

ecrire_etat() { # etat [fin version_apres]
  local fin="" apres=""
  [ -n "${2:-}" ] && fin=",\"fin\":\"$2\""
  [ -n "${3:-}" ] && apres=",\"version_apres\":\"$3\""
  printf '{"etat":"%s","debut":"%s"%s,"version_avant":"%s"%s}\n' "$1" "$DEBUT" "$fin" "$AVANT" "$apres" > "$ETAT"
}
droits() { chown "$UTILISATEUR":"$UTILISATEUR" "$ETAT" "$LOG" 2>/dev/null || true; chmod 640 "$ETAT" "$LOG"; }

ecrire_etat en_cours
: > "$LOG"
droits

bash "$APP/deploy/update.sh" > "$LOG" 2>&1
CODE=$?

if [ "$CODE" -eq 0 ] && grep -q "Déjà à jour" "$LOG"; then ETATFINAL=deja_a_jour
elif [ "$CODE" -eq 0 ]; then ETATFINAL=ok
else ETATFINAL=echec; fi

APRES=$(git -C "$APP" rev-parse --short HEAD 2>/dev/null || echo "")
ecrire_etat "$ETATFINAL" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$APRES"
droits
exit 0
