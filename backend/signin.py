"""Sign in with a company e-mail address and a one-time code. The first sign-in creates the account.
Only the exact domains in LOGIN_DOMAINS are accepted. Also holds the Super Admin's mail settings."""
import hashlib
import hmac
import os
import re
import secrets
import threading
import time
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

import db
import mailer
import main as m
from db import audit, insert, q1, x

router = APIRouter()
DOMAINS = tuple(d.strip().lower() for d in os.getenv("LOGIN_DOMAINS", "sprindia.com,sprrg.com").split(",") if d.strip())
SENDER = os.getenv("MAIL_SENDER", "customercare@sprindia.com").strip()   # filled in on the settings page until mail is set up
MINUTES, TRIES, WAIT = 10, 5, 60                  # code life, wrong tries per code, seconds between codes
PER_HOUR, PER_DAY, IP_HOUR = 5, 20, 60            # codes per address; codes per network address (an office can share one)
_sent: dict = {}
_lock = threading.Lock()


class CodeAsk(BaseModel):
    email: str


class CodeCheck(BaseModel):
    email: str
    code: str


def company_email(v: str) -> str:
    """The lower-case address, or 400. No '+' tags: they reach the same mailbox and would make second accounts."""
    e = v.strip().lower()
    local, _, domain = e.rpartition("@")
    if domain not in DOMAINS:
        raise HTTPException(400, "Use your company e-mail address, ending in " + " or ".join("@" + d for d in DOMAINS))
    if not re.fullmatch(r"[a-z0-9](?:[a-z0-9._'-]{0,62}[a-z0-9])?", local) or ".." in local:
        raise HTTPException(400, "That e-mail address does not look right")
    return e


def _hash(email: str, code: str) -> str:
    return hmac.new(m.JWT_SECRET.encode(), f"{email}|{code}".encode(), hashlib.sha256).hexdigest()


def _spend(key: str, limits):
    """Counts one code request, or 429."""
    now = time.time()
    if len(_sent) > 5000:
        for k in [k for k, v in _sent.items() if now - v[-1] > 86400]:
            del _sent[k]
    past = [t for t in _sent.get(key, []) if now - t < 86400]
    for count, secs in limits:
        if sum(now - t < secs for t in past) >= count:
            raise HTTPException(429, "Too many codes were asked for. Wait a while and try again")
    _sent[key] = past + [now]


@router.get("/api/auth/options")
def options():
    return {"email": mailer.configured(), "domains": DOMAINS}


@router.post("/api/auth/code")
def ask_code(b: CodeAsk, request: Request):
    email, now = company_email(b.email), int(time.time())
    if not mailer.configured():
        raise HTTPException(503, "Sign-in by e-mail is not set up yet. Use your username and password")
    with _lock:
        row = q1("SELECT sent_at FROM login_codes WHERE email=:e", e=email)
        if row and now - row["sent_at"] < WAIT:
            raise HTTPException(429, f"A code was just sent. You can ask for another in {WAIT - (now - row['sent_at'])} seconds")
        _spend("ip " + (request.client.host if request.client else ""), ((IP_HOUR, 3600),))
        _spend(email, ((PER_HOUR, 3600), (PER_DAY, 86400)))
        code = f"{secrets.randbelow(10 ** 6):06d}"
        x("DELETE FROM login_codes WHERE email=:e OR expires_at<:n", e=email, n=now)
        insert(db.login_codes, email=email, code_hash=_hash(email, code), tries=0, sent_at=now, expires_at=now + MINUTES * 60)
    try:
        mailer.send_code(email, code, MINUTES)
    except mailer.MailError as e:
        print("sign-in code not sent:", e)
        x("DELETE FROM login_codes WHERE email=:e AND code_hash=:h", e=email, h=_hash(email, code))
        raise HTTPException(502, "The code could not be e-mailed. Try again in a minute, or use your username and password")
    return {"ok": True, "minutes": MINUTES, "wait": WAIT}


def _new_user(email: str) -> dict:
    local, domain = email.split("@")
    base = re.sub(r"[^a-z0-9._-]", "", local)[:30]
    base = base if len(base) >= 3 else f"{base}.{domain.split('.')[0]}"
    name, n = base, 1
    while q1("SELECT id FROM users WHERE LOWER(username)=:u", u=name):
        n += 1
        name = f"{base}{n}"
    full = " ".join(w.capitalize() for w in re.split(r"[._-]+", local) if w)
    count = q1("SELECT COUNT(*) AS n FROM users")["n"]
    uid = insert(db.users, username=name, name=full, email=email, pw_hash=m.NO_PASSWORD, role="user",
                 pastel_color=m.PASTELS[count % len(m.PASTELS)], is_active=1, token_ver=1)
    audit(uid, "user_self_signup", details=email)
    return q1("SELECT * FROM users WHERE id=:i", i=uid)


@router.post("/api/auth/code/verify")
def verify(b: CodeCheck):
    email, code = company_email(b.email), re.sub(r"\s", "", b.code)
    with _lock:
        row = q1("SELECT * FROM login_codes WHERE email=:e", e=email)
        if not row or row["expires_at"] < time.time():
            raise HTTPException(400, "That code has expired. Ask for a new one")
        if row["tries"] >= TRIES:
            raise HTTPException(400, "Too many wrong codes. Ask for a new one")
        if not hmac.compare_digest(row["code_hash"], _hash(email, code)):
            x("UPDATE login_codes SET tries=tries+1 WHERE email=:e", e=email)
            raise HTTPException(400, "That code is not right. Check the latest mail and try again")
        x("DELETE FROM login_codes WHERE email=:e", e=email)
        u = q1("SELECT * FROM users WHERE LOWER(email)=:e ORDER BY is_active DESC, id", e=email)
        new = not u
        u = u or _new_user(email)
    if not u["is_active"]:
        raise HTTPException(403, "This account has been turned off. Ask the Super Admin")
    audit(u["id"], "login_code")
    if new:
        threading.Thread(target=mailer.send_welcome, args=(u["name"], email, u["username"]), daemon=True).start()
    return {"token": m.make_token(u), "user": m.public_user(u), "new": new}


# ---------------------------------------------------------------- Super Admin: how mail is sent
class MailIn(BaseModel):
    mode: str
    sender: str
    tenant: str = ""
    client_id: str = ""
    host: str = ""
    port: int = 587
    security: str = "starttls"
    user: str = ""
    secret: Optional[str] = None                  # left out: keep the saved one


@router.get("/api/admin/mail")
def mail_get(a: dict = Depends(m.sa_only)):
    c = mailer.settings()
    own = not c.get("shared")
    return {"on": bool(c), "mode": c.get("mode", "graph"), "sender": c.get("from", SENDER), "shared": not own, "shared_ready": bool(mailer.shared()),
            "tenant": c.get("tenant", "") if own else "", "client_id": c.get("client_id", "") if own else "",
            "host": c.get("host", "smtp.office365.com"), "port": c.get("port", 587), "security": c.get("security", "starttls"),
            "user": c.get("user", SENDER), "has_secret": own and bool(c.get("secret")), "domains": DOMAINS}


@router.put("/api/admin/mail")
def mail_put(b: MailIn, a: dict = Depends(m.sa_only)):
    sender, old = b.sender.strip(), mailer.settings()
    if not re.fullmatch(r"[A-Za-z0-9._'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+", sender):
        raise HTTPException(400, "The sender must be a full e-mail address")
    if b.mode == "shared":
        if not mailer.shared():
            raise HTTPException(400, "The Purchase app's Microsoft 365 details were not found on this server")
        mailer.save({"mode": "graph", "shared": True, "from": sender})
        audit(a["id"], "mail_settings", details="shared with Purchase")
        return {"ok": True}
    old = {} if old.get("shared") else old
    if b.mode == "graph":
        c = {"mode": "graph", "tenant": b.tenant.strip(), "client_id": b.client_id.strip()}
        if not all(re.fullmatch(r"[A-Za-z0-9.-]+", v) for v in (c["tenant"], c["client_id"])):
            raise HTTPException(400, "Enter the tenant ID and the application ID")
        same = ("mode", "tenant", "client_id")
    elif b.mode == "smtp":
        c = {"mode": "smtp", "host": b.host.strip(), "port": b.port, "security": b.security, "user": b.user.strip()}
        if not re.fullmatch(r"[A-Za-z0-9.-]+", c["host"]) or not 0 < b.port < 65536 or b.security not in ("", "starttls", "ssl"):
            raise HTTPException(400, "Check the mail server, port and security")
        if c["user"] and not b.security:
            raise HTTPException(400, "A mailbox password needs STARTTLS or SSL")
        same = ("mode", "host", "port", "security", "user")
    else:
        raise HTTPException(400, "Unknown way to send mail")
    # A saved secret is never sent to a different server or account.
    c["secret"] = b.secret or (old.get("secret", "") if all(old.get(k) == c[k] for k in same) else "")
    if not c["secret"] and (b.mode == "graph" or c["user"]):
        raise HTTPException(400, "Enter the secret" if b.mode == "graph" else "Enter the mailbox password")
    mailer.save({**c, "from": sender})
    audit(a["id"], "mail_settings", details=b.mode)
    return {"ok": True}


@router.delete("/api/admin/mail")
def mail_off(a: dict = Depends(m.sa_only)):
    mailer.turn_off()
    audit(a["id"], "mail_settings", details="off")
    return {"ok": True}


@router.post("/api/admin/mail/test")
def mail_test(b: CodeAsk, a: dict = Depends(m.sa_only)):
    try:
        mailer.send_test(company_email(b.email))
    except mailer.MailError as e:
        raise HTTPException(400, str(e))
    return {"ok": True}
