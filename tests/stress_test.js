/* =====================================================================
 *  Grafana k6 — Stress & Load Test (ramp-up Virtual Users)
 *  Rekrutmen & Seleksi Panitia Kampus
 *
 *  Jalankan lewat kontainer grafana/k6 di jaringan app-net:
 *    REPLICAS=1 docker compose --profile test run --rm k6
 *    REPLICAS=3 docker compose --profile test run --rm k6
 *  (atau pakai scripts/benchmark.sh yang otomatis scale 1 -> 2 -> 3)
 *
 *  ENV:
 *    BASE_URL     default http://nginx  (nama service di app-net)
 *    REPLICAS     label jumlah replika untuk laporan (wajib diisi benar)
 *    MAX_VUS      puncak Virtual Users (default 100)
 *    WRITE_RATIO  porsi iterasi yang melakukan POST/PUT (default 0.1)
 *    THINK_TIME   jeda rata-rata antar-iterasi per VU, detik (default 0.3)
 *    QUICK=1      durasi dipersingkat (untuk latihan, bukan laporan)
 * ===================================================================== */
import http from "k6/http";
import { check, sleep, group } from "k6";

const BASE_URL = (__ENV.BASE_URL || "http://nginx").replace(/\/$/, "");
const REPLICAS = __ENV.REPLICAS || "?";
const MAX_VUS = parseInt(__ENV.MAX_VUS || "100", 10);
const WRITE_RATIO = parseFloat(__ENV.WRITE_RATIO || "0.1");
const RESULTS_DIR = __ENV.RESULTS_DIR || "/results";
const QUICK = __ENV.QUICK === "1";
const THINK_TIME = parseFloat(__ENV.THINK_TIME || "0.3"); // detik, rata-rata jeda antar-iterasi

const s = (sec) => `${QUICK ? Math.max(5, Math.round(sec / 3)) : sec}s`;
const STAGES = [
  { duration: s(20), target: Math.max(1, Math.round(MAX_VUS * 0.25)) }, // warm-up
  { duration: s(30), target: Math.round(MAX_VUS * 0.5) },               // ramp-up
  { duration: s(30), target: MAX_VUS },                                  // ramp-up ke puncak
  { duration: s(40), target: MAX_VUS },                                  // tahan di puncak
  { duration: s(20), target: 0 },                                        // ramp-down
];
const LOAD_SECONDS = STAGES.reduce((acc, st) => acc + parseInt(st.duration, 10), 0);

export const options = {
  stages: STAGES,
  // Hanya request beban (tag phase:load) yang dinilai; setup/teardown tidak ikut.
  thresholds: {
    "http_req_duration{phase:load}": ["p(95)<300"], // target p(95) < 300 ms
    "http_req_failed{phase:load}": ["rate<0.01"],   // error rate < 1%
    "http_reqs{phase:load}": ["count>0"],
    checks: ["rate>0.99"],
  },
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "max"],
  setupTimeout: "60s",
  teardownTimeout: "180s", // hapus data sintetis bisa lama saat hanya 1 replika
};

const LOAD = { tags: { phase: "load" } };
const JSON_LOAD = { headers: { "Content-Type": "application/json" }, tags: { phase: "load" } };

function hasContainer(res) {
  return !!res.headers["X-Handled-By"];
}

/* ---------------- setup: pastikan sistem siap ---------------- */
export function setup() {
  const health = http.get(`${BASE_URL}/api/health`);
  if (health.status !== 200) {
    throw new Error(`Aplikasi belum siap di ${BASE_URL} (HTTP ${health.status})`);
  }
  const divisions = http.get(`${BASE_URL}/api/divisions`).json("data").map((d) => d.id);
  const runId = Math.floor(100 + Math.random() * 899); // 3 digit, membedakan tiap run
  console.log(`Target ${BASE_URL} | label replika=${REPLICAS} | MAX_VUS=${MAX_VUS} | runId=${runId}`);
  return { divisions, runId };
}

/* ---------------- skenario utama (per Virtual User) ---------------- */
export default function (data) {
  group("baca data (read-heavy)", () => {
    const list = http.get(`${BASE_URL}/api/candidates?limit=20`, LOAD);
    check(list, {
      "GET /candidates 200": (r) => r.status === 200,
      "ada header X-Handled-By": hasContainer,
    });

    const divisionId = data.divisions[Math.floor(Math.random() * data.divisions.length)];
    const filtered = http.get(`${BASE_URL}/api/candidates?division_id=${divisionId}&limit=20`, LOAD);
    check(filtered, { "GET /candidates?division_id 200": (r) => r.status === 200 });

    const divs = http.get(`${BASE_URL}/api/divisions`, LOAD);
    check(divs, { "GET /divisions 200": (r) => r.status === 200 });

    const health = http.get(`${BASE_URL}/api/health`, LOAD);
    check(health, { "GET /health 200": (r) => r.status === 200 });
  });

  if (Math.random() < WRITE_RATIO) {
    group("pendaftaran + penilaian (write)", () => {
      // NIM 12 digit unik: 9 + runId(3) + VU(3) + ITER(5)
      const nim = `9${data.runId}${String(__VU).padStart(3, "0")}${String(__ITER % 100000).padStart(5, "0")}`;
      const divisionId = data.divisions[__ITER % data.divisions.length];
      const reg = http.post(`${BASE_URL}/api/register`, JSON.stringify({
        name: `k6 Load ${data.runId} VU${__VU}`,
        nim,
        email: `k6.${nim}@student.example.ac.id`,
        division_id: divisionId,
        portfolio_url: `https://example.com/portfolio/${nim}`,
        motivation: "Pendaftar sintetis dari skrip stress test Grafana k6.",
      }), JSON_LOAD);
      const created = check(reg, { "POST /register 201": (r) => r.status === 201 });

      if (created) {
        const id = reg.json("data.id");
        const score = http.put(`${BASE_URL}/api/candidates/${id}/score`, JSON.stringify({
          score_interview: 60 + Math.floor(Math.random() * 40),
          score_portfolio: 60 + Math.floor(Math.random() * 40),
          evaluator: "k6 bot",
        }), JSON_LOAD);
        check(score, { "PUT /candidates/{id}/score 200": (r) => r.status === 200 });
      }
    });
  }

  if (THINK_TIME > 0) sleep(THINK_TIME * (0.5 + Math.random())); // think time ±50%
}

/* ---------------- teardown: bersihkan data sintetis ---------------- */
export function teardown(data) {
  if (__ENV.CLEANUP === "0") return;
  let deleted = 0;
  for (let round = 0; round < 40; round++) {
    const res = http.get(`${BASE_URL}/api/candidates?q=${encodeURIComponent(`k6 Load ${data.runId}`)}&limit=500`);
    const items = res.status === 200 ? res.json("data.items") : [];
    if (!items.length) break;
    for (let i = 0; i < items.length; i += 50) {
      http.batch(items.slice(i, i + 50).map((c) => ["DELETE", `${BASE_URL}/api/candidates/${c.id}`]));
    }
    deleted += items.length;
  }
  console.log(`Teardown: ${deleted} kandidat sintetis dihapus`);
}

/* ---------------- ringkasan: stdout + JSON untuk tabel README ---------------- */
function metric(data, name, key) {
  const m = data.metrics[name];
  return m && m.values[key] !== undefined ? m.values[key] : null;
}

export function handleSummary(data) {
  const count = metric(data, "http_reqs{phase:load}", "count") || 0;
  const result = {
    replicas: REPLICAS,
    max_vus: MAX_VUS,
    load_duration_s: LOAD_SECONDS,
    total_requests: count,
    throughput_rps: +(count / LOAD_SECONDS).toFixed(2),
    latency_avg_ms: +(metric(data, "http_req_duration{phase:load}", "avg") || 0).toFixed(2),
    latency_med_ms: +(metric(data, "http_req_duration{phase:load}", "med") || 0).toFixed(2),
    latency_p90_ms: +(metric(data, "http_req_duration{phase:load}", "p(90)") || 0).toFixed(2),
    latency_p95_ms: +(metric(data, "http_req_duration{phase:load}", "p(95)") || 0).toFixed(2),
    latency_max_ms: +(metric(data, "http_req_duration{phase:load}", "max") || 0).toFixed(2),
    error_rate_pct: +((metric(data, "http_req_failed{phase:load}", "rate") || 0) * 100).toFixed(3),
    checks_pass_pct: +((metric(data, "checks", "rate") || 0) * 100).toFixed(2),
    p95_target_met: (metric(data, "http_req_duration{phase:load}", "p(95)") || 1e9) < 300,
    error_target_met: (metric(data, "http_req_failed{phase:load}", "rate") || 0) < 0.01,
    timestamp: new Date().toISOString(),
  };

  const ok = (b) => (b ? "LULUS" : "GAGAL");
  const text = `
=================== HASIL k6 — ${REPLICAS} REPLIKA BACKEND ===================
  Virtual Users puncak : ${MAX_VUS}
  Total request (load) : ${count}
  Throughput           : ${result.throughput_rps} req/s
  Latency avg / med    : ${result.latency_avg_ms} ms / ${result.latency_med_ms} ms
  Latency p(90)        : ${result.latency_p90_ms} ms
  Latency p(95)        : ${result.latency_p95_ms} ms   (target < 300 ms → ${ok(result.p95_target_met)})
  Latency max          : ${result.latency_max_ms} ms
  Error rate           : ${result.error_rate_pct} %    (target < 1 % → ${ok(result.error_target_met)})
  Checks lolos         : ${result.checks_pass_pct} %
==========================================================================
`;
  return {
    stdout: text,
    [`${RESULTS_DIR}/k6_replicas_${REPLICAS}.json`]: JSON.stringify(result, null, 2),
  };
}
