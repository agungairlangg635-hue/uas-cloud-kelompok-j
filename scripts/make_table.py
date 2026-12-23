"""Gabungkan results/k6_replicas_*.json menjadi tabel Markdown untuk README."""
import glob
import json
import os

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
rows = []
for path in glob.glob(os.path.join(root, "results", "k6_replicas_*.json")):
    with open(path, encoding="utf-8") as f:
        rows.append(json.load(f))
rows.sort(key=lambda r: int(r["replicas"]) if str(r["replicas"]).isdigit() else 999)

if not rows:
    raise SystemExit("Belum ada hasil k6 di folder results/")

base = rows[0]["throughput_rps"] or 1
print("| Replika | VU Puncak | Total Request | Throughput (RPS) | Avg (ms) | p(95) (ms) | Error Rate | p95 < 300ms | Error < 1% | Peningkatan RPS |")
print("|:---:|:---:|---:|---:|---:|---:|---:|:---:|:---:|---:|")
for r in rows:
    gain = (r["throughput_rps"] / base - 1) * 100
    print(f"| {r['replicas']} | {r['max_vus']} | {r['total_requests']} | {r['throughput_rps']} | "
          f"{r['latency_avg_ms']} | {r['latency_p95_ms']} | {r['error_rate_pct']}% | "
          f"{'✅' if r['p95_target_met'] else '❌'} | {'✅' if r['error_target_met'] else '❌'} | "
          f"{'baseline' if r is rows[0] else f'{gain:+.1f}%'} |")
