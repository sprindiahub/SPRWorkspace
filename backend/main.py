"""SPR Workspace - API. Internal task discussions: sticky-note threads, participants, notifications, archive.
Login is JWT (same pattern as the other SPR apps) and the SPR App Hub can sign users in with one click (/sso.html)."""
import os
import re
import secrets
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import List, Optional

import bcrypt
import jwt
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import db
import mailer
from db import audit, insert, q, q1, x

JWT_SECRET = os.getenv("JWT_SECRET", "dev-secret-change-me")
SESSION_DAYS = int(os.getenv("SESSION_DAYS", "90"))      # renewed while the app is used, so people stay signed in
NO_PASSWORD = "!"                                        # accounts made by an e-mail code have no password until the Super Admin sets one
PRIORITIES = ("Low", "Medium", "High", "Urgent")
PASTELS = ["#FFDFD3", "#E2F0CB", "#B5EAD7", "#C7CEEA", "#FFFFD1", "#FFDAC1", "#F3D1F4", "#D4F0F0"]
bearer = HTTPBearer(auto_error=False)

app = FastAPI(title="SPR Workspace", version="2.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


# ---------------------------------------------------------------- security
def hash_pw(pw: str) -> str:
    return bcrypt.hashpw(pw.encode(), bcrypt.gensalt()).decode()


def check_pw(pw: str, h: str) -> bool:
    try:
        return bcrypt.checkpw(pw.encode(), h.encode())
    except ValueError:
        return False


def make_token(u: dict) -> str:
    now = datetime.utcnow()
    return jwt.encode({"sub": u["username"], "uid": u["id"], "tv": u["token_ver"], "iat": now, "exp": now + timedelta(days=SESSION_DAYS)}, JWT_SECRET, algorithm="HS256")


def public_user(u: dict) -> dict:
    return {"id": u["id"], "username": u["username"], "name": u["name"], "email": u.get("email"),
            "role": u["role"], "title": u.get("title"), "department_id": u.get("department_id"), "pastel_color": u["pastel_color"],
            "phone": u.get("phone"), "photo": u.get("photo"), "status_msg": u.get("status_msg")}


def user_of(token: Optional[str]) -> dict:
    if not token:
        raise HTTPException(401, "Not signed in")
    try:
        p = jwt.decode(token, JWT_SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(401, "Session expired")
    # By id: a long sign-in must never follow a username that was later given to somebody else.
    row = q1("SELECT * FROM users WHERE id=:i", i=p["uid"]) if "uid" in p else q1("SELECT * FROM users WHERE username=:u", u=p["sub"])
    if not row or not row["is_active"] or row["token_ver"] != p["tv"]:
        raise HTTPException(401, "Session no longer valid")
    return row


def signed_in(cred: HTTPAuthorizationCredentials = Depends(bearer)) -> dict:
    return user_of(cred.credentials if cred else None)


def sa_only(u: dict = Depends(signed_in)) -> dict:
    if u["role"] != "superadmin":
        raise HTTPException(403, "Super Admin only")
    return u


_TS = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$")


def iso(v):
    if isinstance(v, datetime):
        return v.isoformat() + "Z"
    if isinstance(v, str) and _TS.match(v):      # SQLite hands raw text queries back as strings
        return v.replace(" ", "T") + "Z"
    return v


def clean(rows):
    """Datetimes -> ISO strings (UTC, with Z) so the browser shows local time."""
    one = isinstance(rows, dict)
    out = [{k: iso(v) for k, v in r.items()} for r in ([rows] if one else rows)]
    return out[0] if one else out


def clean_deep(v):
    """Like clean(), but walks nested dicts and lists (chat lists carry nested objects)."""
    if isinstance(v, dict):
        return {k: clean_deep(i) for k, i in v.items()}
    if isinstance(v, list):
        return [clean_deep(i) for i in v]
    return iso(v)


@app.on_event("startup")
def startup():
    db.init_schema()
    if not q1("SELECT id FROM users LIMIT 1"):
        pw = os.getenv("ADMIN_PASSWORD") or secrets.token_urlsafe(9)
        insert(db.users, username="superadmin", name="Super Admin", title="Super Admin", email=None, pw_hash=hash_pw(pw), role="superadmin",
               pastel_color=PASTELS[3], is_active=1, token_ver=1)
        if not os.getenv("ADMIN_PASSWORD"):
            (db.BASE / "data").mkdir(exist_ok=True)
            (db.BASE / "data" / "first_admin_password.txt").write_text(
                f"username: superadmin\npassword: {pw}\n(delete this file after the first login and change the password)\n",
                encoding="utf8")


# ---------------------------------------------------------------- auth
class Login(BaseModel):
    username: str
    password: str


class PwChange(BaseModel):
    current: str
    new: str


def _check_new_pw(pw: str):
    if len(pw) < 8 or not re.search(r"[A-Za-z]", pw) or not re.search(r"\d", pw):
        raise HTTPException(400, "Password must be at least 8 characters with letters and numbers")


_fails: dict = {}                       # wrong-password times per username and address


@app.post("/api/auth/login")
def login(b: Login, request: Request):
    name = b.username.strip()
    key = (name.lower(), request.client.host if request.client else "")
    now = time.time()
    tries = [t for t in _fails.get(key, []) if now - t < 300]
    if len(tries) >= 10:
        raise HTTPException(429, "Too many wrong passwords. Wait five minutes and try again")
    u = q1("SELECT * FROM users WHERE username=:u", u=name) or q1("SELECT * FROM users WHERE LOWER(username)=:u", u=name.lower())
    if not u or not u["is_active"] or not check_pw(b.password, u["pw_hash"]):
        if len(_fails) > 5000:
            _fails.clear()
        _fails[key] = tries + [now]
        raise HTTPException(401, "Wrong username or password")
    _fails.pop(key, None)
    audit(u["id"], "login")
    t = make_token(u)
    return {"token": t, "access_token": t, "user": public_user(u)}


@app.get("/api/auth/me")
def me(u: dict = Depends(signed_in), cred: HTTPAuthorizationCredentials = Depends(bearer)):
    """Hands back a fresh token once a day, so someone who keeps using the app is never asked to sign in again."""
    born = jwt.decode(cred.credentials, options={"verify_signature": False}).get("iat", 0)
    return {"user": public_user(u), "token": make_token(u) if time.time() - born > 86400 else None}


@app.post("/api/auth/password")
def change_password(b: PwChange, u: dict = Depends(signed_in)):
    if u["pw_hash"] == NO_PASSWORD:
        raise HTTPException(400, "You sign in with a code sent to your e-mail, so there is no password to change. The Super Admin can set one for you")
    if not check_pw(b.current, u["pw_hash"]):
        raise HTTPException(400, "Current password is wrong")
    _check_new_pw(b.new)
    x("UPDATE users SET pw_hash=:h, token_ver=token_ver+1 WHERE id=:i", h=hash_pw(b.new), i=u["id"])
    audit(u["id"], "password_change")
    fresh = q1("SELECT * FROM users WHERE id=:i", i=u["id"])
    t = make_token(fresh)
    return {"ok": True, "token": t}


# ---------------------------------------------------------------- users (managed by the Super Admin)
USER_COLS = "id,username,name,email,role,title,department_id,pastel_color,is_active,last_seen,created_at,status,status_until"


class UserIn(BaseModel):
    name: str
    username: str
    email: Optional[str] = None
    password: Optional[str] = None
    role: str = "user"
    title: Optional[str] = None
    department_id: Optional[int] = None
    pastel_color: Optional[str] = None
    is_active: bool = True


@app.get("/api/users")
def list_users(u: dict = Depends(signed_in)):
    """Everyone sees the active people (to chat and assign tasks). The Super Admin also sees inactive ones."""
    where = "1=1" if u["role"] == "superadmin" else "is_active=1"
    rows = q(f"SELECT {USER_COLS} FROM users WHERE {where} ORDER BY name")
    if u["role"] != "superadmin":
        for r in rows:
            r["email"] = r["email"]          # e-mail is a normal directory field, like Teams
    return {"users": clean(rows)}


@app.post("/api/me/seen")
def seen(u: dict = Depends(signed_in)):
    x("UPDATE users SET last_seen=:t WHERE id=:i", t=datetime.utcnow(), i=u["id"])
    return {"ok": True}


def _valid_user(b: UserIn):
    if not b.name.strip() or not re.fullmatch(r"[A-Za-z0-9._-]{3,40}", b.username.strip()):
        raise HTTPException(400, "Name is required and the username must be 3-40 letters, numbers or . _ -")
    if b.role not in ("superadmin", "user"):
        raise HTTPException(400, "Role must be superadmin or user")
    if b.email and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", b.email.strip()):
        raise HTTPException(400, "That e-mail address does not look right")
    if b.pastel_color and not re.fullmatch(r"#[0-9A-Fa-f]{6}", b.pastel_color):
        raise HTTPException(400, "Colour must look like #AABBCC")
    if b.department_id and not q1("SELECT id FROM departments WHERE id=:i", i=b.department_id):
        raise HTTPException(400, "Unknown department")


@app.post("/api/users")
def create_user(b: UserIn, a: dict = Depends(sa_only)):
    _valid_user(b)
    if not b.password:
        raise HTTPException(400, "Password is required")
    if not (b.email or "").strip():
        raise HTTPException(400, "E-mail is required: the sign-in details are mailed to the person")
    _check_new_pw(b.password)
    if q1("SELECT id FROM users WHERE LOWER(username)=:u", u=b.username.strip().lower()):
        raise HTTPException(400, "That username is already taken")
    if b.email and q1("SELECT id FROM users WHERE LOWER(email)=:e", e=b.email.strip().lower()):
        raise HTTPException(400, "That e-mail is already used by another person")
    n = q1("SELECT COUNT(*) AS n FROM users")["n"]
    uid = insert(db.users, username=b.username.strip(), name=b.name.strip(), email=(b.email or "").strip() or None,
                 pw_hash=hash_pw(b.password), role=b.role, title=(b.title or "").strip() or None,
                 department_id=b.department_id or None, pastel_color=b.pastel_color or PASTELS[n % len(PASTELS)],
                 is_active=1 if b.is_active else 0, token_ver=1)
    audit(a["id"], "user_create", details=b.username)
    return {"id": uid, **mailer.send_welcome(b.name.strip(), b.email.strip(), b.username.strip(), b.password)}


@app.put("/api/users/{uid}")
def update_user(uid: int, b: UserIn, a: dict = Depends(sa_only)):
    _valid_user(b)
    cur = q1("SELECT * FROM users WHERE id=:i", i=uid)
    if not cur:
        raise HTTPException(404, "User not found")
    if q1("SELECT id FROM users WHERE LOWER(username)=:u AND id<>:i", u=b.username.strip().lower(), i=uid):
        raise HTTPException(400, "That username is already taken")
    if b.email and q1("SELECT id FROM users WHERE LOWER(email)=:e AND id<>:i", e=b.email.strip().lower(), i=uid):
        raise HTTPException(400, "That e-mail is already used by another person")
    if uid == a["id"] and (b.role != "superadmin" or not b.is_active):
        raise HTTPException(400, "You cannot remove your own Super Admin access or deactivate yourself")
    bump = 1 if (not b.is_active or b.role != cur["role"]) else 0
    x("UPDATE users SET name=:n,username=:u,email=:e,role=:r,title=:t,department_id=:d,pastel_color=:c,is_active=:a,token_ver=token_ver+:b WHERE id=:i",
      n=b.name.strip(), u=b.username.strip(), e=(b.email or "").strip() or None, r=b.role, t=(b.title or "").strip() or None,
      d=b.department_id or None, c=b.pastel_color or cur["pastel_color"], a=1 if b.is_active else 0, b=bump, i=uid)
    audit(a["id"], "user_update", details=b.username)
    return {"ok": True}


class ResetPw(BaseModel):
    password: str


@app.put("/api/users/{uid}/reset-password")
def reset_password(uid: int, b: ResetPw, a: dict = Depends(sa_only)):
    _check_new_pw(b.password)
    u = q1("SELECT * FROM users WHERE id=:i", i=uid)
    if not u:
        raise HTTPException(404, "User not found")
    x("UPDATE users SET pw_hash=:h, token_ver=token_ver+1 WHERE id=:i", h=hash_pw(b.password), i=uid)
    audit(a["id"], "password_reset", details=str(uid))
    return {"ok": True, **mailer.send_welcome(u["name"], u["email"] or "", u["username"], b.password, reset=True)}


@app.delete("/api/users/{uid}")
def delete_user(uid: int, a: dict = Depends(sa_only)):
    """Deactivate (history stays: chats, tasks and notes keep their author)."""
    if uid == a["id"]:
        raise HTTPException(400, "You cannot deactivate yourself")
    x("UPDATE users SET is_active=0, token_ver=token_ver+1 WHERE id=:i", i=uid)
    audit(a["id"], "user_deactivate", details=str(uid))
    return {"ok": True}


# ---------------------------------------------------------------- tasks
VIS = ("(t.created_by=:uid OR EXISTS(SELECT 1 FROM task_participants p WHERE p.task_id=t.id AND p.user_id=:uid) "
       "OR EXISTS(SELECT 1 FROM task_notes n WHERE n.task_id=t.id AND n.user_id=:uid))")


def _vis(u):
    return ("1=1", {}) if u["role"] == "superadmin" else (VIS, {"uid": u["id"]})


def _involved(task_id: int, u: dict) -> dict:
    t = q1("SELECT * FROM tasks WHERE id=:i", i=task_id)
    if not t:
        raise HTTPException(404, "Task not found")
    if u["role"] != "superadmin" and not q1(f"SELECT t.id FROM tasks t WHERE t.id=:tid AND {VIS}", tid=task_id, uid=u["id"]):
        raise HTTPException(403, "You are not part of this task")
    return t


def _notify(task: dict, actor_id: int, message: str, extra: tuple = ()):
    """Tell the creator and every participant (except the person who did it)."""
    ids = {r["user_id"] for r in q("SELECT user_id FROM task_participants WHERE task_id=:i", i=task["id"])}
    ids.add(task["created_by"])
    ids.update(extra)
    for i in ids:
        if i != actor_id:
            insert(db.notifications, user_id=i, task_id=task["id"], message=message, is_read=0)


def _touch(task_id: int):
    x("UPDATE tasks SET updated_at=:n WHERE id=:i", n=datetime.utcnow(), i=task_id)


def _attach_participants(rows: list):
    if not rows:
        return
    ids = {r["id"]: r for r in rows}
    for r in rows:
        r["participants"] = []
    keys = ",".join(str(int(i)) for i in ids)
    for p in q(f"SELECT tp.task_id,u.id,u.name,u.pastel_color FROM task_participants tp JOIN users u ON u.id=tp.user_id "
               f"WHERE tp.task_id IN ({keys}) ORDER BY tp.id"):
        ids[p.pop("task_id")]["participants"].append(p)
    for n in q(f"SELECT task_id,COUNT(*) AS n FROM task_notes WHERE task_id IN ({keys}) GROUP BY task_id"):
        ids[n["task_id"]]["note_count"] = n["n"]
    for r in rows:
        r.setdefault("note_count", 0)


@app.get("/api/tasks/stats")
def stats(u: dict = Depends(signed_in)):
    vis, p = _vis(u)
    today = (datetime.utcnow() + timedelta(minutes=int(os.getenv("APP_TZ_MINUTES", "330")))).strftime("%Y-%m-%d")
    base = f"FROM tasks t WHERE {vis}"
    one = lambda extra, **k: q1(f"SELECT COUNT(*) AS n {base} {extra}", **p, **k)["n"]
    prio = {r["priority"]: r["n"] for r in q(f"SELECT t.priority,COUNT(*) AS n {base} AND t.status='Open' GROUP BY t.priority", **p)}
    recent = q(f"SELECT t.id,t.title,t.priority,t.status,t.due_date,t.updated_at {base} AND t.status<>'Archived' "
               "ORDER BY t.updated_at DESC LIMIT 6", **p)
    mine = q1("SELECT COUNT(*) AS n FROM tasks t JOIN task_participants tp ON tp.task_id=t.id "
              "WHERE tp.user_id=:u AND t.status='Open'", u=u["id"])["n"]
    return {
        "open": one("AND t.status='Open'"), "closed": one("AND t.status='Closed'"), "archived": one("AND t.status='Archived'"),
        "overdue": one("AND t.status='Open' AND t.due_date IS NOT NULL AND t.due_date<:d", d=today),
        "due_today": one("AND t.status='Open' AND t.due_date=:d", d=today),
        "assigned_to_me": mine,
        "created_by_me": q1("SELECT COUNT(*) AS n FROM tasks WHERE created_by=:u AND status='Open'", u=u["id"])["n"],
        "by_priority": {k: prio.get(k, 0) for k in PRIORITIES},
        "recent": clean(recent),
    }


@app.get("/api/tasks")
def list_tasks(status: Optional[str] = None, priority: Optional[str] = None, search: Optional[str] = None,
               created_by: Optional[int] = None, assigned_to: Optional[int] = None, time: Optional[str] = None,
               sort: Optional[str] = None, u: dict = Depends(signed_in)):
    vis, p = _vis(u)
    w = [vis]
    if status == "Archived_All":
        w.append("t.status IN ('Archived','Closed')")
    elif status == "Assigned":
        w.append("EXISTS(SELECT 1 FROM task_participants a WHERE a.task_id=t.id AND a.user_id=:me) AND t.status='Open'")
        p["me"] = u["id"]
    elif status == "Created":
        w.append("t.created_by=:me AND t.status='Open'")
        p["me"] = u["id"]
    elif status == "Reopened":
        w.append("t.reopened_at IS NOT NULL AND t.status='Open'")
    elif status in ("Open", "Closed", "Archived"):
        w.append("t.status=:st")
        p["st"] = status
    else:                                           # All / nothing: everything still active
        w.append("t.status<>'Archived'")
    if priority in PRIORITIES:
        w.append("t.priority=:pr")
        p["pr"] = priority
    if created_by:
        w.append("t.created_by=:cb")
        p["cb"] = created_by
    if assigned_to:
        w.append("EXISTS(SELECT 1 FROM task_participants a2 WHERE a2.task_id=t.id AND a2.user_id=:at)")
        p["at"] = assigned_to
    days = {"7d": 7, "30d": 30, "3m": 90}.get(time or "")
    if days:
        w.append("t.updated_at>=:since")
        p["since"] = datetime.utcnow() - timedelta(days=days)
    if search and search.strip():
        w.append("(t.title LIKE :s OR t.description LIKE :s OR c.name LIKE :s OR t.priority LIKE :s OR t.status LIKE :s "
                 "OR EXISTS(SELECT 1 FROM task_notes sn WHERE sn.task_id=t.id AND sn.note_text LIKE :s))")
        p["s"] = f"%{search.strip()}%"
    order = {"oldest": "t.created_at ASC", "title_asc": "t.title ASC", "title_desc": "t.title DESC",
             "due_soon": "(t.due_date IS NULL), t.due_date ASC",
             "priority": "CASE t.priority WHEN 'Urgent' THEN 1 WHEN 'High' THEN 2 WHEN 'Medium' THEN 3 ELSE 4 END, t.updated_at DESC"
             }.get(sort or "", "t.updated_at DESC")
    rows = q("SELECT t.*,c.name AS creator_name,c.pastel_color AS creator_color FROM tasks t JOIN users c ON c.id=t.created_by "
             f"WHERE {' AND '.join(w)} ORDER BY {order} LIMIT 500", **p)
    _attach_participants(rows)
    return {"tasks": clean(rows)}


@app.get("/api/tasks/{tid}")
def get_task(tid: int, u: dict = Depends(signed_in)):
    _involved(tid, u)
    t = q1("SELECT t.*,c.name AS creator_name,c.pastel_color AS creator_color FROM tasks t JOIN users c ON c.id=t.created_by "
           "WHERE t.id=:i", i=tid)
    _attach_participants([t])
    t["notes"] = clean(q("SELECT n.*,u.name AS user_name,u.pastel_color AS user_color FROM task_notes n JOIN users u ON u.id=n.user_id "
                         "WHERE n.task_id=:i ORDER BY n.created_at,n.id", i=tid))
    return {"task": clean(t)}


class TaskIn(BaseModel):
    title: str
    description: Optional[str] = ""
    due_date: Optional[str] = None
    priority: str = "Medium"
    assigned_employees: List[int] = []


def _valid_task(b: TaskIn):
    if not b.title.strip():
        raise HTTPException(400, "Title is required")
    if b.priority not in PRIORITIES:
        raise HTTPException(400, "Priority must be Low, Medium, High or Urgent")
    if b.due_date and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", b.due_date):
        raise HTTPException(400, "Due date must be YYYY-MM-DD")
    if b.due_date:
        try:
            datetime.strptime(b.due_date, "%Y-%m-%d")
        except ValueError:
            raise HTTPException(400, "That due date does not exist in the calendar")


@app.post("/api/tasks")
def create_task(b: TaskIn, u: dict = Depends(signed_in)):
    _valid_task(b)
    now = datetime.utcnow()
    tid = insert(db.tasks, title=b.title.strip(), description=(b.description or "").strip(), created_by=u["id"],
                 due_date=b.due_date or None, priority=b.priority, status="Open", created_at=now, updated_at=now)
    insert(db.task_notes, task_id=tid, user_id=u["id"], note_text=(b.description or "").strip() or b.title.strip(),
           note_type="original", created_at=now)
    for emp in {i for i in b.assigned_employees if i != u["id"]}:
        if q1("SELECT id FROM users WHERE id=:i AND is_active=1", i=emp):
            insert(db.task_participants, task_id=tid, user_id=emp, added_by=u["id"])
            insert(db.notifications, user_id=emp, task_id=tid, is_read=0,
                   message=f"{u['name']} assigned you a new task: {b.title.strip()}")
    audit(u["id"], "task_create", tid, b.title.strip())
    return {"taskId": tid}


@app.put("/api/tasks/{tid}")
def update_task(tid: int, b: TaskIn, u: dict = Depends(signed_in)):
    _involved(tid, u)
    _valid_task(b)
    x("UPDATE tasks SET title=:t,description=:d,due_date=:due,priority=:p,updated_at=:n WHERE id=:i",
      t=b.title.strip(), d=(b.description or "").strip(), due=b.due_date or None, p=b.priority, n=datetime.utcnow(), i=tid)
    audit(u["id"], "task_update", tid)
    return {"ok": True}


class NoteIn(BaseModel):
    note_text: str


@app.post("/api/tasks/{tid}/notes")
def add_note(tid: int, b: NoteIn, u: dict = Depends(signed_in)):
    t = _involved(tid, u)
    if not b.note_text.strip():
        raise HTTPException(400, "Write something first")
    if t["status"] == "Archived":
        raise HTTPException(400, "This task is archived; reopen it to reply")
    insert(db.task_notes, task_id=tid, user_id=u["id"], note_text=b.note_text.strip(), note_type="reply")
    _touch(tid)
    _notify(t, u["id"], f"{u['name']} replied on: {t['title']}")
    return {"ok": True}


@app.put("/api/tasks/notes/{nid}")
def edit_note(nid: int, b: NoteIn, u: dict = Depends(signed_in)):
    n = q1("SELECT * FROM task_notes WHERE id=:i", i=nid)
    if not n:
        raise HTTPException(404, "Note not found")
    if n["user_id"] != u["id"] and u["role"] != "superadmin":
        raise HTTPException(403, "You can only edit your own notes")
    if not b.note_text.strip():
        raise HTTPException(400, "Note cannot be empty")
    x("UPDATE task_notes SET note_text=:t,edited=1 WHERE id=:i", t=b.note_text.strip(), i=nid)
    if n["note_type"] == "original":
        x("UPDATE tasks SET description=:t WHERE id=:i", t=b.note_text.strip(), i=n["task_id"])
    _touch(n["task_id"])
    return {"ok": True}


class PartIn(BaseModel):
    user_id: int


@app.post("/api/tasks/{tid}/participants")
def add_participant(tid: int, b: PartIn, u: dict = Depends(signed_in)):
    t = q1("SELECT * FROM tasks WHERE id=:i", i=tid)
    if not t:
        raise HTTPException(404, "Task not found")
    if u["role"] != "superadmin" and t["created_by"] != u["id"]:
        raise HTTPException(403, "Only the task creator or the Super Admin can add people to this task")
    if not q1("SELECT id FROM users WHERE id=:i AND is_active=1", i=b.user_id):
        raise HTTPException(400, "User not found")
    if b.user_id == t["created_by"] or q1("SELECT id FROM task_participants WHERE task_id=:t AND user_id=:u", t=tid, u=b.user_id):
        raise HTTPException(400, "That person is already on this task")
    insert(db.task_participants, task_id=tid, user_id=b.user_id, added_by=u["id"])
    insert(db.notifications, user_id=b.user_id, task_id=tid, is_read=0, message=f"{u['name']} added you to: {t['title']}")
    _touch(tid)
    return {"ok": True}


@app.delete("/api/tasks/{tid}/participants/{uid}")
def remove_participant(tid: int, uid: int, u: dict = Depends(signed_in)):
    t = q1("SELECT * FROM tasks WHERE id=:i", i=tid)
    if not t:
        raise HTTPException(404, "Task not found")
    if u["role"] != "superadmin" and t["created_by"] != u["id"]:
        raise HTTPException(403, "Only the task creator or the Super Admin can remove people")
    x("DELETE FROM task_participants WHERE task_id=:t AND user_id=:u", t=tid, u=uid)
    _touch(tid)
    return {"ok": True}


def _set_status(tid: int, u: dict, status: str, verb: str, col: Optional[str]):
    t = _involved(tid, u)
    now = datetime.utcnow()
    x(f"UPDATE tasks SET status=:s,updated_at=:n{(',' + col + '=:n') if col else ''} WHERE id=:i", s=status, n=now, i=tid)
    if status == "Open":
        x("UPDATE tasks SET closed_at=NULL WHERE id=:i", i=tid)
    _notify(t, u["id"], f"{u['name']} {verb}: {t['title']}")
    audit(u["id"], f"task_{status.lower()}", tid)
    return {"ok": True}


@app.put("/api/tasks/{tid}/close")
def close_task(tid: int, u: dict = Depends(signed_in)):
    return _set_status(tid, u, "Closed", "closed the task", "closed_at")


@app.put("/api/tasks/{tid}/reopen")
def reopen_task(tid: int, u: dict = Depends(signed_in)):
    return _set_status(tid, u, "Open", "reopened the task", "reopened_at")


@app.put("/api/tasks/{tid}/archive")
def archive_task(tid: int, u: dict = Depends(sa_only)):
    return _set_status(tid, u, "Archived", "archived the task", None)


# ---------------------------------------------------------------- notifications
@app.get("/api/notifications")
def notifications(u: dict = Depends(signed_in)):
    rows = q("""SELECT n.*, mt.instant AS is_call, mt.chat_id AS call_chat_id FROM notifications n LEFT JOIN meetings mt ON mt.id=n.meeting_id
                WHERE n.user_id=:u ORDER BY n.created_at DESC,n.id DESC LIMIT 200""", u=u["id"])
    for r in rows:
        r["is_call"] = bool(r["is_call"])
        if r["is_call"] and " started a meeting:" in (r["message"] or ""):      # written before calls and meetings were separated
            r["message"] = r["message"].split(" started a meeting:")[0] + " called you"
    return {"notifications": clean(rows)}


@app.get("/api/notifications/unread-count")
def unread(u: dict = Depends(signed_in)):
    return {"count": q1("SELECT COUNT(*) AS n FROM notifications WHERE user_id=:u AND is_read=0", u=u["id"])["n"]}


@app.put("/api/notifications/read-all")
def read_all(u: dict = Depends(signed_in)):
    x("UPDATE notifications SET is_read=1 WHERE user_id=:u", u=u["id"])
    return {"ok": True}


@app.put("/api/notifications/{nid}/read")
def read_one(nid: int, u: dict = Depends(signed_in)):
    x("UPDATE notifications SET is_read=1 WHERE id=:i AND user_id=:u", i=nid, u=u["id"])
    return {"ok": True}


import chat  # noqa: E402  (chat, teams, departments, files; needs the helpers above)
app.include_router(chat.router)
import meetings  # noqa: E402  (calendar, meetings, recordings, people search)
import userprofile as profile_api  # noqa: E402  (own profile and photo)
app.include_router(meetings.router)
app.include_router(profile_api.router)
import push  # noqa: E402  (Web Push for phones and browsers)
app.include_router(push.router)
import extras  # noqa: E402  (pins, saved, forward, polls, typing, send later)
app.include_router(extras.router)
import signin  # noqa: E402  (e-mail code sign-in, mail settings)
app.include_router(signin.router)


# ---------------------------------------------------------------- front end (built React app)
DIST = db.BASE.parent / "frontend" / "dist"
DOWNLOADS = db.BASE / "data" / "downloads"


@app.get("/downloads/desktop", include_in_schema=False)
def desktop_download():
    f = DOWNLOADS / "SPR-Workspace-Setup.exe"
    if not f.is_file():
        raise HTTPException(404, "The desktop installer is not available yet")
    return FileResponse(f, filename="SPR-Workspace-Setup.exe")


UPDATES = db.BASE / "data" / "updates"


@app.get("/updates/{name}")
def desktop_update(name: str):
    """Auto-update feed for the desktop app (latest.yml, installer, blockmap)."""
    f = (UPDATES / name).resolve()
    if UPDATES.resolve() not in f.parents or not f.is_file():
        raise HTTPException(404, "Not found")
    return FileResponse(f, headers={"Cache-Control": "no-cache"})


@app.get("/api/app-info")
def app_info():
    """Also names the web build being served, so an open window can tell that it is out of date."""
    try:
        m = re.search(r"assets/(index-[\w-]+\.js)", (DIST / "index.html").read_text("utf-8"))
    except OSError:
        m = None
    return {"desktop": (DOWNLOADS / "SPR-Workspace-Setup.exe").is_file(), "web": m.group(1) if m else ""}


if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        if path.startswith("api/"):
            raise HTTPException(404, "Not found")
        f = (DIST / path).resolve()
        if path and f.is_file() and DIST.resolve() in f.parents:
            return FileResponse(f)
        return FileResponse(DIST / "index.html", headers={"Cache-Control": "no-cache"})
