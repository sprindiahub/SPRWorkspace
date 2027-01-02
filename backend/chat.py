"""SPR Workspace - departments, teams, channels, group and direct chats, files, search.

Rules (enforced here on the server, never only in the screen):
- Only the Super Admin creates departments, teams, channels and group chats. Any user can start a 1:1 chat.
- Team owners (chosen by the Super Admin) add and remove the members of their team.
- A person removed from a team or chat stops getting new messages and cannot post, but can still read the
  history up to the moment they were removed (chat_members.read_upto).
"""
from datetime import datetime, timedelta
import json
import re
import secrets
import time
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel

import db
import main as m
from db import audit, insert, q, q1, x

router = APIRouter()
QUIET = ("dnd", "presenting")          # no rings, popups or sounds
_IN = "SELECT 1 FROM meeting_presence mp WHERE mp.user_id=us.id AND mp.last_seen>=:fresh"
# what other people see: sharing a screen, then the status they picked, then being in a call
ST_SQL = f"CASE WHEN EXISTS ({_IN} AND mp.state LIKE '%s1%') THEN 'presenting' WHEN us.status='dnd' AND (us.status_until IS NULL OR us.status_until>=:now) THEN 'dnd' " \
         f"WHEN EXISTS ({_IN}) THEN 'incall' WHEN us.status_until IS NOT NULL AND us.status_until<:now THEN 'available' ELSE COALESCE(us.status,'available') END"
FILES = db.BASE / "data" / "files"
MAX_FILE = 25 * 1024 * 1024
REACTIONS = ("like", "heart", "done")
IMAGE_TYPES = {"image/png", "image/jpeg", "image/gif", "image/webp"}


def st_args() -> dict:
    """Values every query with ST_SQL needs."""
    n = datetime.utcnow()
    return {"now": n, "fresh": n - timedelta(seconds=20)}


def _sa(u):
    return u["role"] == "superadmin"


def _max_msg(chat_id: int) -> int:
    return q1("SELECT COALESCE(MAX(id),0) AS n FROM messages WHERE chat_id=:c", c=chat_id)["n"]


# ---------------------------------------------------------------- departments
class DeptIn(BaseModel):
    name: str
    description: Optional[str] = None


@router.get("/api/departments")
def departments(u: dict = Depends(m.signed_in)):
    rows = q("""SELECT d.id,d.name,d.description,
                (SELECT COUNT(*) FROM users x WHERE x.department_id=d.id AND x.is_active=1) AS people
                FROM departments d ORDER BY d.name""")
    return {"departments": rows}


@router.post("/api/departments")
def dept_create(b: DeptIn, a: dict = Depends(m.sa_only)):
    if not b.name.strip():
        raise HTTPException(400, "Name is required")
    if q1("SELECT id FROM departments WHERE LOWER(name)=:n", n=b.name.strip().lower()):
        raise HTTPException(400, "That department already exists")
    i = insert(db.departments, name=b.name.strip(), description=(b.description or "").strip() or None)
    audit(a["id"], "department_create", details=b.name)
    return {"id": i}


@router.put("/api/departments/{did}")
def dept_update(did: int, b: DeptIn, a: dict = Depends(m.sa_only)):
    if not b.name.strip():
        raise HTTPException(400, "Name is required")
    if q1("SELECT id FROM departments WHERE LOWER(name)=:n AND id<>:i", n=b.name.strip().lower(), i=did):
        raise HTTPException(400, "That department already exists")
    x("UPDATE departments SET name=:n, description=:d WHERE id=:i", n=b.name.strip(), d=(b.description or "").strip() or None, i=did)
    audit(a["id"], "department_update", details=b.name)
    return {"ok": True}


@router.delete("/api/departments/{did}")
def dept_delete(did: int, a: dict = Depends(m.sa_only)):
    x("UPDATE users SET department_id=NULL WHERE department_id=:i", i=did)
    x("UPDATE teams SET department_id=NULL WHERE department_id=:i", i=did)
    x("DELETE FROM departments WHERE id=:i", i=did)
    audit(a["id"], "department_delete", details=str(did))
    return {"ok": True}


# ---------------------------------------------------------------- teams
class TeamIn(BaseModel):
    name: str
    description: Optional[str] = None
    department_id: Optional[int] = None
    owner_ids: List[int] = []
    member_ids: List[int] = []


def _team_role(team_id: int, u: dict) -> Optional[str]:
    r = q1("SELECT role FROM team_members WHERE team_id=:t AND user_id=:u AND removed=0", t=team_id, u=u["id"])
    return r["role"] if r else None


def _manage_team(team_id: int, u: dict):
    if not q1("SELECT id FROM teams WHERE id=:i", i=team_id):
        raise HTTPException(404, "Team not found")
    if not _sa(u) and _team_role(team_id, u) != "owner":
        raise HTTPException(403, "Only the Super Admin or a team owner can do this")


def _keep_owner(team_id: int, user_id: int, by: dict):
    """A team must not lose its last owner. The Super Admin may still do it."""
    rest = q1("SELECT COUNT(*) AS n FROM team_members WHERE team_id=:t AND role='owner' AND removed=0 AND user_id<>:u", t=team_id, u=user_id)["n"]
    if not _sa(by) and not rest and _team_role(team_id, {"id": user_id}) == "owner":
        raise HTTPException(400, "A team needs an owner. Make someone else an owner first.")


def _manage_chat(c: dict, u: dict):
    """Channels belong to the team owners; groups to the Super Admin."""
    if c["kind"] == "channel":
        _manage_team(c["team_id"], u)
    elif not _sa(u):
        raise HTTPException(403, "Only the Super Admin can do this")


def _chat_add(chat_id: int, user_id: int):
    cm = q1("SELECT id FROM chat_members WHERE chat_id=:c AND user_id=:u", c=chat_id, u=user_id)
    if cm:
        x("UPDATE chat_members SET removed=0, read_upto=NULL WHERE id=:i", i=cm["id"])
    else:
        insert(db.chat_members, chat_id=chat_id, user_id=user_id, removed=0, last_read_id=_max_msg(chat_id))


def _chat_remove(chat_id: int, user_id: int):
    x("UPDATE chat_members SET removed=1, read_upto=:r WHERE chat_id=:c AND user_id=:u AND removed=0",
      r=_max_msg(chat_id), c=chat_id, u=user_id)


def _team_add(team_id: int, user_id: int, role: str = "member"):
    if not q1("SELECT id FROM users WHERE id=:i AND is_active=1", i=user_id):
        raise HTTPException(400, "Unknown or inactive user")
    tm = q1("SELECT id FROM team_members WHERE team_id=:t AND user_id=:u", t=team_id, u=user_id)
    if tm:
        x("UPDATE team_members SET removed=0, role=:r WHERE id=:i", r=role, i=tm["id"])
    else:
        insert(db.team_members, team_id=team_id, user_id=user_id, role=role, removed=0)
    for c in q("SELECT id FROM chats WHERE team_id=:t", t=team_id):
        _chat_add(c["id"], user_id)


def _team_remove(team_id: int, user_id: int):
    x("UPDATE team_members SET removed=1 WHERE team_id=:t AND user_id=:u", t=team_id, u=user_id)
    for c in q("SELECT id FROM chats WHERE team_id=:t", t=team_id):
        _chat_remove(c["id"], user_id)


def _new_channel(team_id: int, name: str, description: Optional[str], by: int) -> int:
    cid = insert(db.chats, kind="channel", team_id=team_id, name=name, description=description, created_by=by)
    for r in q("SELECT user_id FROM team_members WHERE team_id=:t AND removed=0", t=team_id):
        _chat_add(cid, r["user_id"])
    return cid


@router.get("/api/teams")
def teams(u: dict = Depends(m.signed_in)):
    if _sa(u):
        rows = q("SELECT * FROM teams ORDER BY name")
    else:
        rows = q("""SELECT t.* FROM teams t JOIN team_members tm ON tm.team_id=t.id
                    WHERE tm.user_id=:u AND tm.removed=0 ORDER BY t.name""", u=u["id"])
    out = []
    for t in rows:
        t["my_role"] = _team_role(t["id"], u)
        t["members"] = q1("SELECT COUNT(*) AS n FROM team_members WHERE team_id=:t AND removed=0", t=t["id"])["n"]
        t["channels"] = q("""SELECT c.id,c.name,c.description,
                             (SELECT COUNT(*) FROM messages g WHERE g.chat_id=c.id AND g.deleted=0 AND g.user_id<>:u
                                AND g.kind IS NULL AND g.id>COALESCE(cm.last_read_id,0)) AS unread,
                             COALESCE(cm.removed,0) AS removed
                             FROM chats c LEFT JOIN chat_members cm ON cm.chat_id=c.id AND cm.user_id=:u
                             WHERE c.team_id=:t ORDER BY c.id""", u=u["id"], t=t["id"])
        for c in t["channels"]:
            c["unread"] = 0 if c["removed"] else (c["unread"] or 0)
        out.append(t)
    return {"teams": m.clean(out)}


@router.get("/api/teams/{tid}")
def team_detail(tid: int, u: dict = Depends(m.signed_in)):
    t = q1("SELECT * FROM teams WHERE id=:i", i=tid)
    if not t:
        raise HTTPException(404, "Team not found")
    if not _sa(u) and not _team_role(tid, u):
        raise HTTPException(403, "You are not in this team")
    t["members"] = q(f"""SELECT us.id,us.name,us.username,us.email,us.title,us.pastel_color,us.last_seen,{ST_SQL} AS status,tm.role
                        FROM team_members tm JOIN users us ON us.id=tm.user_id
                        WHERE tm.team_id=:t AND tm.removed=0 ORDER BY tm.role DESC, us.name""", t=tid, **st_args())
    t["can_manage"] = _sa(u) or _team_role(tid, u) == "owner"
    return m.clean_deep(t)


@router.post("/api/teams")
def team_create(b: TeamIn, a: dict = Depends(m.signed_in)):
    """Anyone can create a team, as in Teams. Whoever creates it owns it; the Super Admin stays outside unless added."""
    if not b.name.strip():
        raise HTTPException(400, "Team name is required")
    if q1("SELECT id FROM teams WHERE LOWER(name)=:n", n=b.name.strip().lower()):
        raise HTTPException(400, "A team with that name already exists")
    owners = list(dict.fromkeys(b.owner_ids if _sa(a) else [a["id"], *b.owner_ids]))
    if q1(f"SELECT COUNT(*) AS n FROM users WHERE is_active=1 AND id IN ({','.join(str(int(i)) for i in {*owners, *b.member_ids}) or 0})")["n"] != len({*owners, *b.member_ids}):
        raise HTTPException(400, "Unknown or inactive user")
    tid = insert(db.teams, name=b.name.strip(), description=(b.description or "").strip() or None, department_id=b.department_id or None)
    _new_channel(tid, "General", "Team-wide conversation", a["id"])
    for i in owners:
        _team_add(tid, i, "owner")
    for i in b.member_ids:
        if i not in owners:
            _team_add(tid, i, "member")
    audit(a["id"], "team_create", details=b.name)
    return {"id": tid}


@router.put("/api/teams/{tid}")
def team_update(tid: int, b: TeamIn, a: dict = Depends(m.signed_in)):
    _manage_team(tid, a)
    if not b.name.strip():
        raise HTTPException(400, "Team name is required")
    if q1("SELECT id FROM teams WHERE LOWER(name)=:n AND id<>:i", n=b.name.strip().lower(), i=tid):
        raise HTTPException(400, "A team with that name already exists")
    x("UPDATE teams SET name=:n, description=:d, department_id=:p WHERE id=:i",
      n=b.name.strip(), d=(b.description or "").strip() or None, p=b.department_id or None, i=tid)
    audit(a["id"], "team_update", details=b.name)
    return {"ok": True}


def _delete_chats(ids: List[int]):
    for c in ids:
        for r in q("SELECT file_key FROM messages WHERE chat_id=:c AND file_key IS NOT NULL", c=c):
            (FILES / r["file_key"]).unlink(missing_ok=True)
        x("DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE chat_id=:c)", c=c)
        x("DELETE FROM messages WHERE chat_id=:c", c=c)
        x("DELETE FROM chat_members WHERE chat_id=:c", c=c)
        x("DELETE FROM notifications WHERE chat_id=:c", c=c)
        x("DELETE FROM chats WHERE id=:c", c=c)


@router.delete("/api/teams/{tid}")
def team_delete(tid: int, a: dict = Depends(m.signed_in)):
    _manage_team(tid, a)
    _delete_chats([c["id"] for c in q("SELECT id FROM chats WHERE team_id=:t", t=tid)])
    x("DELETE FROM team_members WHERE team_id=:t", t=tid)
    x("DELETE FROM teams WHERE id=:t", t=tid)
    audit(a["id"], "team_delete", details=str(tid))
    return {"ok": True}


class MembersIn(BaseModel):
    user_ids: List[int] = []
    role: str = "member"


@router.post("/api/teams/{tid}/members")
def team_add_members(tid: int, b: MembersIn, u: dict = Depends(m.signed_in)):
    _manage_team(tid, u)
    if b.role not in ("owner", "member"):
        raise HTTPException(400, "Role must be owner or member")
    for i in b.user_ids:
        _team_add(tid, i, b.role)
    audit(u["id"], "team_add_members", details=f"{tid}:{b.user_ids}")
    return {"ok": True}


@router.put("/api/teams/{tid}/members/{uid}")
def team_set_role(tid: int, uid: int, b: MembersIn, a: dict = Depends(m.signed_in)):
    _manage_team(tid, a)
    if b.role not in ("owner", "member"):
        raise HTTPException(400, "Role must be owner or member")
    if b.role == "member":
        _keep_owner(tid, uid, a)
    x("UPDATE team_members SET role=:r WHERE team_id=:t AND user_id=:u AND removed=0", r=b.role, t=tid, u=uid)
    audit(a["id"], "team_set_role", details=f"{tid}:{uid}:{b.role}")
    return {"ok": True}


@router.delete("/api/teams/{tid}/members/{uid}")
def team_remove_member(tid: int, uid: int, u: dict = Depends(m.signed_in)):
    """An owner removes someone, or a person leaves the team."""
    if uid != u["id"]:
        _manage_team(tid, u)
    tm = q1("SELECT role FROM team_members WHERE team_id=:t AND user_id=:u AND removed=0", t=tid, u=uid)
    if not tm:
        raise HTTPException(404, "That person is not in the team")
    _keep_owner(tid, uid, u)
    _team_remove(tid, uid)
    audit(u["id"], "team_remove_member", details=f"{tid}:{uid}")
    return {"ok": True}


class ChannelIn(BaseModel):
    name: str
    description: Optional[str] = None


@router.post("/api/teams/{tid}/channels")
def channel_create(tid: int, b: ChannelIn, a: dict = Depends(m.signed_in)):
    _manage_team(tid, a)
    if not b.name.strip():
        raise HTTPException(400, "Channel name is required")
    if q1("SELECT id FROM chats WHERE team_id=:t AND LOWER(name)=:n", t=tid, n=b.name.strip().lower()):
        raise HTTPException(400, "That channel already exists in this team")
    cid = _new_channel(tid, b.name.strip(), (b.description or "").strip() or None, a["id"])
    audit(a["id"], "channel_create", details=b.name)
    return {"id": cid}


@router.put("/api/chats/{cid}/rename")
def chat_rename(cid: int, b: ChannelIn, a: dict = Depends(m.signed_in)):
    c = q1("SELECT kind,name,team_id FROM chats WHERE id=:i", i=cid)
    if not c or c["kind"] == "direct":
        raise HTTPException(404, "Chat not found")
    _manage_chat(c, a)
    if not b.name.strip():
        raise HTTPException(400, "Name is required")
    if c["kind"] == "channel" and q1("SELECT id FROM chats WHERE team_id=:t AND LOWER(name)=:n AND id<>:i", t=c["team_id"], n=b.name.strip().lower(), i=cid):
        raise HTTPException(400, "That channel already exists in this team")
    x("UPDATE chats SET name=:n, description=:d WHERE id=:i", n=b.name.strip(), d=(b.description or "").strip() or None, i=cid)
    if c["name"] != b.name.strip():
        event(cid, a, "sys", f"{a['name']} renamed the {'channel' if c['kind'] == 'channel' else 'group'} to {b.name.strip()}")
    return {"ok": True}


@router.delete("/api/chats/{cid}")
def chat_delete(cid: int, a: dict = Depends(m.signed_in)):
    c = q1("SELECT * FROM chats WHERE id=:i", i=cid)
    if not c or c["kind"] == "direct":
        raise HTTPException(404, "Chat not found")
    _manage_chat(c, a)
    if c["kind"] == "channel" and q1("SELECT COUNT(*) AS n FROM chats WHERE team_id=:t", t=c["team_id"])["n"] <= 1:
        raise HTTPException(400, "A team needs at least one channel")
    _delete_chats([cid])
    audit(a["id"], "chat_delete", details=c["name"])
    return {"ok": True}


# ---------------------------------------------------------------- group + direct chats
class GroupIn(BaseModel):
    name: str
    member_ids: List[int] = []


@router.post("/api/groups")
def group_create(b: GroupIn, a: dict = Depends(m.sa_only)):
    if not b.name.strip():
        raise HTTPException(400, "Group name is required")
    cid = insert(db.chats, kind="group", name=b.name.strip(), created_by=a["id"])
    for i in set(b.member_ids):
        if q1("SELECT id FROM users WHERE id=:i AND is_active=1", i=i):
            _chat_add(cid, i)
    audit(a["id"], "group_create", details=b.name)
    return {"id": cid}


@router.post("/api/chats/{cid}/members")
def group_add(cid: int, b: MembersIn, a: dict = Depends(m.sa_only)):
    c = q1("SELECT kind FROM chats WHERE id=:i", i=cid)
    if not c or c["kind"] != "group":
        raise HTTPException(400, "Members of a team channel are managed from the team")
    for i in b.user_ids:
        who = q1("SELECT name FROM users WHERE id=:i AND is_active=1", i=i)
        if who and not q1("SELECT id FROM chat_members WHERE chat_id=:c AND user_id=:u AND removed=0", c=cid, u=i):
            _chat_add(cid, i)
            event(cid, a, "sys", f"{a['name']} added {who['name']} to the chat")
    audit(a["id"], "group_add_members", details=f"{cid}:{b.user_ids}")
    return {"ok": True}


@router.delete("/api/chats/{cid}/members/{uid}")
def group_remove(cid: int, uid: int, a: dict = Depends(m.sa_only)):
    c = q1("SELECT kind FROM chats WHERE id=:i", i=cid)
    if not c or c["kind"] != "group":
        raise HTTPException(400, "Members of a team channel are managed from the team")
    if not q1("SELECT id FROM chat_members WHERE chat_id=:c AND user_id=:u AND removed=0", c=cid, u=uid):
        raise HTTPException(404, "That person is not in this chat")
    _chat_remove(cid, uid)
    who = q1("SELECT name FROM users WHERE id=:i", i=uid)
    if who:
        event(cid, a, "sys", f"{a['name']} removed {who['name']} from the chat")
    audit(a["id"], "group_remove_member", details=f"{cid}:{uid}")
    return {"ok": True}


class DirectIn(BaseModel):
    user_id: int


@router.post("/api/direct")
def direct(b: DirectIn, u: dict = Depends(m.signed_in)):
    if b.user_id == u["id"]:
        raise HTTPException(400, "Pick someone else")
    if not q1("SELECT id FROM users WHERE id=:i AND is_active=1", i=b.user_id):
        raise HTTPException(404, "User not found")
    key = f"{min(u['id'], b.user_id)}-{max(u['id'], b.user_id)}"
    c = q1("SELECT id FROM chats WHERE dm_key=:k", k=key)
    if c:
        return {"id": c["id"]}
    cid = insert(db.chats, kind="direct", dm_key=key, created_by=u["id"])
    _chat_add(cid, u["id"])
    _chat_add(cid, b.user_id)
    return {"id": cid}


# ---------------------------------------------------------------- chat access + list
def _access(cid: int, u: dict):
    """Returns (chat, membership, last_visible_id_or_None, can_post)."""
    c = q1("SELECT * FROM chats WHERE id=:i", i=cid)
    mem = q1("SELECT * FROM chat_members WHERE chat_id=:c AND user_id=:u", c=cid, u=u["id"])
    if not c or not mem:
        raise HTTPException(404, "Chat not found")
    cutoff = mem["read_upto"] if mem["removed"] and mem["read_upto"] is not None else None
    return c, mem, cutoff, not mem["removed"]


def plain(t):
    """Message text without the bold and italic marks, for previews and notifications."""
    t = re.sub(r"\*\*([^*\n]+)\*\*", r"\1", t or "")
    return re.sub(r"(?<![A-Za-z0-9_])_([^_\n]+)_(?![A-Za-z0-9_])", r"\1", t).strip()


def _snippet(r):
    if r["deleted"]:
        return "Message deleted"
    return plain(r["body"])[:80] or ("Attachment: " + (r["file_name"] or "file"))


@router.get("/api/chats")
def chat_list(u: dict = Depends(m.signed_in)):
    rows = q("""SELECT c.id,c.kind,c.name,c.description,c.team_id,cm.removed,cm.read_upto,cm.last_read_id,cm.pinned,cm.mute
                FROM chat_members cm JOIN chats c ON c.id=cm.chat_id WHERE cm.user_id=:u""", u=u["id"])
    out = []
    for c in rows:
        cut = c["read_upto"] if c["removed"] and c["read_upto"] is not None else 10 ** 12
        last = q1("""SELECT g.id,g.user_id,g.body,g.deleted,g.file_name,g.kind,g.created_at,us.name AS user_name FROM messages g
                     JOIN users us ON us.id=g.user_id WHERE g.chat_id=:c AND g.id<=:cut ORDER BY g.id DESC LIMIT 1""", c=c["id"], cut=cut)
        unread = 0 if c["removed"] else q1(
            "SELECT COUNT(*) AS n FROM messages WHERE chat_id=:c AND id>:r AND user_id<>:u AND deleted=0 AND kind IS NULL", c=c["id"], r=c["last_read_id"], u=u["id"])["n"]
        item = {"id": c["id"], "kind": c["kind"], "name": c["name"], "description": c["description"], "team_id": c["team_id"],
                "removed": c["removed"], "unread": unread, "pinned": c["pinned"] or 0, "mute": c["mute"] or 0,
                "last": ({"text": _snippet(last), "at": last["created_at"], "by": last["user_name"], "mine": last["user_id"] == u["id"], "sys": bool(last["kind"])} if last else None)}
        if c["kind"] == "direct":
            o = q1(f"""SELECT us.id,us.name,us.title,us.pastel_color,us.last_seen,{ST_SQL} AS status FROM chat_members x JOIN users us ON us.id=x.user_id
                      WHERE x.chat_id=:c AND x.user_id<>:u""", c=c["id"], u=u["id"], **st_args())
            item["other"] = o
            item["name"] = o["name"] if o else "Unknown"
        elif c["kind"] == "group":
            item["members"] = q1("SELECT COUNT(*) AS n FROM chat_members WHERE chat_id=:c AND removed=0", c=c["id"])["n"]
        out.append(item)
    out.sort(key=lambda i: str(i["last"]["at"]) if i["last"] else "", reverse=True)
    return {"chats": m.clean_deep(out)}


_sweep_at = 0.0


def _status_of(uid: int) -> str:
    r = q1(f"SELECT {ST_SQL} AS st FROM users us WHERE us.id=:i", i=uid, **st_args())
    return (r or {}).get("st") or "available"


def _wants(mute: int, status: str, username: str, body: str) -> bool:
    """Teams-style alert rules: Do not disturb silences everything; a chat can be muted or set to mentions only."""
    if status in QUIET or mute == 1:
        return False
    return mute != 2 or f"@{username}".lower() in (body or "").lower()


def alertees(chat_id: int, sender_id: int, body: str) -> list:
    rows = q(f"""SELECT cm.user_id,cm.mute,us.username,{ST_SQL} AS st FROM chat_members cm JOIN users us ON us.id=cm.user_id
                 WHERE cm.chat_id=:c AND cm.removed=0 AND cm.user_id<>:s AND us.is_active=1""", c=chat_id, s=sender_id, **st_args())
    return [r["user_id"] for r in rows if _wants(r["mute"] or 0, r["st"], r["username"], body)]


def _missed(meeting_id: int, user_id: int, who: str):
    """Log one missed call and alert the person, once per call."""
    if q1("SELECT 1 AS x FROM call_missed WHERE meeting_id=:m AND user_id=:u", m=meeting_id, u=user_id):
        return
    try:
        insert(db.call_missed, meeting_id=meeting_id, user_id=user_id)
    except Exception:
        return
    insert(db.notifications, user_id=user_id, meeting_id=meeting_id, message=f"Missed call from {who}", is_read=0)
    try:
        import push
        push.send([user_id], {"type": "missed", "title": "Missed call", "body": f"{who} called you", "url": "/calls", "tag": f"call-{meeting_id}"}, ttl=86400)
    except Exception:
        pass


def sweep_missed():
    """A call nobody answered becomes a 'Missed call' entry plus an alert, even if the person's apps were all closed."""
    global _sweep_at
    if time.time() - _sweep_at < 5:
        return
    _sweep_at = time.time()
    n = datetime.utcnow()
    for r in q("""SELECT mt.id,mt.title,us.name AS who,a.user_id FROM meetings mt JOIN meeting_attendees a ON a.meeting_id=mt.id
                  JOIN users us ON us.id=mt.organizer_id
                  WHERE mt.instant=1 AND mt.cancelled=0 AND a.response='pending' AND COALESCE(a.invited_at,mt.start_at)<:old AND COALESCE(a.invited_at,mt.start_at)>:lim
                  AND NOT EXISTS (SELECT 1 FROM call_missed k WHERE k.meeting_id=mt.id AND k.user_id=a.user_id) LIMIT 50""",
                 old=n - timedelta(seconds=45), lim=n - timedelta(hours=12)):
        _missed(r["id"], r["user_id"], r["who"])


@router.get("/api/notify/feed")
def notify_feed(msg: int = -1, note: int = -1, call: int = -1, u: dict = Depends(m.signed_in)):
    """Desktop popups: new messages/notifications since the given ids. First call (-1) only returns the current ids.
    Also says which calls are still ringing (so popups stop when the caller hangs up or it is answered elsewhere)."""
    sweep_missed()
    now = datetime.utcnow()
    st = _status_of(u["id"])
    mx = q1("""SELECT COALESCE(MAX(g.id),0) AS n FROM messages g JOIN chat_members cm ON cm.chat_id=g.chat_id AND cm.user_id=:u
               WHERE cm.removed=0""", u=u["id"])["n"]
    nx = q1("SELECT COALESCE(MAX(id),0) AS n FROM notifications WHERE user_id=:u", u=u["id"])["n"]
    items, calls = [], []
    cx = q1("SELECT COALESCE(MAX(id),0) AS n FROM meetings")["n"]
    ringing = [r["id"] for r in q("""SELECT mt.id FROM meetings mt JOIN meeting_attendees a ON a.meeting_id=mt.id AND a.user_id=:u
                  WHERE (mt.instant=1 OR a.invited_at IS NOT NULL) AND mt.cancelled=0 AND mt.ended_at IS NULL AND a.response='pending' AND mt.organizer_id<>:u AND COALESCE(a.invited_at,mt.start_at)>=:t
                  AND (COALESCE(a.invited_at,mt.start_at)>=:g OR EXISTS (SELECT 1 FROM meeting_presence p WHERE p.meeting_id=mt.id AND p.last_seen>=:f))""",
                  u=u["id"], t=now - timedelta(seconds=45), g=now - timedelta(seconds=15), f=now - timedelta(seconds=15))]
    if st in QUIET:
        ringing = []
    if call >= 0 and st not in QUIET:   # someone just started a meeting with this person in it: ring
        for r in q("""SELECT mt.id,mt.title,us.name AS who FROM meetings mt JOIN meeting_attendees a ON a.meeting_id=mt.id AND a.user_id=:u
                      JOIN users us ON us.id=mt.organizer_id
                      WHERE ((mt.id>:a AND mt.start_at>=:t AND mt.start_at<=:n) OR (a.invited_at>=:t AND a.invited_at<=:n AND a.response='pending' AND mt.ended_at IS NULL))
                      AND mt.cancelled=0 AND mt.organizer_id<>:u
                      ORDER BY mt.id LIMIT 3""", u=u["id"], a=call, t=now - timedelta(seconds=90), n=now + timedelta(seconds=5)):
            au = (r["title"] or "").startswith("Audio call")
            calls.append({"id": r["id"], "title": r["title"], "who": r["who"], "audio": au, "path": f'/meet/{r["id"]}' + ("?audio=1" if au else "")})
    if msg >= 0 and st not in QUIET:
        for r in q("""SELECT g.id,g.chat_id,g.body,g.file_name,us.name AS sender,c.kind,c.name AS cname,cm.mute,me.username AS me_user
                      FROM messages g JOIN chat_members cm ON cm.chat_id=g.chat_id AND cm.user_id=:u AND cm.removed=0
                      JOIN chats c ON c.id=g.chat_id JOIN users us ON us.id=g.user_id JOIN users me ON me.id=:u
                      WHERE g.id>:a AND g.user_id<>:u AND g.deleted=0 AND g.kind IS NULL ORDER BY g.id LIMIT 5""", u=u["id"], a=msg):
            if not _wants(r["mute"] or 0, st, r["me_user"], r["body"]):
                continue
            body = plain(r["body"]) or ("Sent a file: " + (r["file_name"] or "attachment"))
            title = r["sender"] if r["kind"] == "direct" else f'{r["sender"]} in {r["cname"] or "chat"}'
            items.append({"title": title, "body": body[:160], "path": f'/chat/{r["chat_id"]}', "chat_id": r["chat_id"]})
    if note >= 0 and st not in QUIET:
        for r in q("SELECT id,message,chat_id,meeting_id,task_id FROM notifications WHERE user_id=:u AND id>:a AND message NOT LIKE '% started a meeting:%' AND message NOT LIKE '% added you to a call.%' ORDER BY id LIMIT 5", u=u["id"], a=note):
            mt = q1("SELECT instant FROM meetings WHERE id=:i", i=r["meeting_id"]) if r["meeting_id"] else None
            path = "/calls" if mt and mt["instant"] else f'/meet/{r["meeting_id"]}' if r["meeting_id"] else (f'/chat/{r["chat_id"]}' if r["chat_id"] else '/notifications')
            items.append({"title": "SPR Workspace", "body": (r["message"] or "")[:160], "path": path})
    return {"msg": mx, "note": nx, "call": cx, "items": items, "calls": calls, "ringing": ringing, "status": st}


class StatusIn(BaseModel):
    status: str
    minutes: Optional[int] = None


@router.put("/api/me/status")
def set_status(b: StatusIn, u: dict = Depends(m.signed_in)):
    if b.status not in ("available", "busy", "dnd", "away"):
        raise HTTPException(400, "Unknown status")
    until = datetime.utcnow() + timedelta(minutes=b.minutes) if (b.minutes and b.status != "available") else None
    x("UPDATE users SET status=:s, status_until=:t WHERE id=:i", s=b.status, t=until, i=u["id"])
    return {"status": b.status, "status_until": (until.isoformat() + "Z") if until else None}


class MuteIn(BaseModel):
    mode: int


@router.put("/api/chats/{cid}/mute")
def set_mute(cid: int, b: MuteIn, u: dict = Depends(m.signed_in)):
    if b.mode not in (0, 1, 2):
        raise HTTPException(400, "Unknown mode")
    _access(cid, u)
    x("UPDATE chat_members SET mute=:m WHERE chat_id=:c AND user_id=:u", m=b.mode, c=cid, u=u["id"])
    return {"mute": b.mode}


@router.get("/api/chats/unread-count")
def chat_unread(u: dict = Depends(m.signed_in)):
    n = q1("""SELECT COUNT(*) AS n FROM messages g JOIN chat_members cm ON cm.chat_id=g.chat_id AND cm.user_id=:u
              WHERE cm.removed=0 AND g.id>cm.last_read_id AND g.user_id<>:u AND g.deleted=0 AND g.kind IS NULL""", u=u["id"])["n"]
    return {"count": n}


@router.get("/api/chats/{cid}")
def chat_info(cid: int, u: dict = Depends(m.signed_in)):
    c, mem, cut, can_post = _access(cid, u)
    info = {"id": c["id"], "kind": c["kind"], "name": c["name"], "description": c["description"], "team_id": c["team_id"],
            "removed": mem["removed"], "can_post": can_post, "mute": mem["mute"] or 0, "pinned": mem["pinned"] or 0}
    if c["team_id"]:
        info["team_name"] = q1("SELECT name FROM teams WHERE id=:i", i=c["team_id"])["name"]
    if c["kind"] == "direct":
        o = q1(f"""SELECT us.id,us.name,us.title,us.email,us.phone,us.pastel_color,us.last_seen,us.status_msg,{ST_SQL} AS status
                  FROM chat_members x JOIN users us ON us.id=x.user_id
                  WHERE x.chat_id=:c AND x.user_id<>:u""", c=cid, u=u["id"], **st_args())
        info["other"] = o
        info["name"] = o["name"] if o else "Unknown"
    else:
        info["members"] = q(f"""SELECT us.id,us.name,us.title,us.pastel_color,us.username,us.last_seen,{ST_SQL} AS status FROM chat_members x JOIN users us ON us.id=x.user_id
                               WHERE x.chat_id=:c AND x.removed=0 ORDER BY us.name""", c=cid, **st_args())
    return m.clean_deep(info)


# ---------------------------------------------------------------- messages
MSG_SQL = """SELECT g.*, us.name AS user_name, us.pastel_color AS user_color FROM messages g JOIN users us ON us.id=g.user_id"""


def _shape(rows: List[dict]) -> List[dict]:
    if not rows:
        return []
    ids = [r["id"] for r in rows]
    rx = {}
    for r in q(f"SELECT message_id,user_id,kind FROM reactions WHERE message_id IN ({','.join(str(int(i)) for i in ids)})"):
        rx.setdefault(r["message_id"], {}).setdefault(r["kind"], []).append(r["user_id"])
    votes = {}
    polls = [int(r["id"]) for r in rows if r["poll"] and not r["deleted"]]
    if polls:
        for v in q(f"SELECT message_id,user_id,opt FROM poll_votes WHERE message_id IN ({','.join(map(str, polls))})"):
            votes.setdefault(v["message_id"], {}).setdefault(v["opt"], []).append(v["user_id"])
    out = []
    for r in rows:
        d = {"id": r["id"], "chat_id": r["chat_id"], "user_id": r["user_id"], "user_name": r["user_name"], "user_color": r["user_color"],
             "body": None if r["deleted"] else r["body"], "deleted": r["deleted"], "edited": r["edited"], "created_at": r["created_at"],
             "reactions": rx.get(r["id"], {}), "reply": None, "file": None, "kind": r.get("kind"), "ref": r.get("ref"),
             "pinned": bool(r["pinned_by"]) and not r["deleted"], "forwarded": None if r["deleted"] else r["forwarded"], "poll": None}
        if r["poll"] and not r["deleted"]:
            p = json.loads(r["poll"])
            d["poll"] = {"options": [{"text": o, "votes": votes.get(r["id"], {}).get(n, [])} for n, o in enumerate(p["options"])],
                         "multi": p["multi"], "closed": p["closed"]}
        if r["file_key"] and not r["deleted"]:
            d["file"] = {"name": r["file_name"], "size": r["file_size"], "type": r["file_type"]}
        if r["reply_to"]:
            p = q1("SELECT g.id,g.body,g.deleted,g.file_name,us.name AS user_name FROM messages g JOIN users us ON us.id=g.user_id WHERE g.id=:i", i=r["reply_to"])
            if p:
                d["reply"] = {"id": p["id"], "user_name": p["user_name"], "text": _snippet(p)}
        out.append(d)
    return m.clean_deep(out)


@router.get("/api/chats/{cid}/messages")
def messages(cid: int, after: int = 0, before: int = 0, limit: int = 60, u: dict = Depends(m.signed_in)):
    c, mem, cut, can_post = _access(cid, u)
    limit = max(1, min(limit, 200))
    sql, p = MSG_SQL + " WHERE g.chat_id=:c", {"c": cid}
    if cut is not None:
        sql += " AND g.id<=:cut"
        p["cut"] = cut
    if after:
        rows = q(sql + " AND g.id>:a ORDER BY g.id LIMIT :l", a=after, l=limit, **p)
    else:
        if before:
            sql += " AND g.id<:b"
            p["b"] = before
        rows = list(reversed(q(sql + " ORDER BY g.id DESC LIMIT :l", l=limit, **p)))
    res = {"messages": _shape(rows), "removed": mem["removed"], "can_post": can_post, "typing": [], "seen": []}
    if can_post:
        import extras
        res["typing"] = extras.typing_in(cid, u["id"])
        if c["kind"] != "channel":                     # who has read how far, for the Seen marks
            res["seen"] = q("SELECT user_id,last_read_id FROM chat_members WHERE chat_id=:c AND removed=0 AND user_id<>:u", c=cid, u=u["id"])
    return res


class MsgIn(BaseModel):
    body: str
    reply_to: Optional[int] = None


def _mentions(chat: dict, body: str, u: dict):
    names = {n.lower().rstrip(".") for n in re.findall(r"@([A-Za-z0-9._-]{3,40})", body or "")}
    if not names:
        return
    title = chat["name"] or "a chat"
    for r in q("""SELECT us.id,us.username FROM chat_members cm JOIN users us ON us.id=cm.user_id
                  WHERE cm.chat_id=:c AND cm.removed=0 AND us.is_active=1""", c=chat["id"]):
        if r["username"].lower() in names and r["id"] != u["id"]:
            insert(db.notifications, user_id=r["id"], chat_id=chat["id"], message=f"{u['name']} mentioned you in {title}", is_read=0)


def _post(c, u, body, reply_to=None, file=None, kind=None, ref=None, forwarded=None, poll=None) -> dict:
    if reply_to and not q1("SELECT id FROM messages WHERE id=:i AND chat_id=:c", i=reply_to, c=c["id"]):
        reply_to = None
    f = file or {}
    mid = insert(db.messages, chat_id=c["id"], user_id=u["id"], body=body, reply_to=reply_to, edited=0, deleted=0,
                 file_name=f.get("name"), file_key=f.get("key"), file_size=f.get("size"), file_type=f.get("type"), kind=kind, ref=ref,
                 forwarded=forwarded, poll=poll)
    x("UPDATE chat_members SET last_read_id=:m WHERE chat_id=:c AND user_id=:u", m=mid, c=c["id"], u=u["id"])
    _mentions(c, body or "", u)
    if not kind:
        try:
            import push
            to = alertees(c["id"], u["id"], body or "")
            nm = u["name"] if c["kind"] == "direct" else f'{u["name"]} in {c["name"] or "chat"}'
            push.send(to, {"type": "msg", "title": nm, "body": (plain(body) or ("Sent a file: " + (f.get("name") or "attachment")))[:160],
                           "chat_id": c["id"], "url": f'/chat/{c["id"]}', "tag": f'chat-{c["id"]}'}, ttl=3600)
        except Exception:
            pass
    return _shape(q(MSG_SQL + " WHERE g.id=:i", i=mid))[0]


@router.post("/api/chats/{cid}/messages")
def send(cid: int, b: MsgIn, u: dict = Depends(m.signed_in)):
    c, mem, cut, can_post = _access(cid, u)
    if not can_post:
        raise HTTPException(403, "You were removed from this chat and can no longer post")
    body = b.body.strip()
    if not body:
        raise HTTPException(400, "Message is empty")
    if len(body) > 8000:
        raise HTTPException(400, "Message is too long")
    import extras
    extras.stop_typing(cid, u["id"])
    return {"message": _post(c, u, body, b.reply_to)}


def event(cid: int, actor: dict, kind: str, body: str, ref=None):
    """A system row in the chat (call started, someone added...). Never fails the caller."""
    try:
        c = q1("SELECT * FROM chats WHERE id=:i", i=cid)
        if c:
            _post(c, actor, body, kind=kind, ref=ref)
    except Exception as e:
        print("chat event failed:", e)


@router.post("/api/chats/{cid}/files")
async def send_file(cid: int, file: UploadFile = File(...), body: str = Form(""), u: dict = Depends(m.signed_in)):
    c, mem, cut, can_post = _access(cid, u)
    if not can_post:
        raise HTTPException(403, "You were removed from this chat and can no longer post")
    FILES.mkdir(parents=True, exist_ok=True)
    key, size = secrets.token_hex(16), 0
    path = FILES / key
    too_big = False
    with open(path, "wb") as out:
        while chunk := await file.read(1024 * 1024):
            size += len(chunk)
            if size > MAX_FILE:
                too_big = True
                break
            out.write(chunk)
    if too_big:
        path.unlink(missing_ok=True)
        raise HTTPException(413, "File is larger than 25 MB")
    name = re.sub(r"[\\/\r\n]", "_", file.filename or "file")[:200]
    ctype = (file.content_type or "application/octet-stream")[:100]
    return {"message": _post(c, u, body.strip() or None, None, {"name": name, "key": key, "size": size, "type": ctype})}


@router.get("/api/messages/{mid}/file")
def get_file(mid: int, u: dict = Depends(m.signed_in)):
    g = q1("SELECT * FROM messages WHERE id=:i", i=mid)
    if not g or not g["file_key"] or g["deleted"]:
        raise HTTPException(404, "File not found")
    c, mem, cut, can_post = _access(g["chat_id"], u)
    if cut is not None and g["id"] > cut:
        raise HTTPException(404, "File not found")
    path = FILES / g["file_key"]
    if not path.is_file():
        raise HTTPException(404, "File is no longer on the server")
    img = g["file_type"] in IMAGE_TYPES
    return FileResponse(path, media_type=g["file_type"] if img else "application/octet-stream", filename=g["file_name"],
                        content_disposition_type="inline" if img else "attachment")


def _writable_message(mid: int, u: dict) -> dict:
    g = q1("SELECT * FROM messages WHERE id=:i", i=mid)
    if not g:
        raise HTTPException(404, "Message not found")
    c, mem, cut, can_post = _access(g["chat_id"], u)
    if not can_post:
        raise HTTPException(403, "You can no longer change messages in this chat")
    if g["kind"]:
        raise HTTPException(400, "This line is a record of what happened and cannot be changed")
    return g


@router.put("/api/messages/{mid}")
def edit(mid: int, b: MsgIn, u: dict = Depends(m.signed_in)):
    g = _writable_message(mid, u)
    if g["user_id"] != u["id"] or g["deleted"]:
        raise HTTPException(403, "You can only edit your own messages")
    if not b.body.strip():
        raise HTTPException(400, "Message is empty")
    if len(b.body.strip()) > 8000:
        raise HTTPException(400, "Message is too long")
    x("UPDATE messages SET body=:b, edited=1 WHERE id=:i", b=b.body.strip(), i=mid)
    return {"ok": True}


@router.delete("/api/messages/{mid}")
def delete_msg(mid: int, u: dict = Depends(m.signed_in)):
    g = _writable_message(mid, u)
    if g["user_id"] != u["id"] and not _sa(u):
        raise HTTPException(403, "You can only delete your own messages")
    if g["file_key"]:
        (FILES / g["file_key"]).unlink(missing_ok=True)
    x("UPDATE messages SET deleted=1, body=NULL, file_key=NULL, pinned_by=NULL WHERE id=:i", i=mid)
    if _sa(u) and g["user_id"] != u["id"]:
        audit(u["id"], "message_delete_by_sa", details=str(mid))
    return {"ok": True}


class ReactIn(BaseModel):
    kind: str


@router.post("/api/messages/{mid}/react")
def react(mid: int, b: ReactIn, u: dict = Depends(m.signed_in)):
    if b.kind not in REACTIONS:
        raise HTTPException(400, "Unknown reaction")
    _writable_message(mid, u)
    r = q1("SELECT id FROM reactions WHERE message_id=:m AND user_id=:u AND kind=:k", m=mid, u=u["id"], k=b.kind)
    if r:
        x("DELETE FROM reactions WHERE id=:i", i=r["id"])
    else:
        insert(db.reactions, message_id=mid, user_id=u["id"], kind=b.kind)
    return {"ok": True}


@router.post("/api/chats/{cid}/read")
def mark_read(cid: int, u: dict = Depends(m.signed_in)):
    c, mem, cut, can_post = _access(cid, u)
    if can_post:
        x("UPDATE chat_members SET last_read_id=:m WHERE chat_id=:c AND user_id=:u", m=_max_msg(cid), c=cid, u=u["id"])
    return {"ok": True}


# ---------------------------------------------------------------- search + audit
def name_chats(out: List[dict], u: dict) -> List[dict]:
    names = {c["id"]: c for c in chat_list(u)["chats"]} if out else {}
    for r in out:
        c = names.get(r["chat_id"])
        r["chat_name"] = c["name"] if c else ""
        r["chat_kind"] = c["kind"] if c else ""
    return out


@router.get("/api/search")
def search(term: str = "", u: dict = Depends(m.signed_in)):
    t = term.strip()
    if len(t) < 2:
        return {"messages": []}
    like = "%" + t.replace("%", "").replace("_", "") + "%"
    rows = q(MSG_SQL + """ JOIN chat_members cm ON cm.chat_id=g.chat_id AND cm.user_id=:u
                WHERE g.deleted=0 AND (g.body LIKE :l OR g.file_name LIKE :l)
                AND (cm.removed=0 OR g.id<=COALESCE(cm.read_upto,0))
                ORDER BY g.id DESC LIMIT 40""", u=u["id"], l=like)
    return {"messages": name_chats(_shape(rows), u)}


@router.get("/api/audit")
def audit_log(limit: int = 200, a: dict = Depends(m.sa_only)):
    rows = q("""SELECT l.id,l.action,l.details,l.created_at,us.name AS user_name FROM audit_logs l
                LEFT JOIN users us ON us.id=l.user_id ORDER BY l.id DESC LIMIT :l""", l=max(1, min(limit, 500)))
    return {"log": m.clean(rows)}
