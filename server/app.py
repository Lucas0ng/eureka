"""Eureka web: static site + single-user sync + web push reminders.

Run on the server:  uvicorn server.app:app --host 127.0.0.1 --port 8766
Settings come from environment variables (see deploy/eureka.env.example).
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import os
import re
import sqlite3
import threading
import time
from contextlib import asynccontextmanager, closing
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response

log = logging.getLogger("eureka")

ROOT = Path(__file__).resolve().parent.parent          # repo root: index.html, css/, js/ ...
DATA_DIR = Path(os.environ.get("EUREKA_DATA_DIR", ROOT / "data"))
PASSWORD = os.environ.get("EUREKA_PASSWORD", "")
SECRET = os.environ.get("EUREKA_SECRET", "")
ALLOWED_HOSTS = {h.strip().lower() for h in os.environ.get("EUREKA_ALLOWED_HOSTS", "eureka.lucasai.cn,127.0.0.1,localhost").split(",") if h.strip()}
TZ = ZoneInfo(os.environ.get("EUREKA_TZ", "Asia/Shanghai"))
PUSH_CONTACT = os.environ.get("EUREKA_PUSH_CONTACT", "https://eureka.lucasai.cn")
PUSH_ON = os.environ.get("EUREKA_PUSH", "1") == "1"
COOKIE = "eureka_session"
SESSION_DAYS = 180
DAY_START = 4   # the day turns at 04:00, same rule as js/app.js
MAX_DOC_BYTES = 4 * 1024 * 1024
CATCH_ALL = os.environ.get("EUREKA_CATCH_ALL", "22:30")   # one evening reminder for anything still open

# Only these files and folders of the repo are served; server/, deploy/, data/ and .git never are.
STATIC_DIRS = {"css", "js", "splash"}
STATIC_FILES = {
    "index.html", "manifest.json", "sw.js", "favicon.ico", "favicon-32.png", "apple-touch-icon.png",
    "icon-192.png", "icon-512.png", "icon-maskable-192.png", "icon-maskable-512.png",
}

_db_lock = threading.Lock()


# ---------------------------------------------------------------- storage

def db() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(DATA_DIR / "eureka.sqlite3", timeout=10)
    con.execute("PRAGMA journal_mode=WAL")
    return con


def init_db() -> None:
    with _db_lock, closing(db()) as con, con:
        con.execute("CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL, doc TEXT NOT NULL, updated_at REAL NOT NULL)")
        con.execute("CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, sub TEXT NOT NULL, created_at REAL NOT NULL)")
        con.execute("CREATE TABLE IF NOT EXISTS push_sent (day TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (day, tag))")
        con.execute("CREATE TABLE IF NOT EXISTS received (id TEXT PRIMARY KEY, at REAL NOT NULL)")
        con.execute("INSERT OR IGNORE INTO state (id, rev, doc, updated_at) VALUES (1, 0, '{}', ?)", (time.time(),))


def read_state() -> tuple[int, dict]:
    with closing(db()) as con:
        rev, doc = con.execute("SELECT rev, doc FROM state WHERE id = 1").fetchone()
    return rev, json.loads(doc)


def write_state(base_rev: int, doc: dict, ids: list[str] = []) -> int | None:
    """Save doc if nobody saved since base_rev. Returns the new rev, or None on conflict.
    ids name what was sent and are remembered in the same step, so a device whose answer got lost can ask
    whether it arrived."""
    raw = json.dumps(doc, ensure_ascii=False, separators=(",", ":"))
    with _db_lock, closing(db()) as con, con:
        cur = con.execute("UPDATE state SET rev = rev + 1, doc = ?, updated_at = ? WHERE id = 1 AND rev = ?", (raw, time.time(), base_rev))
        if cur.rowcount != 1:
            return None
        con.executemany("INSERT OR IGNORE INTO received (id, at) VALUES (?, ?)", [(i[:40], time.time()) for i in ids if i])
        con.execute("DELETE FROM received WHERE at < ?", (time.time() - 90 * 86400,))
        return con.execute("SELECT rev FROM state WHERE id = 1").fetchone()[0]


def received(ids: list[str]) -> list[str]:
    ids = [i for i in ids if i][:50]
    with closing(db()) as con:
        return [i for i in ids if con.execute("SELECT 1 FROM received WHERE id = ?", (i,)).fetchone()]


# ---------------------------------------------------------------- auth

def _sign(payload: str) -> str:
    return hmac.new(SECRET.encode(), payload.encode(), hashlib.sha256).hexdigest()


def make_token() -> str:
    exp = str(int(time.time()) + SESSION_DAYS * 86400)
    return exp + "." + _sign(exp)


def _set_cookie(req: Request, resp: Response) -> None:
    resp.set_cookie(COOKIE, make_token(), max_age=SESSION_DAYS * 86400, httponly=True,
                    secure=req.headers.get("x-forwarded-proto", req.url.scheme) == "https", samesite="lax", path="/")


def renew_login(req: Request, resp: Response) -> None:
    """Someone who keeps using the app never gets signed out: refresh the cookie once it is a month old."""
    token = req.cookies.get(COOKIE)
    if token_ok(token) and int(token.split(".", 1)[0]) - time.time() < (SESSION_DAYS - 30) * 86400:
        _set_cookie(req, resp)


def token_ok(token: str | None) -> bool:
    if not token or not SECRET or "." not in token:
        return False
    exp, sig = token.split(".", 1)
    if not exp.isdigit() or int(exp) < time.time():
        return False
    return hmac.compare_digest(sig, _sign(exp))


def require_login(req: Request) -> None:
    if not token_ok(req.cookies.get(COOKIE)):
        raise HTTPException(401, "请先登录")


_fails: dict[str, list[float]] = {}


def _client_ip(req: Request) -> str:
    peer = req.client.host if req.client else ""
    if peer in ("127.0.0.1", "::1"):
        parts = [p.strip() for p in (req.headers.get("x-forwarded-for") or "").split(",") if p.strip()]
        if parts:
            return parts[-1]
    return peer or "?"


def _too_many(ip: str) -> bool:
    now = time.time()
    recent = [t for t in _fails.get(ip, []) if now - t < 900]
    _fails[ip] = recent
    return len(recent) >= 8


# ---------------------------------------------------------------- push

def _vapid_paths() -> tuple[Path, Path]:
    return DATA_DIR / "vapid_private.pem", DATA_DIR / "vapid_public.txt"


def vapid_public_key() -> str:
    """Create the VAPID key pair on first use; return the public key for the browser."""
    priv, pub = _vapid_paths()
    if not priv.exists():
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric import ec
        key = ec.generate_private_key(ec.SECP256R1())
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        priv.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        os.chmod(priv, 0o600)
        raw = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        pub.write_text(base64.urlsafe_b64encode(raw).decode().rstrip("="))
    return pub.read_text().strip()


def send_push(payload: dict) -> tuple[int, int]:
    """Send to every saved subscription; drop ones the push service says are gone.
    Returns (delivered, failed for now)."""
    from pywebpush import WebPushException, webpush
    priv, _ = _vapid_paths()
    vapid_public_key()
    with closing(db()) as con:
        subs = con.execute("SELECT endpoint, sub FROM push_subs").fetchall()
    sent = failed = 0
    for endpoint, sub in subs:
        try:
            webpush(json.loads(sub), json.dumps(payload, ensure_ascii=False), vapid_private_key=str(priv),
                    vapid_claims={"sub": PUSH_CONTACT}, ttl=3600, timeout=10)
            sent += 1
        except WebPushException as e:
            code = getattr(e.response, "status_code", None)
            if code in (404, 410):
                with _db_lock, closing(db()) as con, con:
                    con.execute("DELETE FROM push_subs WHERE endpoint = ?", (endpoint,))
            else:
                failed += 1
                log.warning("push failed: %s", e)
        except Exception as e:  # network trouble must not stop the scheduler
            failed += 1
            log.warning("push failed: %s", e)
    return sent, failed


def day_key(d: datetime) -> str:
    return d.strftime("%Y-%m-%d")


def _mins(hhmm: str) -> int | None:
    """Minutes into the day; a time before DAY_START belongs to the end of the day."""
    try:
        h, m = hhmm.split(":")
        v = int(h) * 60 + int(m)
    except (ValueError, AttributeError):
        return None
    if not 0 <= v < 24 * 60:
        return None
    return v + 24 * 60 if v < DAY_START * 60 else v


def due_reminders(doc: dict, now: datetime, already: set[str]) -> list[tuple[str, dict]]:
    """Which reminders to send now. Each habit once, only after its time and only if not done today;
    plus one in the evening for the habits whose time was before it and that are still open.
    Nothing is sent more than two hours late."""
    daily = doc.get("daily") or {}
    if not (daily.get("settings") or {}).get("pushOn", True):
        return []
    done = (daily.get("checks") or {}).get(day_key(now - timedelta(hours=DAY_START))) or {}
    now_m = _mins(f"{now.hour}:{now.minute}")
    open_now = []
    for h in daily.get("habits") or []:
        if not isinstance(h, dict) or h.get("archived") or not h.get("remind", True) or str(h.get("id")) in done:
            continue
        t = _mins(h.get("time") or "")
        if t is not None and t <= now_m:
            open_now.append((t, h))
    out: list[tuple[str, dict]] = []
    for t, h in open_now:
        tag = "h:" + str(h.get("id"))
        if now_m - t <= 120 and tag not in already:
            out.append((tag, {"title": (h.get("name") or "今天的事") + " 还没做", "body": h.get("min") or "", "tag": "eureka-" + str(h.get("id")), "url": "/"}))
    ca = _mins(CATCH_ALL)
    if ca is not None and 0 <= now_m - ca <= 120 and "all" not in already:
        fresh = {tag for tag, _ in out}
        left = [h for t, h in open_now if t < ca and "h:" + str(h.get("id")) not in fresh]
        if left:
            names = "、".join(h.get("name") or "" for h in left)
            out.append(("all", {"title": "今天还剩 " + str(len(left)) + " 件", "body": names + "。只做最小版本也算。", "tag": "eureka-all", "url": "/"}))
    return out


def reminder_tick(now: datetime | None = None) -> int:
    now = now or datetime.now(TZ)
    today = day_key(now - timedelta(hours=DAY_START))
    with closing(db()) as con:
        if not con.execute("SELECT 1 FROM push_subs LIMIT 1").fetchone():
            return 0
        already = {r[0] for r in con.execute("SELECT tag FROM push_sent WHERE day = ?", (today,))}
    _, doc = read_state()
    n = 0
    for tag, payload in due_reminders(doc, now, already):
        sent, failed = send_push(payload)
        n += sent
        if sent or not failed:   # otherwise the next minute tries again
            with _db_lock, closing(db()) as con, con:
                con.execute("INSERT OR IGNORE INTO push_sent (day, tag) VALUES (?, ?)", (today, tag))
    with _db_lock, closing(db()) as con, con:
        con.execute("DELETE FROM push_sent WHERE day < ?", (day_key(now - timedelta(days=7)),))
    return n


async def reminder_loop() -> None:
    while True:
        try:
            await asyncio.to_thread(reminder_tick)
        except Exception:
            log.exception("reminder tick failed")
        await asyncio.sleep(60 - time.time() % 60 + 2)


# ---------------------------------------------------------------- app

@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    if not PASSWORD or len(SECRET) < 32:
        log.warning("EUREKA_PASSWORD or EUREKA_SECRET (32+ chars) is not set: login is disabled")
    task = asyncio.create_task(reminder_loop()) if PUSH_ON else None
    yield
    if task:
        task.cancel()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def guard(request: Request, call_next):
    host = (request.headers.get("host") or "").split(":")[0].lower()
    if host not in ALLOWED_HOSTS:
        return JSONResponse({"error": "bad host"}, status_code=403)
    if request.method not in ("GET", "HEAD") and request.url.path.startswith("/api/"):
        sfs = (request.headers.get("sec-fetch-site") or "").lower()
        if sfs and sfs not in ("same-origin", "none"):
            return JSONResponse({"error": "cross-site"}, status_code=403)
        if request.headers.get("x-eureka") != "1":   # simple CSRF guard: forms can't set custom headers
            return JSONResponse({"error": "missing header"}, status_code=403)
    resp = await call_next(request)
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    if request.url.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    return resp


async def read_json(req: Request) -> dict:
    body = await req.body()
    if len(body) > MAX_DOC_BYTES:
        raise HTTPException(413, "数据太大")
    try:
        data = json.loads(body or b"{}")
    except ValueError:
        raise HTTPException(400, "不是 JSON")
    if not isinstance(data, dict):
        raise HTTPException(400, "格式不对")
    return data


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/me")
def me(req: Request, resp: Response):
    renew_login(req, resp)
    return {"loggedIn": token_ok(req.cookies.get(COOKIE)), "loginEnabled": bool(PASSWORD and len(SECRET) >= 32)}


@app.post("/api/login")
async def login(req: Request):
    ip = _client_ip(req)
    if _too_many(ip):
        raise HTTPException(429, "试错太多次，15 分钟后再试")
    data = await read_json(req)
    if not PASSWORD or len(SECRET) < 32:
        raise HTTPException(503, "服务器还没设置密码")
    given = str(data.get("password") or "")
    if not hmac.compare_digest(given.encode(), PASSWORD.encode()):
        _fails.setdefault(ip, []).append(time.time())
        raise HTTPException(401, "密码不对")
    resp = JSONResponse({"ok": True})
    _set_cookie(req, resp)
    return resp


@app.post("/api/logout")
def logout():
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(COOKIE, path="/")
    return resp


@app.get("/api/state")
def get_state(req: Request, resp: Response, have: int = -1, sent: str = ""):
    """have: the version the device already holds; if nothing changed since, the document is not sent again.
    sent: ids of requests it got no answer to; got lists the ones that did arrive."""
    require_login(req)
    renew_login(req, resp)
    rev, doc = read_state()
    if rev == have:
        return {"rev": rev, "same": True}
    return {"rev": rev, "doc": doc, "got": received(sent.split(","))}


@app.put("/api/state")
async def put_state(req: Request):
    require_login(req)
    data = await read_json(req)
    doc = data.get("doc")
    base = data.get("baseRev")
    if not isinstance(doc, dict) or not isinstance(base, int):
        raise HTTPException(400, "格式不对")
    rev = write_state(base, doc, [str(data.get("id") or "")])
    if rev is None:
        cur, cur_doc = read_state()
        return JSONResponse({"error": "conflict", "rev": cur, "doc": cur_doc}, status_code=409)
    return {"rev": rev}


@app.post("/api/checks")
async def post_checks(req: Request):
    """Check-ins of one day, sent as the app is being closed: {day, checks: {habit: {id, rec, was, unless}}}.
    rec is the record, or null for a cancelled one. was: the records of this device that may be here;
    a different one came from another device and is left for the full sync, which merges.
    unless: earlier requests with the same content; if one of them arrived, this is old news."""
    require_login(req)
    data = await read_json(req)
    day, checks = data.get("day"), data.get("checks")
    if not isinstance(day, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", day) or not isinstance(checks, dict) or len(checks) > 50:
        raise HTTPException(400, "格式不对")
    for _ in range(5):
        rev, doc = read_state()
        if rev == 0:
            raise HTTPException(409, "还没有同步过")
        days = doc.setdefault("daily", {}).setdefault("checks", {})
        today = dict(days.get(day) or {})
        ids = []
        for hid, c in checks.items():
            c = c if isinstance(c, dict) else {}
            cur, rec = today.get(hid), c.get("rec")
            if (cur is not None and cur != rec and cur not in (c.get("was") or [])) or received([str(i) for i in c.get("unless") or []]):
                continue
            ids.append(str(c.get("id") or ""))
            if isinstance(rec, dict):
                today[hid] = rec
            else:
                today.pop(hid, None)
        if today:
            days[day] = today
        else:
            days.pop(day, None)
        if not ids:
            return {"rev": rev}
        new = write_state(rev, doc, ids)
        if new is not None:
            return {"rev": new}
    raise HTTPException(409, "稍后再试")


@app.get("/api/push/key")
def push_key(req: Request):
    require_login(req)
    return {"key": vapid_public_key()}


@app.post("/api/push/subscribe")
async def push_subscribe(req: Request):
    require_login(req)
    sub = (await read_json(req)).get("sub")
    if not isinstance(sub, dict) or not str(sub.get("endpoint", "")).startswith("https://"):
        raise HTTPException(400, "订阅信息不对")
    with _db_lock, closing(db()) as con, con:
        con.execute("INSERT OR REPLACE INTO push_subs (endpoint, sub, created_at) VALUES (?, ?, ?)",
                    (sub["endpoint"], json.dumps(sub), time.time()))
    return {"ok": True}


@app.post("/api/push/test")
async def push_test(req: Request):
    require_login(req)
    sent, _ = await asyncio.to_thread(send_push, {"title": "Eureka", "body": "提醒打开了。到点还没做才会提醒你。", "tag": "eureka-test", "url": "/"})
    return {"sent": sent}


def _etag(target: Path) -> str:
    st = target.stat()
    return f'"{st.st_mtime_ns:x}-{st.st_size:x}"'


def sw_script() -> str:
    """sw.js with a cache name made from the files it caches: a changed file is a new version by itself."""
    files = [ROOT / f for f in STATIC_FILES] + [p for d in ("css", "js") for p in (ROOT / d).rglob("*")]
    sig = "|".join(f"{p.relative_to(ROOT)}{_etag(p)}" for p in sorted(files) if p.is_file())
    return (ROOT / "sw.js").read_text().replace("eureka-dev", "eureka-" + hashlib.sha256(sig.encode()).hexdigest()[:12])


@app.get("/{path:path}")
def static(path: str, req: Request):
    path = path or "index.html"
    parts = Path(path).parts
    ok = (len(parts) == 1 and parts[0] in STATIC_FILES) or (len(parts) >= 2 and parts[0] in STATIC_DIRS)
    target = (ROOT / path).resolve()
    if not ok or ".." in parts or not target.is_relative_to(ROOT) or not target.is_file():
        if "." not in parts[-1]:          # unknown page → the app
            target = ROOT / "index.html"
        else:
            raise HTTPException(404, "没有这个文件")
    # Always ask the server whether a file changed; unchanged ones cost only the question.
    if target.name == "sw.js":
        return Response(sw_script(), media_type="text/javascript", headers={"Cache-Control": "no-cache"})
    headers = {"Cache-Control": "no-cache", "ETag": _etag(target)}
    if headers["ETag"] in (req.headers.get("if-none-match") or ""):
        return Response(status_code=304, headers=headers)
    return FileResponse(target, headers=headers)
