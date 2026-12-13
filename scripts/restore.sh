#!/usr/bin/env bash
# Restauration : scripts/restore.sh <fichier.dump>  — ATTENTION : remplace le contenu de la base cible.
set -euo pipefail
[ $# -eq 1 ] || { echo "Usage: $0 <fichier.dump>"; exit 1; }
read -r -p "Restaurer $1 dans la base cible (écrasement) ? taper OUI : " ok
[ "$ok" = "OUI" ] || exit 1
pg_restore --clean --if-exists --no-owner --dbname "$DATABASE_URL" "$1"
echo "Restauration terminée. Relancer l'application (le durcissement RLS est réappliqué au démarrage)."
