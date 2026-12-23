# syntax=docker/dockerfile:1
# ---------- base: dependensi runtime ----------
FROM python:3.12-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1
WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY app.py .

# ---------- test: dipakai Jenkins Stage 2 (docker build --target test) ----------
# Build gagal (dan pipeline berhenti) bila ada syntax error atau unit test gagal.
FROM base AS test
COPY requirements-dev.txt .
RUN pip install -r requirements-dev.txt
COPY tests ./tests
RUN python -m py_compile app.py tests/test_app.py \
 && APP_SKIP_AUTOCREATE=1 python -m pytest -q tests

# ---------- runtime: image yang di-deploy ----------
FROM base AS runtime
RUN useradd --create-home --uid 10001 appuser \
 && mkdir -p /data && chown appuser:appuser /data
USER appuser
ENV DB_PATH=/data/recruitment.db \
    GUNICORN_WORKERS=1 \
    GUNICORN_THREADS=4
# Tidak ada port host yang dipublish; Nginx mengakses lewat app-net:5000
EXPOSE 5000
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:5000/health', timeout=2).status == 200 else 1)"
CMD ["sh", "-c", "exec gunicorn --bind 0.0.0.0:5000 --workers ${GUNICORN_WORKERS} --threads ${GUNICORN_THREADS} --access-logfile - app:app"]
