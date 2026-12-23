"""Unit test backend — dijalankan di Stage 2 Jenkins (docker build --target test)."""
import os
import sys

import pytest

os.environ["APP_SKIP_AUTOCREATE"] = "1"
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import create_app  # noqa: E402


@pytest.fixture()
def client(tmp_path):
    app = create_app(str(tmp_path / "test.db"))
    app.testing = True
    return app.test_client()


def valid_payload(**overrides):
    data = {
        "name": "Kevin Raihan",
        "nim": "1101220001",
        "email": "kevin@student.telkomuniversity.ac.id",
        "phone": "081234567890",
        "division_id": 1,
        "portfolio_url": "https://github.com/kevin/portofolio",
        "motivation": "Ingin belajar manajemen acara skala besar.",
    }
    data.update(overrides)
    return data


def register(client, **overrides):
    return client.post("/register", json=valid_payload(**overrides))


def test_health_returns_container_id(client):
    res = client.get("/health")
    assert res.status_code == 200
    body = res.get_json()
    assert body["data"]["status"] == "ok"
    assert body["container_id"]
    assert res.headers["X-Handled-By"] == body["container_id"]


def test_divisions_seeded(client):
    res = client.get("/divisions")
    assert res.status_code == 200
    names = [d["name"] for d in res.get_json()["data"]]
    assert "Acara" in names and len(names) >= 6


def test_register_success_201(client):
    res = register(client)
    assert res.status_code == 201
    data = res.get_json()["data"]
    assert data["status"] == "Terdaftar"
    assert data["division_name"] == "Acara"


def test_register_validation_400(client):
    res = client.post("/register", json={"name": "A", "nim": "abc", "email": "x",
                                         "portfolio_url": "ftp://x", "motivation": "pendek"})
    assert res.status_code == 400
    details = res.get_json()["details"]
    for field in ("name", "nim", "email", "portfolio_url", "motivation", "division_id"):
        assert field in details


def test_register_invalid_json_400(client):
    res = client.post("/register", data="bukan json", content_type="application/json")
    assert res.status_code == 400


def test_register_unknown_division_404(client):
    assert register(client, division_id=999).status_code == 404


def test_register_duplicate_nim_same_division_409(client):
    assert register(client).status_code == 201
    assert register(client).status_code == 409
    # NIM sama di divisi lain tetap boleh
    assert register(client, division_id=2).status_code == 201


def test_get_candidate_404(client):
    assert client.get("/candidates/12345").status_code == 404


def test_full_workflow_terdaftar_dinilai_lulus(client):
    cid = register(client).get_json()["data"]["id"]

    # Tidak bisa langsung Lulus sebelum dinilai
    res = client.put(f"/candidates/{cid}/status", json={"status": "Lulus"})
    assert res.status_code == 409

    res = client.put(f"/candidates/{cid}/score", json={
        "score_interview": 90, "score_portfolio": 80, "evaluator": "Tim Seleksi A"})
    assert res.status_code == 200
    data = res.get_json()["data"]
    assert data["status"] == "Dinilai"
    assert data["score_total"] == 86.0  # 0.6*90 + 0.4*80
    assert data["recommendation"] == "Direkomendasikan lulus"

    res = client.put(f"/candidates/{cid}/status", json={"status": "Lulus", "evaluator": "Ketua"})
    assert res.status_code == 200
    assert res.get_json()["data"]["status"] == "Lulus"

    # Status final: tidak bisa dinilai ulang / diubah
    assert client.put(f"/candidates/{cid}/score", json={
        "score_interview": 10, "score_portfolio": 10, "evaluator": "X Y"}).status_code == 409
    assert client.put(f"/candidates/{cid}", json={"name": "Nama Baru"}).status_code == 409

    history = client.get(f"/candidates/{cid}").get_json()["data"]["history"]
    assert [h["to_status"] for h in history] == ["Terdaftar", "Dinilai", "Lulus"]
    assert all(h["handled_by"] for h in history)


def test_score_validation_400(client):
    cid = register(client).get_json()["data"]["id"]
    res = client.put(f"/candidates/{cid}/score", json={
        "score_interview": 150, "score_portfolio": "abc", "evaluator": ""})
    assert res.status_code == 400
    assert set(res.get_json()["details"]) == {"score_interview", "score_portfolio", "evaluator"}


def test_gugur_administrasi(client):
    cid = register(client).get_json()["data"]["id"]
    res = client.patch(f"/candidates/{cid}/status", json={"status": "Tidak Lulus", "note": "Berkas tidak lengkap"})
    assert res.status_code == 200
    assert res.get_json()["data"]["status"] == "Tidak Lulus"


def test_quota_enforced(client):
    div = client.post("/divisions", json={"name": "Divisi Mini", "quota": 1}).get_json()["data"]
    ids = []
    for nim in ("1101220101", "1101220102"):
        cid = register(client, nim=nim, division_id=div["id"]).get_json()["data"]["id"]
        client.put(f"/candidates/{cid}/score", json={
            "score_interview": 80, "score_portfolio": 80, "evaluator": "Tim"})
        ids.append(cid)
    assert client.put(f"/candidates/{ids[0]}/status", json={"status": "Lulus"}).status_code == 200
    res = client.put(f"/candidates/{ids[1]}/status", json={"status": "Lulus"})
    assert res.status_code == 409
    assert "Kuota" in res.get_json()["error"]


def test_update_candidate_while_terdaftar(client):
    cid = register(client).get_json()["data"]["id"]
    res = client.put(f"/candidates/{cid}", json={"name": "Kevin R. Adianto", "division_id": 3})
    assert res.status_code == 200
    data = res.get_json()["data"]
    assert data["name"] == "Kevin R. Adianto" and data["division_id"] == 3


def test_list_filter_and_delete(client):
    a = register(client, nim="1101220201").get_json()["data"]["id"]
    register(client, nim="1101220202", division_id=2)
    res = client.get("/candidates?division_id=1")
    assert res.get_json()["data"]["total"] == 1
    assert client.get("/candidates?status=Salah").status_code == 400
    assert client.get("/candidates?q=1101220202").get_json()["data"]["total"] == 1

    assert client.delete(f"/candidates/{a}").status_code == 200
    assert client.delete(f"/candidates/{a}").status_code == 404


def test_division_with_candidates_cannot_be_deleted(client):
    register(client)
    assert client.delete("/divisions/1").status_code == 409
    div = client.post("/divisions", json={"name": "Sementara", "quota": 2}).get_json()["data"]
    assert client.delete(f"/divisions/{div['id']}").status_code == 200


def test_unknown_endpoint_json_404(client):
    res = client.get("/tidak-ada")
    assert res.status_code == 404
    assert "error" in res.get_json()
