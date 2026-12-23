// =====================================================================
//  Jenkins CI/CD — Rekrutmen & Seleksi Panitia Kampus
//  Dipicu otomatis oleh GitHub Webhook saat `git push` ke branch utama.
//  Agent butuh: Docker CLI + Docker Compose v2 + akses ke Docker daemon.
// =====================================================================
pipeline {
    agent any

    triggers {
        githubPush()          // aktif setelah GitHub Webhook -> /github-webhook/
    }

    options {
        timestamps()
        disableConcurrentBuilds()
        timeout(time: 20, unit: 'MINUTES')
        buildDiscarder(logRotator(numToKeepStr: '15'))
    }

    environment {
        COMPOSE_PROJECT_NAME = 'panitia-recruitment'
        APP_PORT             = '8080'   // ganti (mis. 8081) jika Jenkins sendiri memakai 8080 di host yang sama
        BACKEND_REPLICAS     = '2'
        DOCKER_BUILDKIT      = '1'
    }

    stages {
        stage('Checkout SCM') {
            steps {
                checkout scm
                sh 'git log -1 --pretty=format:"Commit %h oleh %an: %s"'
            }
        }

        stage('Syntax & Integrity Test') {
            steps {
                // 1) Validasi sintaks Python di agent (jika python3 tersedia)
                sh '''
                    if command -v python3 >/dev/null 2>&1; then
                        python3 -m py_compile backend/app.py backend/tests/test_app.py
                        echo "py_compile OK"
                    else
                        echo "python3 tidak ada di agent — py_compile dijalankan di dalam image test"
                    fi
                '''
                // 2) py_compile + unit test (pytest) di dalam target `test` Dockerfile.
                //    Jika ada test gagal, docker build gagal -> pipeline berhenti.
                sh 'docker build --target test -t panitia-recruitment/backend:test ./backend'
                // 3) Validasi konfigurasi Docker Compose
                sh 'docker compose config --quiet && echo "docker-compose.yml valid"'
                // 4) Skrip k6 & Jenkinsfile ikut ada di repo
                sh 'test -f tests/stress_test.js && test -f nginx/nginx.conf'
            }
        }

        stage('Build & Scale Deploy') {
            steps {
                sh "docker compose up -d --build --remove-orphans --scale backend=${BACKEND_REPLICAS}"
                sh 'docker compose ps'
            }
        }

        stage('Health Check Verification') {
            steps {
                // curl dijalankan dari kontainer di jaringan app-net, sehingga tetap benar
                // walaupun Jenkins sendiri berjalan di dalam kontainer.
                sh '''
                    for i in $(seq 1 30); do
                        if docker run --rm --network app-net curlimages/curl:8.11.1 \
                             -fsS http://nginx/api/health; then
                            echo
                            echo "Health check LULUS (percobaan ke-$i)"
                            break
                        fi
                        if [ "$i" -eq 30 ]; then
                            echo "Health check GAGAL setelah 30 percobaan"
                            docker compose logs --tail=50
                            exit 1
                        fi
                        sleep 3
                    done

                    echo "--- Bukti distribusi Round Robin (header X-Handled-By) ---"
                    docker run --rm --network app-net --entrypoint sh curlimages/curl:8.11.1 -c '
                        for i in 1 2 3 4 5 6 7 8; do
                            curl -fsS -D - -o /dev/null http://nginx/api/health | grep -i "x-handled-by"
                        done'
                '''
            }
        }
    }

    post {
        success {
            echo "Deploy sukses: ${BACKEND_REPLICAS} replika backend aktif di balik Nginx (port ${APP_PORT})."
        }
        failure {
            echo 'Pipeline gagal — cek log stage di atas.'
        }
        always {
            sh 'docker image prune -f >/dev/null 2>&1 || true'
        }
    }
}
