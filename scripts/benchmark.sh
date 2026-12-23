#!/usr/bin/env bash
# Benchmark k6 otomatis: 1 replika vs 2 replika vs 3 replika.
# Hasil JSON di results/, tabel Markdown di results/benchmark_table.md
# Pemakaian: ./scripts/benchmark.sh [daftar_replika]   contoh: ./scripts/benchmark.sh "1 3"
set -uo pipefail
cd "$(dirname "$0")/.."
source scripts/common.sh
LIST="${1:-1 2 3}"
mkdir -p results && chmod 777 results 2>/dev/null || true

for N in $LIST; do
  printf "\n\033[1;34m################  %s REPLIKA BACKEND  ################\033[0m\n" "$N"
  docker compose up -d --scale backend="$N"
  wait_for_backends "$N" || exit 1
  docker ps --filter "label=com.docker.compose.service=backend" --format "  {{.ID}}  {{.Names}}  {{.Status}}"
  # k6 keluar dengan kode 99 jika threshold gagal — tetap lanjut ke skenario berikutnya
  REPLICAS="$N" docker compose --profile test run --rm k6 || true
  sleep 5
done

if command -v python3 >/dev/null 2>&1; then
  python3 scripts/make_table.py | tee results/benchmark_table.md
else
  echo "python3 tidak ada — lihat file results/k6_replicas_*.json"
fi
