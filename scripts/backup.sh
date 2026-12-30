#!/usr/bin/env bash
# Sauvegarde vérifiée de la base. Usage : scripts/backup.sh [dossier]   (défaut : ./backups)
# Sur le VPS : à lancer depuis le dossier de docker-compose.yml. Hors Docker : définir DATABASE_URL.
# Le fichier contient toutes les données : à copier ensuite, chiffré, hors du serveur.
set -euo pipefail
umask 077
dir="${1:-backups}"; keep="${BACKUP_KEEP:-14}"
mkdir -p "$dir"
file="$dir/nmarket-$(date +%Y%m%d-%H%M%S).dump"
trap 'rm -f "$file.partiel"' EXIT
if [ -n "${DATABASE_URL:-}" ]; then
  pg_dump --format=custom --no-owner "$DATABASE_URL" > "$file.partiel"
  pg_restore --list "$file.partiel" > /dev/null
else
  docker compose exec -T db sh -c 'pg_dump --format=custom --no-owner -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$file.partiel"
  docker compose exec -T db pg_restore --list < "$file.partiel" > /dev/null
fi
mv "$file.partiel" "$file"
# Conserve les N dernières sauvegardes produites par ce script (BACKUP_KEEP, 14 par défaut).
find "$dir" -maxdepth 1 -name 'nmarket-*.dump' | sort -r | tail -n +"$((keep + 1))" | xargs -r rm --
echo "Sauvegarde lisible : $file ($(du -h "$file" | cut -f1))"
