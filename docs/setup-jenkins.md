# Setup Jenkins CI/CD + GitHub Webhook

Target akhir: setiap `git push` ke branch `main` → GitHub mengirim webhook → Jenkins menjalankan 4 stage di `Jenkinsfile` → aplikasi ter-deploy dengan 2 replika backend.

## 1. Jalankan Jenkins (di Docker)

Jenkins dipasang di port **8090** supaya port **8080** tetap untuk aplikasi.

```bash
# Image Jenkins + Docker CLI + Compose v2 + python3 (Dockerfile ada di folder jenkins/)
docker build -t jenkins-docker ./jenkins

docker run -d --name jenkins --restart unless-stopped \
  -p 8090:8080 -p 50000:50000 \
  -v jenkins_home:/var/jenkins_home \
  -v /var/run/docker.sock:/var/run/docker.sock \
  --user root \
  jenkins-docker
```

> `--user root` dipakai agar Jenkins bisa mengakses Docker socket tanpa mengatur grup (cukup untuk lingkungan praktikum, bukan untuk produksi).
> Windows (Docker Desktop): perintah yang sama bisa dijalankan dari PowerShell/Git Bash; path socket tetap `/var/run/docker.sock`.

Password awal:

```bash
docker exec jenkins cat /var/jenkins_home/secrets/initialAdminPassword
```

Buka `http://localhost:8090` → masukkan password → **Install suggested plugins** (sudah termasuk Git, GitHub, Pipeline, Timestamper) → buat akun admin.

Cek Docker dari dalam Jenkins:

```bash
docker exec jenkins docker compose version
```

## 2. Personal Access Token (PAT) GitHub

1. GitHub → **Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate new token**.
2. Scope: `repo` dan `admin:repo_hook`. Salin token (hanya tampil sekali, jangan dibagikan / di-commit).
3. Jenkins → **Manage Jenkins → Credentials → System → Global credentials → Add Credentials**
   - Kind: *Username with password*
   - Username: username GitHub
   - Password: **PAT**
   - ID: `github-pat`

## 3. Buat Pipeline Job

1. **New Item** → nama `panitia-recruitment` → **Pipeline** → OK.
2. Bagian **Triggers**: centang **GitHub hook trigger for GITScm polling**.
3. Bagian **Pipeline**:
   - Definition: *Pipeline script from SCM*
   - SCM: *Git* → Repository URL `https://github.com/<org>/<repo>.git` → Credentials `github-pat`
   - Branch Specifier: `*/main`
   - Script Path: `Jenkinsfile`
4. **Save** → klik **Build Now** sekali (wajib, agar trigger `githubPush()` terdaftar).

## 4. Buka Jenkins ke internet (ngrok)

GitHub tidak bisa menjangkau `localhost`, jadi perlu tunnel:

```bash
ngrok http 8090
# catat URL https://xxxx.ngrok-free.app
```

Jenkins → **Manage Jenkins → System → Jenkins URL** → isi URL ngrok tersebut.

## 5. GitHub Webhook

Repo → **Settings → Webhooks → Add webhook**

| Field | Nilai |
|---|---|
| Payload URL | `https://xxxx.ngrok-free.app/github-webhook/` (garis miring akhir wajib) |
| Content type | `application/json` |
| Events | *Just the push event* |

Setelah disimpan, tab **Recent Deliveries** harus menunjukkan respons **200**.

## 6. Uji otomatisasi

```bash
git commit --allow-empty -m "test: trigger Jenkins via webhook"
git push origin main
```

Di Jenkins akan muncul build baru dengan keterangan *Started by GitHub push by &lt;username&gt;*, berjalan melewati 4 stage, dan di stage 4 tercetak header `X-Handled-By` dari 2 container berbeda.

## Catatan

- Jika Jenkins dan aplikasi di host yang sama dan Jenkins tetap di 8080, ubah `APP_PORT` di blok `environment` Jenkinsfile menjadi `8081`.
- Health check di stage 4 memakai kontainer `curlimages/curl` di jaringan `app-net`, jadi tetap benar walau Jenkins berjalan di dalam kontainer (di mana `localhost` bukan host).
- Untuk membuktikan *pipeline berhenti saat galat*: buat typo di `backend/app.py`, push, dan tunjukkan stage 2 merah lalu stage 3–4 di-skip.
