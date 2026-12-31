#!/usr/bin/env bash
# Installe N-Market Manager directement sur le serveur, sans GitHub.
#   bash n-market-installer.sh
# 1. construit la nouvelle version pendant que l'ancienne fonctionne ; 2. sauvegarde la base ;
# 3. essaie la mise à niveau sur une copie de vos données ; 4. bascule ; 5. revient seul en arrière en cas d'échec.
set -Eeuo pipefail
umask 077
dir="${NMARKET_DIR:-/docker/n-market-manager}"
stamp="$(date +%Y%m%d-%H%M%S)"; image="n-market-manager:local-$stamp"
self="$(readlink -f "$0")"; work="$(mktemp -d /var/tmp/nmarket.XXXXXX)"
trial="nmarket_essai_$$"; switched=0; stopped=0
say() { printf '\n== %s\n' "$*"; }
dc() { docker compose --project-directory "$dir" -f "$compose" "$@" < /dev/null; }
sql() { docker exec "$db" sh -c 'psql -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$1" -c "$2"' sh "$1" "$2"; }
dump() { docker exec "$db" sh -c 'pg_dump --format=custom --no-owner -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$1.partiel"; docker exec -i "$db" pg_restore --list < "$1.partiel" > /dev/null; mv "$1.partiel" "$1"; }
load() { docker exec -i "$db" sh -c 'pg_restore --exit-on-error --single-transaction --no-owner -U "$POSTGRES_USER" --dbname "$1"' sh "$1" < "$2"; }
count="select 'entreprises=' || (select count(*) from tenants) || ' utilisateurs=' || (select count(*) from users) || ' produits=' || (select count(*) from products) || ' clients=' || (select count(*) from customers) || ' ventes=' || (select count(*) from sales) || ' mouvements=' || (select count(*) from stock_movements) || ' ecritures=' || (select count(*) from journal_entries) || ' debits=' || (select coalesce(sum(debit), 0) from journal_lines)"

cleanup() {
  code=$?; trap - EXIT ERR INT TERM; set +e
  if [ $code -ne 0 ]; then
    echo; echo "ÉCHEC (code $code)."
    if [ $switched = 1 ]; then
      echo "Retour à la version précédente..."
      dc stop app; cp -p "$saved" "$compose"
      if sql template1 "create database ${trial}_r" && load "${trial}_r" "$final"; then
        sql template1 "select pg_terminate_backend(pid) from pg_stat_activity where datname = '$name'" > /dev/null
        sql template1 "alter database \"$name\" rename to \"${name}_echec_${stamp//-/_}\"" && sql template1 "alter database \"${trial}_r\" rename to \"$name\""
      else echo "La base n'a pas pu être restaurée automatiquement : utilisez $final"; fi
      dc up -d --no-deps app
      echo "Version précédente relancée. Données : $(sql "$name" "$count")"
    elif [ $stopped = 1 ]; then dc start app; echo "Version précédente relancée, données inchangées."
    else echo "Rien n'a été modifié : la version précédente fonctionne toujours."; fi
  fi
  [ -n "${db:-}" ] && sql template1 "drop database if exists $trial" 2> /dev/null
  rm -rf "$work"; exit $code
}
trap cleanup EXIT; trap 'exit 130' INT TERM

say "Vérifications"
command -v docker > /dev/null || { echo "Docker est introuvable : lancez ce script sur le serveur."; exit 1; }
compose=""; for f in docker-compose.yml docker-compose.yaml compose.yml compose.yaml; do [ -f "$dir/$f" ] && { compose="$dir/$f"; break; }; done
[ -n "$compose" ] || { echo "Aucun projet dans $dir (indiquez NMARKET_DIR=/chemin)."; exit 1; }
[ "$(grep -cE '^[[:space:]]+image:.*n-market-manager' "$compose")" = 1 ] || { echo "Ligne de l'image introuvable ou en double dans $compose."; exit 1; }
db="$(dc ps -q db)"; app="$(dc ps -q app)"
[ -n "$db" ] && [ -n "$app" ] || { echo "Les services db et app doivent être démarrés."; exit 1; }
name="$(docker exec "$db" printenv POSTGRES_DB)"
free_mb="$(df -Pm /var/lib/docker | awk 'NR==2 {print $4}')"; [ "$free_mb" -ge "${NMARKET_MIN_MB:-5000}" ] || { echo "Espace disque insuffisant : $free_mb Mo libres, 5000 nécessaires."; exit 1; }
before="$(sql "$name" "$count")"; echo "Données actuelles : $before"

say "Construction de la nouvelle version (plusieurs minutes, le site reste ouvert)"
sed '1,/^__ARCHIVE__$/d' "$self" | base64 -d | tar -xz -C "$work"
# shellcheck disable=SC2086
docker build ${NMARKET_BUILD_ARGS:-} -t "$image" "$work" > "$work.log" 2>&1 || { tail -30 "$work.log"; exit 1; }
rm -f "$work.log"

say "Sauvegarde et essai sur une copie de vos données"
mkdir -p "$dir/backups"; first="$dir/backups/nmarket-$stamp-avant.dump"; dump "$first"; echo "Sauvegarde : $first"
sql template1 "create database $trial"; load "$trial" "$first"
url="$(docker exec "$app" printenv DATABASE_URL)"
net="$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}' "$db" | head -1)"
base="${url%%\?*}"; export DATABASE_URL="${base%/*}/$trial"
docker run --rm --network "$net" -e DATABASE_URL "$image" ./node_modules/.bin/tsx scripts/migrate.ts
unset DATABASE_URL
[ "$(sql "$trial" "$count")" = "$(sql "$name" "$count")" ] || { echo "La copie mise à niveau n'a pas les mêmes données : arrêt."; exit 1; }
echo "Essai réussi : mêmes données avant et après."

say "Bascule (coupure d'environ une minute)"
dc stop app; stopped=1
final="$dir/backups/nmarket-$stamp-bascule.dump"; dump "$final"; before="$(sql "$name" "$count")"
saved="$dir/backups/docker-compose-$stamp.yml"; cp -p "$compose" "$saved"
sed -i -E "s#^([[:space:]]+)image:.*n-market-manager.*#\1image: $image\n\1pull_policy: never#" "$compose"
switched=1; dc config -q; dc up -d --no-deps app
probe='const get=(p)=>fetch("http://127.0.0.1:"+(process.env.PORT||3000)+p);Promise.all([get("/api/health"),get("/login")]).then((r)=>process.exit(r.every((x)=>x.ok)?0:1)).catch(()=>process.exit(1))'
ready=0; for _ in $(seq 60); do dc exec -T app node -e "$probe" > /dev/null 2>&1 && { ready=1; break; }; sleep 2; done
[ $ready = 1 ] || { dc logs --tail=40 app; exit 1; }
[ "${NMARKET_TEST_FAIL:-0}" = 0 ] || { echo "Échec simulé."; exit 1; }
after="$(sql "$name" "$count")"; [ "$after" = "$before" ] || { echo "Données différentes après la mise à niveau : $after"; exit 1; }
[ "$(sql "$name" "select count(*) from information_schema.columns where table_name = 'tenants' and column_name = 'operational_config'")" = 1 ]
switched=0; stopped=0

say "Sauvegarde automatique"
mkdir -p "$dir/scripts"; cp "$work/scripts/backup.sh" "$work/scripts/restore.sh" "$dir/scripts/"; chmod 700 "$dir"/scripts/*.sh
if [ -d /etc/cron.d ] && command -v crond > /dev/null; then
  echo "30 2 * * * root cd $dir && scripts/backup.sh >> backups/journal.log 2>&1" > /etc/cron.d/n-market-backup; chmod 644 /etc/cron.d/n-market-backup
  echo "Une sauvegarde sera faite chaque nuit à 2 h 30 dans $dir/backups (14 conservées)."
elif [ -d /etc/systemd/system ] && systemctl is-system-running > /dev/null 2>&1 || [ -d /run/systemd/system ]; then
  printf '[Unit]\nDescription=Sauvegarde N-Market Manager\n[Service]\nType=oneshot\nWorkingDirectory=%s\nExecStart=/bin/bash scripts/backup.sh\n' "$dir" > /etc/systemd/system/n-market-backup.service
  printf '[Unit]\nDescription=Sauvegarde N-Market Manager chaque nuit\n[Timer]\nOnCalendar=*-*-* 02:30:00\nPersistent=true\n[Install]\nWantedBy=timers.target\n' > /etc/systemd/system/n-market-backup.timer
  systemctl daemon-reload && systemctl enable --now n-market-backup.timer
  echo "Une sauvegarde sera faite chaque nuit à 2 h 30 dans $dir/backups (14 conservées)."
else echo "Pas de planificateur trouvé : lancez vous-même $dir/scripts/backup.sh."; fi

say "INSTALLATION RÉUSSIE"
echo "Données : $after"; echo "Version : $image"
echo "Pour revenir en arrière : cp $saved $compose, puis scripts/restore.sh $final, puis docker compose up -d app"
exit 0
__ARCHIVE__
