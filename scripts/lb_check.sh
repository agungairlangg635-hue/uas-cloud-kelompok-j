#!/usr/bin/env bash
# Bukti Nginx Round Robin: kirim N request dan hitung header X-Handled-By.
# Pemakaian: ./scripts/lb_check.sh [jumlah_request]
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/common.sh
N="${1:-12}"

echo "Mengirim ${N} request ke ${APP_URL}/api/health"
echo "-------------------------------------------------------------"
tmp="$(mktemp)"
for i in $(seq 1 "$N"); do
  hdr="$(curl -fsS -D - -o /dev/null "${APP_URL}/api/health?i=${i}")"
  id="$(printf '%s' "$hdr" | awk -F': ' 'tolower($1)=="x-handled-by"{gsub("\r","",$2); print $2}')"
  up="$(printf '%s' "$hdr" | awk -F': ' 'tolower($1)=="x-upstream-addr"{gsub("\r","",$2); print $2}')"
  printf "Request %2d -> X-Handled-By: %-14s (upstream %s)\n" "$i" "$id" "$up"
  echo "$id" >> "$tmp"
done
echo "-------------------------------------------------------------"
echo "Distribusi:"
sort "$tmp" | uniq -c | awk '{printf "  %-14s : %s request\n", $2, $1}'
echo "Container backend aktif:"
docker ps --filter "label=com.docker.compose.service=backend" --format "  {{.ID}}  {{.Names}}  {{.Status}}"
rm -f "$tmp"
