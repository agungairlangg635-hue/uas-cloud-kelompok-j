"""
Backend REST API — Rekrutmen & Seleksi Panitia Kampus
=====================================================

Dua entitas yang saling berelasi:
  * divisions  : divisi kepanitiaan (Acara, Humas, Logistik, ...) beserta kuota
  * candidates : calon panitia yang mendaftar ke satu divisi (FK division_id)

Alur status (workflow) kandidat:

    Terdaftar ──(PUT /candidates/{id}/score)──▶ Dinilai ──▶ Lulus
        │                                         │
        └──────────────▶ Tidak Lulus ◀────────────┘
                 (PUT /candidates/{id}/status)

Setiap perubahan status dicatat di tabel candidate_history, termasuk ID
kontainer yang memprosesnya, sehingga distribusi beban Nginx ikut terlihat.

Data disimpan di SQLite pada Docker Named Volume (DB_PATH, default /data).
"""

import os
import re
import socket
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from urllib.parse import urlparse

from flask import Flask, g, jsonify, request

# --------------------------------------------------------------------------
# Konfigurasi
# --------------------------------------------------------------------------
CONTAINER_ID = socket.gethostname()  # di Docker = 12 karakter pertama container ID
DEFAULT_DB_PATH = os.environ.get("DB_PATH", "/data/recruitment.db")
PASSING_GRADE = float(os.environ.get("PASSING_GRADE", "70"))
WEIGHT_INTERVIEW = 0.6
WEIGHT_PORTFOLIO = 0.4

STATUS_TERDAFTAR = "Terdaftar"
STATUS_DINILAI = "Dinilai"
STATUS_LULUS = "Lulus"
STATUS_TIDAK_LULUS = "Tidak Lulus"
ALL_STATUSES = [STATUS_TERDAFTAR, STATUS_DINILAI, STATUS_LULUS, STATUS_TIDAK_LULUS]

# Transisi status yang sah lewat endpoint /status (keputusan tim seleksi).
# Terdaftar -> Dinilai hanya boleh lewat endpoint /score.
ALLOWED_DECISIONS = {
    STATUS_TERDAFTAR: {STATUS_TIDAK_LULUS},            # gugur administrasi
    STATUS_DINILAI: {STATUS_LULUS, STATUS_TIDAK_LULUS},
    STATUS_LULUS: set(),                               # final
    STATUS_TIDAK_LULUS: set(),                         # final
}

SEED_DIVISIONS = [
    ("Acara", "Menyusun rundown dan mengeksekusi jalannya acara.", 8),
    ("Humas & Publikasi", "Media sosial, desain publikasi, dan relasi sponsor.", 6),
    ("Logistik", "Peralatan, perlengkapan, dan penataan venue.", 6),
    ("Dekorasi & Dokumentasi", "Dekorasi panggung, foto, dan video kegiatan.", 5),
    ("Konsumsi", "Pengadaan dan distribusi konsumsi panitia serta peserta.", 5),
    ("Keamanan & Perizinan", "Perizinan kegiatan dan ketertiban acara.", 4),
]

SCHEMA = """
CREATE TABLE IF NOT EXISTS divisions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL UNIQUE,
    description TEXT    NOT NULL DEFAULT '',
    quota       INTEGER NOT NULL CHECK (quota > 0),
    created_at  TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS candidates (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT    NOT NULL,
    nim             TEXT    NOT NULL,
    email           TEXT    NOT NULL,
    phone           TEXT    NOT NULL DEFAULT '',
    division_id     INTEGER NOT NULL REFERENCES divisions(id) ON DELETE RESTRICT,
    portfolio_url   TEXT    NOT NULL,
    motivation      TEXT    NOT NULL,
    status          TEXT    NOT NULL DEFAULT 'Terdaftar',
    score_interview REAL,
    score_portfolio REAL,
    score_total     REAL,
    evaluator       TEXT,
    notes           TEXT,
    created_at      TEXT    NOT NULL,
    updated_at      TEXT    NOT NULL,
    UNIQUE (nim, division_id)
);

CREATE INDEX IF NOT EXISTS idx_candidates_division ON candidates(division_id);
CREATE INDEX IF NOT EXISTS idx_candidates_status   ON candidates(status);

CREATE TABLE IF NOT EXISTS candidate_history (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
    from_status  TEXT,
    to_status    TEXT    NOT NULL,
    note         TEXT    NOT NULL DEFAULT '',
    actor        TEXT    NOT NULL DEFAULT '',
    handled_by   TEXT    NOT NULL,
    created_at   TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_history_candidate ON candidate_history(candidate_id);
"""

NIM_RE = re.compile(r"^\d{8,15}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$")
PHONE_RE = re.compile(r"^\+?\d{8,15}$")


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# --------------------------------------------------------------------------
# Database helpers
# --------------------------------------------------------------------------
def connect(db_path):
    # isolation_level=None -> transaksi dikelola manual (BEGIN IMMEDIATE)
    conn = sqlite3.connect(db_path, timeout=15, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 15000")
    return conn


def init_db(db_path):
    """Buat skema + seed divisi. Aman dijalankan bersamaan oleh banyak replika."""
    directory = os.path.dirname(db_path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    conn = connect(db_path)
    try:
        # WAL: pembaca tidak memblokir penulis — penting saat N replika berbagi 1 file.
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(SCHEMA)
        conn.execute("BEGIN IMMEDIATE")
        for name, desc, quota in SEED_DIVISIONS:
            conn.execute(
                "INSERT OR IGNORE INTO divisions (name, description, quota, created_at) "
                "VALUES (?, ?, ?, ?)",
                (name, desc, quota, now_iso()),
            )
        conn.execute("COMMIT")
    finally:
        conn.close()


def get_db():
    if "db" not in g:
        g.db = connect(g.db_path)
    return g.db


@contextmanager
def write_tx():
    """Transaksi tulis eksklusif: mencegah race condition antar-replika
    (misalnya dua replika meluluskan kandidat saat kuota tinggal 1)."""
    db = get_db()
    db.execute("BEGIN IMMEDIATE")
    try:
        yield db
        db.execute("COMMIT")
    except Exception:
        db.execute("ROLLBACK")
        raise


# --------------------------------------------------------------------------
# Response helpers
# --------------------------------------------------------------------------
class ApiError(Exception):
    def __init__(self, status, message, details=None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.details = details or {}


def ok(data, status=200):
    return jsonify({"container_id": CONTAINER_ID, "data": data}), status


def recommendation_for(total):
    if total is None:
        return None
    return "Direkomendasikan lulus" if total >= PASSING_GRADE else "Di bawah passing grade"


def candidate_to_dict(row):
    d = dict(row)
    d["recommendation"] = recommendation_for(d.get("score_total"))
    return d


CANDIDATE_SELECT = """
SELECT c.*, d.name AS division_name
FROM candidates c JOIN divisions d ON d.id = c.division_id
"""


def fetch_candidate(db, candidate_id):
    row = db.execute(CANDIDATE_SELECT + " WHERE c.id = ?", (candidate_id,)).fetchone()
    if row is None:
        raise ApiError(404, f"Kandidat dengan id {candidate_id} tidak ditemukan")
    return row


def fetch_division(db, division_id):
    row = db.execute("SELECT * FROM divisions WHERE id = ?", (division_id,)).fetchone()
    if row is None:
        raise ApiError(404, f"Divisi dengan id {division_id} tidak ditemukan")
    return row


def add_history(db, candidate_id, from_status, to_status, note="", actor=""):
    db.execute(
        "INSERT INTO candidate_history "
        "(candidate_id, from_status, to_status, note, actor, handled_by, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (candidate_id, from_status, to_status, note, actor, CONTAINER_ID, now_iso()),
    )


def json_body():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise ApiError(400, "Body harus berupa JSON object yang valid")
    return body


# --------------------------------------------------------------------------
# Validasi
# --------------------------------------------------------------------------
def _str(body, key):
    value = body.get(key)
    return value.strip() if isinstance(value, str) else value


def validate_candidate(body, partial=False):
    """Kembalikan (clean_data, errors). partial=True untuk update sebagian."""
    clean, errors = {}, {}

    def present(key):
        return key in body and body.get(key) not in (None, "")

    rules = {
        "name": lambda v: isinstance(v, str) and 3 <= len(v) <= 100
        or "Nama wajib diisi (3–100 karakter)",
        "nim": lambda v: isinstance(v, str) and bool(NIM_RE.match(v))
        or "NIM wajib berupa 8–15 digit angka",
        "email": lambda v: isinstance(v, str) and len(v) <= 120 and bool(EMAIL_RE.match(v))
        or "Format email tidak valid",
        "portfolio_url": lambda v: _valid_url(v) or "Tautan portofolio wajib URL http(s) yang valid",
        "motivation": lambda v: isinstance(v, str) and 10 <= len(v) <= 1000
        or "Motivasi wajib diisi (10–1000 karakter)",
    }
    required = ["name", "nim", "email", "portfolio_url", "motivation", "division_id"]

    for key, rule in rules.items():
        if present(key):
            value = _str(body, key)
            result = rule(value)
            if result is True:
                clean[key] = value
            else:
                errors[key] = result
        elif not partial and key in required:
            errors[key] = "Wajib diisi"

    if present("phone"):
        phone = _str(body, "phone")
        if isinstance(phone, str) and PHONE_RE.match(phone):
            clean["phone"] = phone
        else:
            errors["phone"] = "No. HP berupa 8–15 digit (boleh diawali +)"
    elif "phone" in body:
        clean["phone"] = ""

    if present("division_id"):
        try:
            clean["division_id"] = int(body["division_id"])
        except (TypeError, ValueError):
            errors["division_id"] = "division_id harus berupa angka"
    elif not partial:
        errors["division_id"] = "Wajib memilih divisi"

    return clean, errors


def _valid_url(value):
    if not isinstance(value, str) or len(value) > 300:
        return False
    parsed = urlparse(value)
    return parsed.scheme in ("http", "https") and "." in parsed.netloc


def parse_score(body, key, errors):
    value = body.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        try:
            value = float(value)
        except (TypeError, ValueError):
            errors[key] = "Nilai wajib berupa angka 0–100"
            return None
    if not 0 <= value <= 100:
        errors[key] = "Nilai harus di antara 0 dan 100"
        return None
    return float(value)


# --------------------------------------------------------------------------
# Application factory
# --------------------------------------------------------------------------
def create_app(db_path=None):
    app = Flask(__name__)
    app.json.sort_keys = False
    app.json.ensure_ascii = False
    db_path = db_path or DEFAULT_DB_PATH
    init_db(db_path)

    @app.before_request
    def _bind_db_path():
        g.db_path = db_path

    @app.teardown_appcontext
    def _close_db(_exc):
        db = g.pop("db", None)
        if db is not None:
            db.close()

    @app.after_request
    def _tag_container(response):
        # Header pelacak: dibaca Nginx/klien untuk membuktikan Round Robin.
        response.headers["X-Handled-By"] = CONTAINER_ID
        return response

    # ---------------- error handlers ----------------
    @app.errorhandler(ApiError)
    def _api_error(err):
        payload = {"container_id": CONTAINER_ID, "error": err.message}
        if err.details:
            payload["details"] = err.details
        return jsonify(payload), err.status

    @app.errorhandler(404)
    def _not_found(_e):
        return jsonify({"container_id": CONTAINER_ID, "error": "Endpoint tidak ditemukan"}), 404

    @app.errorhandler(405)
    def _method_not_allowed(_e):
        return jsonify({"container_id": CONTAINER_ID, "error": "Method tidak diizinkan"}), 405

    @app.errorhandler(500)
    def _server_error(_e):
        return jsonify({"container_id": CONTAINER_ID, "error": "Terjadi kesalahan server"}), 500

    # ---------------- health ----------------
    @app.get("/health")
    def health():
        get_db().execute("SELECT 1").fetchone()
        return ok({"status": "ok", "container_id": CONTAINER_ID, "time": now_iso()})

    # ---------------- divisions ----------------
    @app.get("/divisions")
    def list_divisions():
        rows = get_db().execute(
            """
            SELECT d.*,
                   COUNT(c.id)                                        AS applicants,
                   COALESCE(SUM(c.status = 'Lulus'), 0)               AS accepted,
                   COALESCE(SUM(c.status IN ('Terdaftar','Dinilai')), 0) AS in_process
            FROM divisions d LEFT JOIN candidates c ON c.division_id = d.id
            GROUP BY d.id ORDER BY d.id
            """
        ).fetchall()
        items = []
        for r in rows:
            d = dict(r)
            d["remaining_quota"] = max(d["quota"] - d["accepted"], 0)
            items.append(d)
        return ok(items)

    @app.post("/divisions")
    def create_division():
        body = json_body()
        errors = {}
        name = _str(body, "name")
        description = _str(body, "description") or ""
        if not isinstance(name, str) or not 2 <= len(name) <= 60:
            errors["name"] = "Nama divisi wajib diisi (2–60 karakter)"
        if not isinstance(description, str) or len(description) > 300:
            errors["description"] = "Deskripsi maksimal 300 karakter"
        try:
            quota = int(body.get("quota"))
            if quota < 1 or quota > 500:
                raise ValueError
        except (TypeError, ValueError):
            errors["quota"] = "Kuota wajib angka 1–500"
        if errors:
            raise ApiError(400, "Validasi gagal", errors)
        try:
            with write_tx() as db:
                cur = db.execute(
                    "INSERT INTO divisions (name, description, quota, created_at) VALUES (?, ?, ?, ?)",
                    (name, description, quota, now_iso()),
                )
                row = fetch_division(db, cur.lastrowid)
        except sqlite3.IntegrityError:
            raise ApiError(409, f"Divisi '{name}' sudah ada")
        return ok(dict(row), 201)

    @app.delete("/divisions/<int:division_id>")
    def delete_division(division_id):
        with write_tx() as db:
            fetch_division(db, division_id)
            used = db.execute(
                "SELECT COUNT(*) FROM candidates WHERE division_id = ?", (division_id,)
            ).fetchone()[0]
            if used:
                raise ApiError(409, f"Divisi masih memiliki {used} pendaftar, tidak bisa dihapus")
            db.execute("DELETE FROM divisions WHERE id = ?", (division_id,))
        return ok({"deleted_id": division_id})

    # ---------------- candidates ----------------
    @app.get("/candidates")
    def list_candidates():
        args = request.args
        where, params = [], []
        if args.get("division_id"):
            try:
                params.append(int(args["division_id"]))
            except ValueError:
                raise ApiError(400, "division_id harus berupa angka")
            where.append("c.division_id = ?")
        if args.get("status"):
            if args["status"] not in ALL_STATUSES:
                raise ApiError(400, "Status tidak dikenal", {"allowed": ALL_STATUSES})
            where.append("c.status = ?")
            params.append(args["status"])
        if args.get("q"):
            where.append("(c.name LIKE ? OR c.nim LIKE ?)")
            like = f"%{args['q'].strip()}%"
            params += [like, like]
        try:
            limit = min(max(int(args.get("limit", 100)), 1), 500)
            offset = max(int(args.get("offset", 0)), 0)
        except ValueError:
            raise ApiError(400, "limit/offset harus berupa angka")

        clause = (" WHERE " + " AND ".join(where)) if where else ""
        db = get_db()
        total = db.execute(
            "SELECT COUNT(*) FROM candidates c" + clause, params
        ).fetchone()[0]
        rows = db.execute(
            CANDIDATE_SELECT + clause + " ORDER BY c.id DESC LIMIT ? OFFSET ?",
            params + [limit, offset],
        ).fetchall()
        return ok({
            "items": [candidate_to_dict(r) for r in rows],
            "total": total, "limit": limit, "offset": offset,
        })

    @app.get("/candidates/<int:candidate_id>")
    def get_candidate(candidate_id):
        db = get_db()
        data = candidate_to_dict(fetch_candidate(db, candidate_id))
        data["history"] = [dict(h) for h in db.execute(
            "SELECT from_status, to_status, note, actor, handled_by, created_at "
            "FROM candidate_history WHERE candidate_id = ? ORDER BY id",
            (candidate_id,),
        ).fetchall()]
        return ok(data)

    @app.post("/register")
    def register():
        body = json_body()
        clean, errors = validate_candidate(body)
        if errors:
            raise ApiError(400, "Validasi gagal", errors)
        ts = now_iso()
        try:
            with write_tx() as db:
                fetch_division(db, clean["division_id"])
                cur = db.execute(
                    "INSERT INTO candidates (name, nim, email, phone, division_id, portfolio_url, "
                    "motivation, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (clean["name"], clean["nim"], clean["email"], clean.get("phone", ""),
                     clean["division_id"], clean["portfolio_url"], clean["motivation"],
                     STATUS_TERDAFTAR, ts, ts),
                )
                add_history(db, cur.lastrowid, None, STATUS_TERDAFTAR,
                            "Pendaftaran diterima", clean["name"])
                row = fetch_candidate(db, cur.lastrowid)
        except sqlite3.IntegrityError:
            raise ApiError(409, "NIM ini sudah terdaftar di divisi tersebut")
        return ok(candidate_to_dict(row), 201)

    @app.route("/candidates/<int:candidate_id>", methods=["PUT", "PATCH"])
    def update_candidate(candidate_id):
        """Koreksi data pendaftar (hanya selama status masih 'Terdaftar')."""
        body = json_body()
        clean, errors = validate_candidate(body, partial=True)
        if errors:
            raise ApiError(400, "Validasi gagal", errors)
        if not clean:
            raise ApiError(400, "Tidak ada field yang diperbarui")
        try:
            with write_tx() as db:
                current = fetch_candidate(db, candidate_id)
                if current["status"] != STATUS_TERDAFTAR:
                    raise ApiError(409, f"Data tidak bisa diubah karena status sudah '{current['status']}'")
                if "division_id" in clean:
                    fetch_division(db, clean["division_id"])
                sets = ", ".join(f"{k} = ?" for k in clean)
                db.execute(
                    f"UPDATE candidates SET {sets}, updated_at = ? WHERE id = ?",
                    list(clean.values()) + [now_iso(), candidate_id],
                )
                row = fetch_candidate(db, candidate_id)
        except sqlite3.IntegrityError:
            raise ApiError(409, "NIM ini sudah terdaftar di divisi tersebut")
        return ok(candidate_to_dict(row))

    @app.route("/candidates/<int:candidate_id>/score", methods=["PUT", "PATCH"])
    def score_candidate(candidate_id):
        """Tim seleksi memberi nilai -> status otomatis menjadi 'Dinilai'."""
        body = json_body()
        errors = {}
        interview = parse_score(body, "score_interview", errors)
        portfolio = parse_score(body, "score_portfolio", errors)
        evaluator = _str(body, "evaluator")
        notes = _str(body, "notes") or ""
        if not isinstance(evaluator, str) or not 2 <= len(evaluator) <= 60:
            errors["evaluator"] = "Nama penilai wajib diisi (2–60 karakter)"
        if not isinstance(notes, str) or len(notes) > 500:
            errors["notes"] = "Catatan maksimal 500 karakter"
        if errors:
            raise ApiError(400, "Validasi gagal", errors)

        total = round(WEIGHT_INTERVIEW * interview + WEIGHT_PORTFOLIO * portfolio, 2)
        with write_tx() as db:
            current = fetch_candidate(db, candidate_id)
            if current["status"] not in (STATUS_TERDAFTAR, STATUS_DINILAI):
                raise ApiError(409, f"Kandidat sudah berstatus final '{current['status']}', tidak bisa dinilai ulang")
            db.execute(
                "UPDATE candidates SET score_interview = ?, score_portfolio = ?, score_total = ?, "
                "evaluator = ?, notes = ?, status = ?, updated_at = ? WHERE id = ?",
                (interview, portfolio, total, evaluator, notes, STATUS_DINILAI, now_iso(), candidate_id),
            )
            add_history(db, candidate_id, current["status"], STATUS_DINILAI,
                        f"Nilai total {total} ({recommendation_for(total)})", evaluator)
            row = fetch_candidate(db, candidate_id)
        return ok(candidate_to_dict(row))

    @app.route("/candidates/<int:candidate_id>/status", methods=["PUT", "PATCH"])
    def decide_candidate(candidate_id):
        """Keputusan akhir tim seleksi: Lulus / Tidak Lulus (cek kuota divisi)."""
        body = json_body()
        target = _str(body, "status")
        actor = _str(body, "evaluator") or _str(body, "actor") or ""
        note = _str(body, "note") or ""
        if target not in (STATUS_LULUS, STATUS_TIDAK_LULUS):
            raise ApiError(400, "Validasi gagal",
                           {"status": f"Harus '{STATUS_LULUS}' atau '{STATUS_TIDAK_LULUS}'"})
        with write_tx() as db:
            current = fetch_candidate(db, candidate_id)
            allowed = ALLOWED_DECISIONS[current["status"]]
            if target not in allowed:
                hint = ("Kandidat harus dinilai dulu lewat PUT /candidates/{id}/score"
                        if current["status"] == STATUS_TERDAFTAR else "Status sudah final")
                raise ApiError(409, f"Transisi '{current['status']}' → '{target}' tidak diizinkan. {hint}")
            if target == STATUS_LULUS:
                division = fetch_division(db, current["division_id"])
                accepted = db.execute(
                    "SELECT COUNT(*) FROM candidates WHERE division_id = ? AND status = ?",
                    (current["division_id"], STATUS_LULUS),
                ).fetchone()[0]
                if accepted >= division["quota"]:
                    raise ApiError(409, f"Kuota divisi {division['name']} sudah penuh ({division['quota']} orang)")
            db.execute("UPDATE candidates SET status = ?, updated_at = ? WHERE id = ?",
                       (target, now_iso(), candidate_id))
            add_history(db, candidate_id, current["status"], target, note, actor)
            row = fetch_candidate(db, candidate_id)
        return ok(candidate_to_dict(row))

    @app.delete("/candidates/<int:candidate_id>")
    def delete_candidate(candidate_id):
        with write_tx() as db:
            fetch_candidate(db, candidate_id)
            db.execute("DELETE FROM candidates WHERE id = ?", (candidate_id,))
        return ok({"deleted_id": candidate_id})

    # ---------------- statistik ringkas (dashboard UI) ----------------
    @app.get("/stats")
    def stats():
        db = get_db()
        by_status = {s: 0 for s in ALL_STATUSES}
        for r in db.execute("SELECT status, COUNT(*) AS n FROM candidates GROUP BY status"):
            by_status[r["status"]] = r["n"]
        return ok({"total": sum(by_status.values()), "by_status": by_status,
                   "passing_grade": PASSING_GRADE})

    return app


# Objek WSGI untuk gunicorn: `gunicorn app:app`
if os.environ.get("APP_SKIP_AUTOCREATE") != "1":
    app = create_app()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "5000")))
