#!/usr/bin/env bash
# Uji Data Immunity: data tetap utuh walau semua kontainer backend di-`docker rm -f`.
# Pemakaian: ./scripts/data_immunity_test.sh [jumlah_replika_setelah_rebuild]
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/common.sh
REPLICAS="${1:-2}"
NIM="77$(date +%s | tail -c 9)"

step() { printf "\n\033[1;34m==> %s\033[0m\n" "$*"; }

step "1. Buat data uji (POST /api/register, NIM ${NIM})"
resp="$(curl -fsS -X POST "${APP_URL}/api/register" -H 'Content-Type: application/json' -d "{
  \"name\": \"Uji Data Immunity\", \"nim\": \"${NIM}\",
  \"email\": \"immunity@student.example.ac.id\", \"division_id\": 1,
  \"portfolio_url\": \"https://example.com/immunity\",
  \"motivation\": \"Data ini harus tetap ada setelah docker rm -f.\" }")"
echo "$resp"
ID="$(printf '%s' "$resp" | sed -n 's/.*"data":{"id":\([0-9]*\).*/\1/p')"
BEFORE="$(curl -fsS "${APP_URL}/api/stats" | sed -n 's/.*"total":\([0-9]*\).*/\1/p')"
echo "ID kandidat uji = ${ID} | total kandidat sebelum = ${BEFORE}"

step "2. Hapus PAKSA semua kontainer backend (docker rm -f)"
docker ps --filter "label=com.docker.compose.service=backend" --format "  {{.ID}}  {{.Names}}"
docker rm -f $(docker ps -aq --filter "label=com.docker.compose.project=${PROJECT}" --filter "label=com.docker.compose.service=backend")

step "3. Named volume masih ada?"
docker volume inspect event-recruitment-data --format '  Volume {{.Name}} -> {{.Mountpoint}}'

step "4. Bangun ulang backend (${REPLICAS} replika)"
docker compose up -d --scale backend="${REPLICAS}"
wait_for_backends "${REPLICAS}"

step "5. Verifikasi data"
AFTER="$(curl -fsS "${APP_URL}/api/stats" | sed -n 's/.*"total":\([0-9]*\).*/\1/p')"
curl -fsS "${APP_URL}/api/candidates/${ID}" | head -c 400; echo
echo "Total kandidat sebelum = ${BEFORE} | sesudah = ${AFTER}"
if [ "$BEFORE" = "$AFTER" ] && curl -fsS -o /dev/null "${APP_URL}/api/candidates/${ID}"; then
  printf "\n\033[1;32m✔ DATA IMMUNITY TERBUKTI: data tetap utuh di volume event-recruitment-data\033[0m\n"
else
  printf "\n\033[1;31m✘ Data berubah / hilang!\033[0m\n"; exit 1
fi
