"""pip install -r server/requirements.txt httpx pytest && pytest tests/"""
import importlib
import os
import sys
from datetime import datetime
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("EUREKA_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("EUREKA_PASSWORD", "correct horse")
    monkeypatch.setenv("EUREKA_SECRET", "s" * 40)
    monkeypatch.setenv("EUREKA_PUSH", "0")
    monkeypatch.setenv("EUREKA_ALLOWED_HOSTS", "testserver")
    import server.app as appmod
    appmod = importlib.reload(appmod)
    from fastapi.testclient import TestClient
    with TestClient(appmod.app) as c:
        c.headers.update({"X-Eureka": "1"})
        yield c, appmod


def test_login_and_state(client):
    c, _ = client
    assert c.get("/api/me").json() == {"loggedIn": False, "loginEnabled": True}
    assert c.get("/api/state").status_code == 401
    assert c.post("/api/login", json={"password": "wrong"}).status_code == 401
    assert c.post("/api/login", json={"password": "correct horse"}).status_code == 200
    assert c.get("/api/me").json()["loggedIn"] is True
    s = c.get("/api/state").json()
    assert s["rev"] == 0
    r = c.put("/api/state", json={"baseRev": 0, "doc": {"st": {"pts": 5}}})
    assert r.status_code == 200 and r.json()["rev"] == 1
    stale = c.put("/api/state", json={"baseRev": 0, "doc": {"st": {"pts": 9}}})
    assert stale.status_code == 409
    assert stale.json()["rev"] == 1 and stale.json()["doc"]["st"]["pts"] == 5


def test_csrf_header_required(client):
    c, _ = client
    r = c.post("/api/login", json={"password": "correct horse"}, headers={"X-Eureka": "0"})
    assert r.status_code == 403


def test_bad_host(client):
    c, _ = client
    assert c.get("/api/health", headers={"host": "evil.example"}).status_code == 403


def test_static_allowlist(client):
    c, _ = client
    assert c.get("/").status_code == 200
    assert c.get("/js/daily.js").status_code == 200
    assert c.get("/server/app.py").status_code == 404
    assert c.get("/README.md").status_code == 404
    assert "<html" in c.get("/notes").text.lower()
    assert c.get("/sw.js").headers["cache-control"] == "no-cache"


def test_due_reminders(client):
    _, m = client
    doc = {"daily": {"habits": [
        {"id": "h-kor", "name": "多邻国韩语", "time": "22:00", "min": "1 课"},
        {"id": "h-med", "name": "冥想", "time": "23:00"},
        {"id": "h-talk", "name": "开口说英语", "time": "15:00"},
    ], "checks": {"2026-12-14": {"h-talk": {"at": 1}}}}}
    at = lambda h, mi: datetime(2026, 12, 14, h, mi, tzinfo=m.TZ)
    assert m.due_reminders(doc, at(21, 59), set()) == []
    tags = [t for t, _ in m.due_reminders(doc, at(22, 1), set())]
    assert tags == ["h:h-kor"]
    assert m.due_reminders(doc, at(22, 5), {"h:h-kor"}) == []
    # past the 22:30 catch-all, already reminded about korean: catch-all still lists it
    tags = [t for t, _ in m.due_reminders(doc, at(22, 40), {"h:h-kor"})]
    assert tags == ["all"]
    # done habits never remind
    doc["daily"]["checks"]["2026-12-14"]["h-kor"] = {"at": 2}
    assert m.due_reminders(doc, at(22, 40), {"h:h-kor"}) == []
    # turned off
    doc["daily"]["settings"] = {"pushOn": False}
    assert m.due_reminders(doc, at(23, 5), set()) == []
