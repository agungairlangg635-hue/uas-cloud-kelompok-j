# Open Recruitment Panitia Kampus — Cloud-Native, Load Balanced & CI/CD

Tugas Besar UAS **Cloud Computing & Containerization** — **Kelompok J** — Topik **#9 Rekrutmen & Seleksi Panitia Kampus**.

Aplikasi web untuk pendaftaran calon panitia per divisi (lengkap dengan tautan portofolio) dan evaluasi kelulusan oleh tim seleksi. Aplikasi berjalan di atas **Docker Compose** dengan **Nginx Round Robin Load Balancer**, backend Python yang bisa di-*scale* horizontal, data persisten di **Named Volume**, diuji dengan **Grafana k6**, dan di-*deploy* otomatis oleh **Jenkins** lewat **GitHub Webhook**.

---

## 1. Anggota Kelompok J & Pembagian Peran

| Nama | NIM | Peran | Tanggung jawab utama (folder) |
|---|---|---|---|
| Irdianta Maheswara Widyatama | 101012300334 | Backend Engineer | `backend/` — REST API Flask, workflow status, validasi, unit test |
| Faurina Anum Az Zahra | 101012300034 | Frontend Engineer & Dokumentasi | `frontend/` — UI HTML/CSS/Vanilla JS `fetch()`; `docs/panduan-demo-video.md`, video demo |
| M. Agung Airlangga | 101012330215 | Docker / Nginx / k6 & Jenkins CI/CD | `docker-compose.yml`, `nginx/`, `tests/stress_test.js`, `scripts/`, `Jenkinsfile`, `jenkins/`, `docs/setup-jenkins.md`, webhook |

> Setiap anggota memiliki commit sendiri di branch `main` pada folder tanggung jawabnya.

---

## 2. Studi Kasus & Workflow

**Dua entitas berelasi:** `divisions` (divisi + kuota) **1 — N** `candidates` (pendaftar, FK `division_id`).
Setiap perubahan status dicatat di `candidate_history` beserta **ID kontainer** yang memprosesnya.

```mermaid
stateDiagram-v2
    [*] --> Terdaftar: POST /register
    Terdaftar --> Dinilai: PUT /candidates/{id}/score
    Dinilai --> Dinilai: nilai ulang
    Dinilai --> Lulus: PUT /candidates/{id}/status (cek kuota divisi)
    Dinilai --> TidakLulus: PUT /candidates/{id}/status
    Terdaftar --> TidakLulus: gugur administrasi
    Lulus --> [*]
    TidakLulus --> [*]
```

Aturan bisnis:
- Nilai total = **60% wawancara + 40% portofolio**; ≥ 70 → *“Direkomendasikan lulus”* (passing grade bisa diubah lewat env `PASSING_GRADE`).
- Kandidat **tidak bisa Lulus sebelum dinilai** dan tidak bisa Lulus jika **kuota divisi penuh** (HTTP 409).
- Status `Lulus` / `Tidak Lulus` bersifat final; data pendaftar hanya bisa dikoreksi selama status `Terdaftar`.
- Satu NIM tidak boleh mendaftar dua kali di divisi yang sama.

---

## 3. Arsitektur Jaringan & Volume

```mermaid
flowchart LR
    U[Browser / k6 / curl] -- "http://localhost:8081" --> N

    subgraph APPNET["Custom Bridge Network: app-net (Embedded DNS 127.0.0.11)"]
        N["nginx<br/>Reverse Proxy L7 + Frontend<br/>upstream backend_pool (Round Robin)"]
        B1["backend #1<br/>Flask + Gunicorn :5000"]
        B2["backend #2<br/>Flask + Gunicorn :5000"]
        B3["backend #N<br/>Flask + Gunicorn :5000"]
        N -- "/api/* → backend:5000" --> B1
        N --> B2
        N --> B3
    end

    V[("Named Volume<br/>event-recruitment-data<br/>/data/recruitment.db (SQLite)")]
    B1 --- V
    B2 --- V
    B3 --- V

    G[GitHub repo] -- "Webhook (push ke main)" --> J[Jenkins]
    J -- "docker compose up -d --build --scale backend=2" --> APPNET
```

| Layer | Service | Ekspos ke host | Keterangan |
|---|---|---|---|
| Load Balancer + Frontend | `nginx` (nginx:1.28-alpine) | `8081:80` | satu-satunya pintu masuk; menyajikan UI & mem-proxy `/api/` |
| Backend API | `backend` (python:3.12-slim) | **tidak ada** | hanya `expose: 5000`, bisa `--scale backend=N` |
| Storage | volume `event-recruitment-data` | — | SQLite (WAL) di `/data`, tetap ada walau kontainer dihapus |
| Network | `app-net` (bridge, custom) | — | antar-layanan saling panggil lewat nama (`backend`, `nginx`), tanpa hardcode IP |

**Catatan desain penting**
- `server backend:5000 resolve;` + `resolver 127.0.0.11 valid=5s` (fitur open-source Nginx ≥ 1.27.3) → replika baru hasil `--scale` langsung masuk ke pool Round Robin **tanpa restart Nginx**.
- Backend mengirim header **`X-Handled-By: <container-id>`** di setiap respons dan field `container_id` di body JSON. Nginx menambahkan `X-Upstream-Addr` (IP:port replika).
- Semua replika berbagi satu file SQLite: mode **WAL** + transaksi **`BEGIN IMMEDIATE`** mencegah *race condition* antar-replika (misalnya dua replika meluluskan kandidat ketika kuota tinggal 1).
- Setiap replika dibatasi `cpus: 0.5` (ubah via env `BACKEND_CPUS`) supaya efek horizontal scaling terukur jelas di k6.

---

## 4. Struktur Repositori

```
.
├── backend/
│   ├── app.py               # REST API Flask (workflow, validasi, /health, container ID)
│   ├── Dockerfile           # multi-stage: base → test (pytest) → runtime (gunicorn)
│   ├── requirements*.txt
│   └── tests/test_app.py    # 16 unit test (dipakai Jenkins Stage 2)
├── frontend/                # index.html, style.css, app.js (Vanilla JS fetch)
├── nginx/
│   ├── nginx.conf           # upstream Round Robin + reverse proxy + static
│   └── Dockerfile
├── tests/stress_test.js     # skrip Grafana k6 (ramp-up VU)
├── scripts/                 # lb_check.sh, data_immunity_test.sh, benchmark.sh, make_table.py
├── jenkins/Dockerfile       # Jenkins + Docker CLI + Compose (opsional)
├── docs/                    # setup-jenkins.md, panduan-demo-video.md
├── docker-compose.yml
└── Jenkinsfile
```

---

## 5. Daftar Endpoint API

Semua endpoint diakses lewat Nginx dengan prefix **`/api`** (contoh: `GET http://localhost:8081/api/candidates`). Nginx meneruskan ke backend tanpa prefix.

| Method | Endpoint | Fungsi | Kode status |
|---|---|---|---|
| GET | `/health` | Cek kesehatan + container ID | 200 |
| GET | `/divisions` | Daftar divisi + kuota, jumlah pendaftar & yang lulus | 200 |
| POST | `/divisions` | Tambah divisi `{name, quota, description}` | 201, 400, 409 |
| DELETE | `/divisions/{id}` | Hapus divisi (ditolak jika masih ada pendaftar) | 200, 404, 409 |
| GET | `/candidates` | Daftar kandidat. Query: `division_id`, `status`, `q`, `limit`, `offset` | 200, 400 |
| GET | `/candidates/{id}` | Detail kandidat + riwayat status | 200, 404 |
| **POST** | **`/register`** | Pendaftaran calon panitia | 201, 400, 404, 409 |
| PUT/PATCH | `/candidates/{id}` | Koreksi data (selama status `Terdaftar`) | 200, 400, 404, 409 |
| **PUT** | **`/candidates/{id}/score`** | Penilaian tim seleksi → status `Dinilai` | 200, 400, 404, 409 |
| PUT/PATCH | `/candidates/{id}/status` | Keputusan akhir `Lulus` / `Tidak Lulus` | 200, 400, 404, 409 |
| **DELETE** | **`/candidates/{id}`** | Hapus kandidat | 200, 404 |
| GET | `/stats` | Rekap jumlah per status | 200 |

Format respons: `{"container_id": "a1b2c3d4e5f6", "data": {...}}` — galat: `{"container_id": "...", "error": "...", "details": {field: pesan}}`.

Contoh:

```bash
# Daftar
curl -X POST http://localhost:8081/api/register -H "Content-Type: application/json" -d '{
  "name": "Salsabila Putri", "nim": "1101220012", "email": "salsa@student.telkomuniversity.ac.id",
  "division_id": 2, "portfolio_url": "https://behance.net/salsa",
  "motivation": "Ingin mengasah kemampuan desain publikasi."}'

# Nilai
curl -X PUT http://localhost:8081/api/candidates/1/score -H "Content-Type: application/json" \
  -d '{"score_interview": 88, "score_portfolio": 75, "evaluator": "Tim Seleksi A", "notes": "Komunikatif"}'

# Putuskan
curl -X PUT http://localhost:8081/api/candidates/1/status -H "Content-Type: application/json" \
  -d '{"status": "Lulus", "evaluator": "Ketua Panitia"}'
```

---

## 6. Instalasi & Menjalankan Secara Lokal

Prasyarat: Docker Desktop / Docker Engine + Compose v2, Git. (Windows: jalankan skrip `.sh` dari Git Bash atau WSL.)

```bash
git clone https://github.com/<org>/<repo>.git
cd <repo>

# Build & jalankan dengan 3 replika backend
docker compose up -d --build --scale backend=3
docker compose ps

# Buka UI
open http://localhost:8081        # macOS  (Windows: start, Linux: xdg-open)
```

Ubah jumlah replika kapan saja (Nginx otomatis menyesuaikan dalam ±5 detik):

```bash
docker compose up -d --scale backend=1
docker compose up -d --scale backend=3
```

> Aplikasi memakai port **8081** karena port 8080 dipakai Jenkins. Port lain bisa dipilih lewat env, mis. `APP_PORT=9090 docker compose up -d --build --scale backend=3`.
> **Jangan** pakai `docker compose down -v` kecuali memang ingin menghapus seluruh data (flag `-v` menghapus volume).

### Uji keandalan

```bash
./scripts/lb_check.sh 12              # bukti Round Robin via header X-Handled-By
./scripts/data_immunity_test.sh 2     # docker rm -f semua backend → data tetap utuh
./scripts/benchmark.sh                # k6: 1 vs 2 vs 3 replika + tabel Markdown
```

Bukti load balancing juga bisa dilihat dari:
- UI → tab **Uji Load Balancer** (grafik distribusi request per container) dan badge *Dilayani oleh* di kanan atas.
- `curl -I http://localhost:8081/api/health` (ulangi beberapa kali, perhatikan `X-Handled-By`).
- `docker compose logs -f nginx` → kolom `handled_by=` di setiap baris log.
- Detail kandidat di UI → riwayat status menampilkan container berbeda untuk tiap langkah workflow.

---

## 7. Stress & Load Test (Grafana k6)

Skrip `tests/stress_test.js` dijalankan dari kontainer `grafana/k6` yang tergabung di `app-net` (target `http://nginx`).

Profil beban (default `MAX_VUS=100`, total ±2 menit 20 detik):

| Tahap | Durasi | Virtual Users |
|---|---|---|
| Warm-up | 20 s | 0 → 25 |
| Ramp-up | 30 s | 25 → 50 |
| Ramp-up | 30 s | 50 → 100 |
| Puncak | 40 s | 100 |
| Ramp-down | 20 s | 100 → 0 |

Setiap iterasi: `GET /candidates`, `GET /candidates?division_id=`, `GET /divisions`, `GET /health`, dan 10% iterasi melakukan `POST /register` + `PUT /candidates/{id}/score`. Data sintetis dibersihkan otomatis di tahap *teardown*.
Threshold: **p(95) < 300 ms** dan **error rate < 1%**.

```bash
# Otomatis 1 → 2 → 3 replika (disarankan)
./scripts/benchmark.sh

# Atau manual per skenario
docker compose up -d --scale backend=1
REPLICAS=1 docker compose --profile test run --rm k6
docker compose up -d --scale backend=3
REPLICAS=3 docker compose --profile test run --rm k6
```

Hasil tiap skenario tersimpan di `results/k6_replicas_<N>.json`; `python3 scripts/make_table.py` mencetak tabel di bawah.

### Hasil Benchmark

> Mesin uji: MacBook Pro M5 Pro, macOS · Docker Desktop: 10 CPU, 8 GiB RAM · `BACKEND_CPUS=0.5` (per replika) · `MAX_VUS=100` · durasi 2m20s per skenario · 23 Desember 2026

| Replika | VU Puncak | Total Request | Throughput (RPS) | Avg (ms) | Median (ms) | p(90) (ms) | p(95) (ms) | Max (ms) | Error Rate | p95 < 300ms | Error < 1% | Peningkatan RPS |
|:---:|:---:|---:|---:|---:|---:|---:|---:|---:|---:|:---:|:---:|---:|
| 1 | 100 | 62.716 | 447,97 | 66,27 | 56,66 | 174,03 | 188,90 | 493,53 | 0% | ✅ | ✅ | baseline |
| 2 | 100 | 106.834 | 763,10 | 9,06 | 0,62 | 12,02 | 78,98 | 434,11 | 0% | ✅ | ✅ | +70,3% |
| 3 | 100 | 115.654 | 826,10 | 2,72 | 0,58 | 1,69 | 3,37 | 208,56 | 0% | ✅ | ✅ | +84,4% |

Semua skenario: 100% *checks* lolos, 0 iterasi terputus (14.899 / 25.493 / 27.546 iterasi selesai untuk 1 / 2 / 3 replika).

**Analisis**

1. **1 replika (baseline) — backend menjadi bottleneck.** Seluruh 100 VU dilayani satu kontainer yang dibatasi 0,5 CPU, sehingga request mengantre di satu proses Gunicorn. Latensi rata-rata 66,27 ms, median 56,66 ms, dan p(95) 188,90 ms dengan latensi maksimum hampir 0,5 detik (493,53 ms). Target p(95) < 300 ms masih terpenuhi, tetapi jarak median ke p(95) yang lebar menunjukkan antrean sudah terbentuk: sistem mendekati titik jenuh.
2. **2 replika — beban terbagi dua.** Nginx membagi request secara Round Robin ke dua kontainer. Throughput naik **70,3%** (447,97 → 763,10 RPS) dan p(95) turun **58,2%** (188,90 → 78,98 ms). Median turun drastis menjadi 0,62 ms: sebagian besar request kini langsung dilayani tanpa mengantre, hanya sebagian kecil (di atas persentil 90) yang masih tertahan pada puncak beban.
3. **3 replika — sistem tidak lagi jenuh.** p(95) turun **98,2%** menjadi 3,37 ms dan latensi maksimum turun ke 208,56 ms. Throughput naik **84,4%** (826,10 RPS), tidak linear 3×. Penyebabnya: kapasitas 3 replika sudah melebihi beban yang mampu dibangkitkan 100 VU (tiap VU memiliki *think time* ±0,3 detik). Throughput kini dibatasi jumlah VU, bukan kemampuan backend — terlihat dari median 0,58 ms yang hampir sama dengan 2 replika. Menambah replika keempat pada beban ini tidak akan banyak menaikkan RPS; manfaat tambahannya ada pada cadangan kapasitas dan ketahanan jika satu replika mati.
4. **Keandalan.** Error rate 0% di semua skenario, termasuk operasi tulis (`POST /register` dan `PUT /candidates/{id}/score`, ±10% iterasi) ketika beberapa replika menulis ke database SQLite yang sama di Named Volume. Hal ini dimungkinkan oleh mode WAL dan transaksi `BEGIN IMMEDIATE` yang mencegah konflik antar-replika.
5. **Kesimpulan.** Horizontal scaling melalui Docker Compose dan Nginx Round Robin Load Balancer terbukti efektif: dari 1 ke 3 replika throughput naik 84,4% dan p(95) turun dari 188,90 ms menjadi 3,37 ms tanpa satu pun request gagal. Peningkatan terbesar terjadi pada latensi, karena antrean di satu replika hilang setelah beban dibagi.

**Tips kalibrasi** agar perbandingan terlihat jelas: tujuan idealnya 1 replika *mendekati/ melewati* batas p(95) sementara 3 replika lolos.
- 1 replika masih terlalu santai → naikkan `MAX_VUS=150` atau turunkan `BACKEND_CPUS=0.25`.
- 3 replika pun gagal → turunkan `MAX_VUS` atau naikkan `THINK_TIME=0.5`.
- Contoh: `MAX_VUS=150 ./scripts/benchmark.sh` atau `BACKEND_CPUS=0.25 docker compose up -d --scale backend=1`.

---

## 8. CI/CD Pipeline (Jenkins + GitHub Webhook)

`Jenkinsfile` deklaratif dengan 4 stage, dipicu `githubPush()`:

| Stage | Isi |
|---|---|
| 1. Checkout SCM | `checkout scm` — menarik commit terbaru dari GitHub (PAT credential) |
| 2. Syntax & Integrity Test | `python3 -m py_compile`, `docker build --target test` (py_compile + **pytest**), `docker compose config --quiet`. Gagal → pipeline berhenti |
| 3. Build & Scale Deploy | `docker compose up -d --build --remove-orphans --scale backend=2` |
| 4. Health Check Verification | `curl -f http://nginx/api/health` (retry 30×) dari kontainer di `app-net`, lalu cetak `X-Handled-By` 8 request sebagai bukti Round Robin |

Langkah lengkap (Jenkins di Docker, PAT, ngrok, webhook): **[docs/setup-jenkins.md](docs/setup-jenkins.md)**.

---

## 9. Video Demo

Tautan video: _(isi)_ — naskah & urutan 6–8 menit ada di **[docs/panduan-demo-video.md](docs/panduan-demo-video.md)**.

---

## 10. Troubleshooting

| Gejala | Solusi |
|---|---|
| `Bind for 0.0.0.0:8081 failed: port is already allocated` | Port dipakai aplikasi lain. Pakai port lain, mis. `APP_PORT=9090 docker compose up -d` |
| Replika baru tidak menerima traffic | Tunggu ±5 detik (resolver `valid=5s`). Pastikan image Nginx ≥ 1.28 (`docker compose build --pull nginx`) |
| `502 Bad Gateway` sesaat setelah `up` | Backend belum healthy; cek `docker compose ps` / `docker compose logs backend` |
| Skrip `.sh` error `\r: command not found` | File ter-commit dengan CRLF dari Windows. `.gitattributes` sudah memaksa LF — clone ulang |
| k6 gagal menulis `results/` di Linux | `chmod 777 results` (kontainer k6 berjalan sebagai non-root) |
| `database is locked` | Jarang terjadi (busy timeout 15 s). Kurangi `WRITE_RATIO` pada k6 |
