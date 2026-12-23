# Panduan Video Demo (6–8 menit)

Siapkan sebelum rekam: aplikasi jalan dengan 3 replika, Jenkins + ngrok aktif, webhook hijau, beberapa data kandidat sudah ada, terminal dengan font besar, dan tab browser UI + Jenkins terbuka.

| Waktu | Bagian (sesuai panduan UAS) | Yang diperlihatkan | Perintah / aksi |
|---|---|---|---|
| 0:00–0:40 | Pembuka | Anggota & peran, topik #9, diagram arsitektur di README | — |
| 0:40–2:20 | **(1) CRUD & workflow UI** | Daftar kandidat baru (tunjukkan validasi gagal dulu → 400), Nilai → status *Dinilai* + rekomendasi, Lulus / Tidak Lulus, coba Lulus melebihi kuota → 409, hapus kandidat, detail → riwayat status | UI `http://localhost:8080` |
| 2:20–3:20 | **(2) Distribusi beban Nginx** | Badge *Dilayani oleh* berganti tiap klik, tab **Uji Load Balancer** (30 request terbagi rata), terminal `lb_check.sh`, log Nginx `handled_by=` | `./scripts/lb_check.sh 9` · `docker compose logs --tail=10 nginx` |
| 3:20–5:00 | **(3) Live stress test k6 saat scale-out** | Jalankan k6 dengan 1 replika, lalu scale ke 3 dan jalankan lagi; bandingkan RPS & p(95) (tunjukkan tabel README) | `docker compose up -d --scale backend=1` → `REPLICAS=1 docker compose --profile test run --rm k6` → `docker compose up -d --scale backend=3` → `REPLICAS=3 docker compose --profile test run --rm k6` (boleh `QUICK=1` saat rekam, tabel README tetap dari run penuh) |
| 5:00–6:00 | **(4) Data Immunity** | Buat data, `docker rm -f` semua backend, volume masih ada, backend dibangun ulang, data utuh | `./scripts/data_immunity_test.sh 2` lalu refresh UI |
| 6:00–7:30 | **(5) CI/CD** | Ubah sesuatu yang terlihat (mis. teks subjudul di `frontend/index.html`), `git push`, Jenkins otomatis mulai (*Started by GitHub push*), 4 stage hijau, refresh UI → perubahan tampil | `git commit -am "feat: ubah subjudul" && git push` |
| 7:30–8:00 | Penutup | Ringkasan hasil k6 & pembelajaran | — |

Tips:
- Saat k6 berjalan, buka terminal kedua dengan `docker stats` untuk memperlihatkan CPU tiap replika terisi bergantian.
- Sebut angka konkret di narasi, misalnya “throughput naik dari X ke Y req/s, p(95) turun dari A ms ke B ms”.
- Rekam layar dalam 1080p dan pastikan teks terminal terbaca.
