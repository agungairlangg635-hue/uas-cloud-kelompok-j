# Image Nginx = Load Balancer + penyaji Frontend UI.
# Build context = root repo (lihat docker-compose.yml)
FROM nginx:1.28-alpine
COPY nginx/nginx.conf /etc/nginx/nginx.conf
COPY frontend/ /usr/share/nginx/html/
HEALTHCHECK --interval=10s --timeout=3s --retries=3 \
  CMD wget -qO- http://127.0.0.1/nginx-health || exit 1
