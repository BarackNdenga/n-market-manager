#!/usr/bin/env bash
# Restauration d'une sauvegarde créée par scripts/backup.sh.
#   scripts/restore.sh --essai <fichier.dump>   restaure dans une base temporaire, compte les données, puis la supprime
#   scripts/restore.sh <fichier.dump>           REMPLACE le contenu de la base de l'application (confirmation demandée)
# Sur le VPS : depuis le dossier de docker-compose.yml. Hors Docker : définir DATABASE_URL.
set -euo pipefail
trial=0; [ "${1:-}" = "--essai" ] && { trial=1; shift; }
[ $# -eq 1 ] && [ -f "$1" ] || { echo "Usage : $0 [--essai] <fichier.dump>"; exit 1; }
file="$1"; tmp="nmarket_essai_$$"
if [ -n "${DATABASE_URL:-}" ]; then
  main="$DATABASE_URL"; other="${DATABASE_URL%/*}/$tmp"
  sql() { psql -v ON_ERROR_STOP=1 -qAt -d "$1" -c "$2"; }
  load() { pg_restore --exit-on-error --single-transaction --no-owner "${@:2}" --dbname "$1" < "$file"; }
else
  main="$(docker compose exec -T db printenv POSTGRES_DB)"; other="$tmp"
  sql() { docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$1" -c "$2"' sh "$1" "$2"; }
  load() { docker compose exec -T db sh -c 'db="$1"; shift; exec pg_restore --exit-on-error --single-transaction --no-owner -U "$POSTGRES_USER" "$@" --dbname "$db"' sh "$@" < "$file"; }
fi
count="select 'entreprises=' || (select count(*) from tenants) || ' utilisateurs=' || (select count(*) from users) || ' ventes=' || (select count(*) from sales) || ' mouvements=' || (select count(*) from stock_movements) || ' ecritures=' || (select count(*) from journal_entries) || ' desequilibre=' || (select coalesce(sum(debit - credit), 0) from journal_lines)"
if [ "$trial" = 1 ]; then
  sql "$main" "create database $tmp"
  trap 'sql "$main" "drop database if exists $tmp"' EXIT
  load "$other"
  echo "Sauvegarde : $(sql "$other" "$count")"
  echo "Base actuelle : $(sql "$main" "$count")"
  echo "Essai réussi : la base de l'application n'a pas été modifiée."
  exit 0
fi
echo "Base visée : $(sql "$main" "$count")"
read -r -p "Remplacer son contenu par $file ? Les données saisies depuis seront perdues. Taper OUI : " ok
[ "$ok" = "OUI" ] || { echo "Abandon : rien n'a été modifié."; exit 1; }
load "$main" --clean --if-exists
echo "Restaurée : $(sql "$main" "$count")"
echo "Redémarrez l'application (docker compose restart app) : les règles de sécurité sont réappliquées au démarrage."
