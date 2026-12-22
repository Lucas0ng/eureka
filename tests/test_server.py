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


def test_state_have(client):
    c, _ = client
    c.post("/api/login", json={"password": "correct horse"})
    c.put("/api/state", json={"baseRev": 0, "doc": {"st": {"pts": 5}}})
    assert c.get("/api/state?have=1").json() == {"rev": 1, "same": True}
    assert c.get("/api/state?have=0").json()["doc"]["st"]["pts"] == 5


def test_login_renews(client):
    c, m = client
    c.post("/api/login", json={"password": "correct horse"})
    assert "set-cookie" not in c.get("/api/me").headers
    exp = str(int(m.time.time()) + 100 * 86400)
    c.cookies.clear()
    r = c.get("/api/me", headers={"cookie": f"{m.COOKIE}={exp}.{m._sign(exp)}"})
    assert r.json()["loggedIn"] and m.COOKIE in r.headers["set-cookie"]


def test_checks_on_leaving(client):
    c, _ = client
    kor, med = {"at": 1}, {"at": 2}
    body = {"day": "2026-12-14", "checks": {"h-kor": {"id": "a1", "rec": kor, "was": []}}}
    day = lambda: c.get("/api/state").json()["doc"]["daily"]["checks"].get("2026-12-14")
    send = lambda i, **checks: c.post("/api/checks", json={"day": "2026-12-14", "checks": {"h-kor": {"id": i, **checks}}})
    assert c.post("/api/checks", json=body).status_code == 401
    c.post("/api/login", json={"password": "correct horse"})
    assert c.post("/api/checks", json=body).status_code == 409      # nothing synced yet
    c.put("/api/state", json={"id": "p1", "baseRev": 0, "doc": {"daily": {"checks": {"2026-12-14": {"h-med": med}}}}})
    assert c.post("/api/checks", json=body).status_code == 200
    assert day() == {"h-kor": kor, "h-med": med}
    # a device that got no answer can ask what arrived
    assert c.get("/api/state?sent=p1,zz,a1").json()["got"] == ["p1", "a1"]
    # a cancel only removes this device's own record
    send("a2", rec=None, was=[{"at": 99}])
    assert "h-kor" in day() and c.get("/api/state?sent=a2").json()["got"] == []
    send("a3", rec=None, was=[kor])
    assert day() == {"h-med": med}
    # the same news again, after it arrived and was cancelled elsewhere, does not bring it back
    send("a4", rec=kor, was=[], unless=["a0", "a1"])
    assert day() == {"h-med": med}
    assert c.post("/api/checks", json={"day": "x", "checks": {}}).status_code == 400


def test_worker_version_follows_files(client, tmp_path, monkeypatch):
    c, m = client
    first = c.get("/sw.js").text
    assert "eureka-dev" not in first and first == c.get("/sw.js").text
    for f in ("css", "js"):
        (tmp_path / "site" / f).mkdir(parents=True)
    for f in ("sw.js", "index.html", "js/app.js"):
        (tmp_path / "site" / f).write_text((m.ROOT / f).read_text())
    monkeypatch.setattr(m, "ROOT", tmp_path / "site")
    before = m.sw_script()
    (tmp_path / "site/js/app.js").write_text("changed")
    assert m.sw_script() != before


def test_worker_caches_every_page_file(client):
    """A script or stylesheet used by index.html but missing from sw.js would break the app offline."""
    import re
    _, m = client
    page = (m.ROOT / "index.html").read_text()
    used = set(re.findall(r'(?:src|href)="((?:js|css)/[^"]+)"', page))
    listed = re.findall(r"^  '([^']+)'", (m.ROOT / "sw.js").read_text(), re.M)
    assert used and used <= set(listed)
    assert all((m.ROOT / f).is_file() for f in listed if f != "./")


def test_unchanged_file_is_304(client):
    c, _ = client
    r = c.get("/js/app.js")
    assert r.headers["cache-control"] == "no-cache"
    assert c.get("/js/app.js", headers={"if-none-match": r.headers["etag"]}).status_code == 304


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


def test_reminders_after_midnight(client):
    _, m = client
    doc = {"daily": {"habits": [{"id": "h-med", "name": "冥想", "time": "23:00"}, {"id": "h-late", "name": "拉伸", "time": "00:30"}],
                     "checks": {"2026-12-14": {"h-med": {"at": 1}}}}}
    at = lambda d, h, mi: datetime(2026, 12, d, h, mi, tzinfo=m.TZ)
    # 00:40 on the 15th still belongs to the 14th: meditation is done, stretching is due
    assert [t for t, _ in m.due_reminders(doc, at(15, 0, 40), set())] == ["h:h-late"]
    assert m.due_reminders(doc, at(14, 23, 50), set()) == []
    # in the evening of the 15th it is a new day
    assert [t for t, _ in m.due_reminders(doc, at(15, 23, 0), set())] == ["h:h-med"]


def test_no_second_reminder_for_a_late_habit(client):
    _, m = client
    doc = {"daily": {"habits": [{"id": "h-med", "name": "冥想", "time": "23:00"}], "checks": {}}}
    now = lambda mi: datetime(2026, 12, 14, 23, mi, tzinfo=m.TZ)
    assert [t for t, _ in m.due_reminders(doc, now(0), set())] == ["h:h-med"]
    assert m.due_reminders(doc, now(1), {"h:h-med"}) == []


def test_failed_push_is_tried_again(client, monkeypatch):
    c, m = client
    c.post("/api/login", json={"password": "correct horse"})
    c.put("/api/state", json={"baseRev": 0, "doc": {"daily": {"habits": [{"id": "h", "name": "x", "time": "15:00"}]}}})
    c.post("/api/push/subscribe", json={"sub": {"endpoint": "https://push.example/1"}})
    results = [(0, 1), (1, 0)]
    calls = []
    monkeypatch.setattr(m, "send_push", lambda p: (calls.append(p), results[len(calls) - 1])[1])
    for mi in (0, 1, 2):
        m.reminder_tick(datetime(2026, 12, 14, 15, mi, tzinfo=m.TZ))
    assert len(calls) == 2


def test_habit_at_the_evening_summary_time(client):
    _, m = client
    doc = {"daily": {"habits": [{"id": "x", "name": "x", "time": "22:30"}], "checks": {}}}
    now = lambda mi: datetime(2026, 12, 14, 22, mi, tzinfo=m.TZ)
    assert [t for t, _ in m.due_reminders(doc, now(30), set())] == ["h:x"]
    assert m.due_reminders(doc, now(31), {"h:x"}) == []
