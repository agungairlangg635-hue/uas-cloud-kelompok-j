#!/usr/bin/env bash
# Fungsi bantu bersama untuk skrip demo.
PROJECT="panitia-recruitment"
APP_URL="${APP_URL:-http://localhost:${APP_PORT:-8081}}"

healthy_backends() {
  docker ps -q \
    --filter "label=com.docker.compose.project=${PROJECT}" \
    --filter "label=com.docker.compose.service=backend" \
    --filter "health=healthy" | wc -l | tr -d ' '
}

wait_for_backends() {   # wait_for_backends <jumlah> [timeout detik]
  local want="$1" timeout="${2:-90}" waited=0
  printf "Menunggu %s replika backend healthy" "$want"
  until [ "$(healthy_backends)" -ge "$want" ]; do
    sleep 2; waited=$((waited + 2)); printf "."
    if [ "$waited" -ge "$timeout" ]; then echo " TIMEOUT"; return 1; fi
  done
  echo " OK"
  # beri waktu Nginx me-resolve ulang DNS (resolver valid=5s)
  sleep 7
  until curl -fsS "${APP_URL}/api/health" >/dev/null 2>&1; do sleep 1; done
}
