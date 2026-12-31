#!/usr/bin/env bash
# Fabrique deploy/dist/n-market-installer.sh : un seul fichier, contenant le code suivi par Git (jamais .env ni sauvegardes).
set -euo pipefail
cd "$(dirname "$0")/.."; mkdir -p deploy/dist; out=deploy/dist/n-market-installer.sh
{ cat deploy/installer.sh; git ls-files -co --exclude-standard -z -- . ':!tests' ':!docs' ':!deploy' | tar -cz --null -T - | base64; } > "$out"
bash -n deploy/installer.sh; echo "$out ($(du -h "$out" | cut -f1))"
