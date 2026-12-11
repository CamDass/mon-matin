#!/usr/bin/env bash
# Installe (ou réinstalle) les unités systemd de Mon matin à partir des modèles du dépôt.
# Usage (root) : bash deploy/services.sh  — appelé par install.sh et update.sh.
set -euo pipefail
APP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UTILISATEUR="${UTILISATEUR:-monmatin}"
. /etc/mon-matin/env
DONNEES="${MONMATIN_DATA:-/var/lib/mon-matin}"
# Dossiers réellement écrits (les liens vers le HDD sont suivis).
RW="$DONNEES"
for d in bilans audio sauvegardes; do
  [ -L "$DONNEES/$d" ] && RW="$RW $(readlink -f "$DONNEES/$d")"
done
for u in mon-matin.service mon-matin-sauvegarde.service mon-matin-maj.service mon-matin-maj.path; do
  sed -e "s#@APP@#${APP}#g" -e "s#@DONNEES_RW@#${RW}#g" -e "s#@DONNEES@#${DONNEES}#g" -e "s#@UTILISATEUR@#${UTILISATEUR}#g" \
    "$APP/deploy/$u" > "/etc/systemd/system/$u"
done
cp "$APP/deploy/mon-matin-sauvegarde.timer" /etc/systemd/system/
# Le bilan est maintenant planifié par l'appli elle-même : on retire l'ancien minuteur.
systemctl disable --now mon-matin-bilan.timer >/dev/null 2>&1 || true
rm -f /etc/systemd/system/mon-matin-bilan.service /etc/systemd/system/mon-matin-bilan.timer
systemctl daemon-reload
# Bouton « Mise à jour » de l'appli : l'unité .path surveille maj.demande dans le dossier des données.
systemctl enable --now mon-matin-maj.path
