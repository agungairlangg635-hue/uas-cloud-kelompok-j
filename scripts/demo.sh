#!/usr/bin/env bash
# =====================================================================
#  Demo terpandu untuk VIDEO UAS (6–8 menit) — Kelompok J
#  Jalankan: ./scripts/demo.sh   lalu tekan Enter di tiap jeda.
#    SKIP_CICD=1 ./scripts/demo.sh  -> bagian 0–4 saja (laptop tanpa Jenkins)
#    ONLY_CICD=1 ./scripts/demo.sh  -> bagian 5 (CI/CD) saja, di laptop Jenkins
#    AUTO=1 ./scripts/demo.sh       -> tanpa tekan Enter (UI pakai mode ?demo=1)
# =====================================================================
set -uo pipefail
cd "$(dirname "$0")/.."
source scripts/common.sh
JENKINS_JOB_URL="${JENKINS_JOB_URL:-http://localhost:8080/job/uas-cloud-kelompok-j/}"

B=$'\033[1m'; C=$'\033[1;36m'; Y=$'\033[1;33m'; G=$'\033[1;32m'; N=$'\033[0m'
banner() {
  clear
  printf "\n${C}══════════════════════════════════════════════════════════════════${N}\n"
  printf "${C}  %s${N}\n" "$1"
  printf "${C}══════════════════════════════════════════════════════════════════${N}\n\n"
}
say()   { printf "${Y}▶ %s${N}\n" "$*"; }
show()  { printf "\n${B}\$ %s${N}\n" "$*"; }
pause() {
  if [ "${AUTO:-0}" = "1" ]; then sleep "${2:-6}"; return; fi
  printf "\n${G}⏎  Tekan Enter untuk %s${N} " "${1:-lanjut}"; read -r _
}
start_pause() {
  if [ "${AUTO:-0}" = "1" ]; then
    if [ -n "${RECORD_FILE:-}" ]; then
      screencapture -v -V "${RECORD_MAX:-720}" "$RECORD_FILE" </dev/null &
      REC_PID=$!; REC_START=$(date +%s); sleep 2
    fi
    for i in $(seq "${AUTO_START_DELAY:-5}" -1 1); do printf "\r${G}Demo dimulai dalam %2d detik...${N}" "$i"; sleep 1; done; echo; return
  fi
  printf "\n${G}⏎  Tekan Enter untuk %s${N} " "$1"; read -r _
}
front_terminal() { osascript -e 'tell application "Terminal" to activate' >/dev/null 2>&1 || true; }

# ---------- persiapan (sebelum rekaman dimulai) ----------
echo "Menyiapkan 3 replika backend..."
docker compose up -d --build --scale backend=3 >/dev/null 2>&1
wait_for_backends 3 || exit 1
mkdir -p results/demo && chmod 777 results/demo 2>/dev/null || true
rm -f .demo-selesai video-demo/rekaman.done video-demo/durasi-demo.txt; date > .demo-running
start_pause "MULAI demo (nyalakan perekam layar dulu)"

if [ "${ONLY_CICD:-0}" != "1" ]; then
# ---------- 0. Pembuka ----------
banner "UAS Cloud Computing & Containerization — Kelompok J
  Topik #9: Rekrutmen & Seleksi Panitia Kampus"
show "docker compose ps"; docker compose ps
show "docker network inspect app-net (anggota jaringan)"
docker network inspect app-net --format '{{range .Containers}}{{.Name}}  {{end}}'; echo
show "docker volume ls --filter name=event-recruitment-data"
docker volume ls --filter name=event-recruitment-data
pause "ke bagian 1"

# ---------- 1. CRUD & workflow UI ----------
banner "1/5 · Demo CRUD & Workflow di UI"
if [ "${AUTO:-0}" = "1" ]; then
  show "open ${APP_URL}/?demo=1   (demo UI berjalan otomatis)"; sleep 2; open "${APP_URL}/?demo=1"
  sleep 75; front_terminal
else
show "open ${APP_URL}"; open "${APP_URL}"
say "Form Pendaftaran → klik Kirim saat kosong (validasi 400), lalu isi data → 201"
say "Seleksi Kandidat → Nilai (wawancara & portofolio) → status Dinilai"
say "Klik Lulus → status Lulus · klik Detail → riwayat status + container berbeda"
say "Divisi & Kuota → kuota terisi · hapus satu kandidat (DELETE)"
pause "setelah demo UI selesai"
fi

# ---------- 2. Load balancer ----------
banner "2/5 · Distribusi Beban Nginx Round Robin (X-Handled-By)"
show "./scripts/lb_check.sh 9"; ./scripts/lb_check.sh 9
show "docker compose logs nginx | grep handled_by"
docker compose logs --no-log-prefix --tail=6 nginx 2>/dev/null | grep handled_by || true
say "Di UI: buka tab 'Uji Load Balancer' → Jalankan Uji (30 request terbagi rata)"
pause "ke bagian 3"

# ---------- 3. k6 saat scale-out ----------
banner "3/5 · Stress Test Grafana k6 — 1 replika vs 3 replika"
say "Skenario A: hanya 1 replika backend"
show "docker compose up -d --scale backend=1"
docker compose up -d --scale backend=1; wait_for_backends 1
show "REPLICAS=1 docker compose --profile test run --rm k6"
REPLICAS=1 docker compose --profile test run --rm -e QUICK=1 -e RESULTS_DIR=/results/demo k6 || true

say "Scale-out: 1 → 3 replika"
show "docker compose up -d --scale backend=3"
docker compose up -d --scale backend=3; wait_for_backends 3
docker ps --filter "label=com.docker.compose.service=backend" --format "  {{.Names}}  {{.Status}}"
show "REPLICAS=3 docker compose --profile test run --rm k6"
REPLICAS=3 docker compose --profile test run --rm -e QUICK=1 -e RESULTS_DIR=/results/demo k6 || true

python3 - <<'PY' 2>/dev/null || true
import json
try:
    a = json.load(open("results/demo/k6_replicas_1.json")); b = json.load(open("results/demo/k6_replicas_3.json"))
except Exception:
    raise SystemExit
print("\n  PERBANDINGAN (demo singkat)        1 replika     3 replika")
print(f"  Throughput (req/s)            {a['throughput_rps']:>12} {b['throughput_rps']:>13}")
print(f"  Latency p(95) (ms)            {a['latency_p95_ms']:>12} {b['latency_p95_ms']:>13}")
print(f"  Error rate (%)                {a['error_rate_pct']:>12} {b['error_rate_pct']:>13}")
print("  Hasil run penuh (2m20s, 1/2/3 replika) ada di tabel README bagian 7.")
PY
pause "ke bagian 4"

# ---------- 4. Data immunity ----------
banner "4/5 · Uji Data Immunity (docker rm -f → data tetap utuh)"
show "./scripts/data_immunity_test.sh 3"; ./scripts/data_immunity_test.sh 3
say "Refresh UI → data kandidat tetap ada"
fi  # akhir bagian 0–4

if [ "${SKIP_CICD:-0}" != "1" ]; then
[ "${ONLY_CICD:-0}" = "1" ] || pause "ke bagian 5"
# ---------- 5. CI/CD ----------
banner "5/5 · CI/CD: git push → GitHub Webhook → Jenkins → auto-deploy"
STAMP="$(date +%H.%M)"
show "ubah subjudul header di frontend/index.html"
STAMP="$STAMP" perl -pi -e 's#(<p>Pendaftaran &amp; seleksi calon panitia per divisi)[^<]*(</p>)#$1 · Kelompok J (rilis $ENV{STAMP})$2#' frontend/index.html
git --no-pager diff frontend/index.html | sed -n '1,20p'
show "git commit & git push"
git add frontend/ scripts/demo.sh
git commit -m "feat(ui): mode demo otomatis + nama kelompok di header (demo CI/CD ${STAMP})"
git push
show "open Jenkins"; open "${JENKINS_JOB_URL}"
say "Tunjukkan build baru: 'Started by GitHub push' → 4 stage hijau → SUCCESS"
if [ "${AUTO:-0}" = "1" ]; then
  for i in $(seq 1 100); do
    curl -fsS "${APP_URL}/" 2>/dev/null | grep -q "rilis ${STAMP}" && break
    sleep 3
  done
  sleep 6
else
  pause "SETELAH build Jenkins SUCCESS"
fi
show "curl ${APP_URL}/ | grep Kelompok J"
curl -fsS "${APP_URL}/" | grep -o 'Kelompok J[^<]*' || true
open "${APP_URL}"
say "Refresh UI → subjudul header berubah = hasil deploy otomatis Jenkins"
pause "menutup demo" 10
front_terminal
fi  # akhir bagian 5

banner "Terima kasih — Kelompok J
  Repo: https://github.com/agungairlangg635-hue/uas-cloud-kelompok-j"
sleep 5
if [ -n "${REC_START:-}" ]; then
  echo $(( $(date +%s) - REC_START + 1 )) > video-demo/durasi-demo.txt
fi
rm -f .demo-running; date > .demo-selesai
if [ -n "${REC_PID:-}" ]; then
  printf "\n(Rekaman layar sedang ditutup otomatis — biarkan jendela ini.)\n"
  wait "$REC_PID"
  date > video-demo/rekaman.done
fi
