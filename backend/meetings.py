"""SPR Workspace - calendar, scheduled / instant meetings, video-room signalling and recordings.

Video is WebRTC peer to peer (mesh). The server only relays the small signalling messages by polling and stores
the recordings that a participant uploads. Everything times-wise is UTC; the browser shows local time.
"""
import json
import os
import re
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel

import db
import mailer
import main as m
from db import insert, q, q1, x

router = APIRouter()

RECS = db.BASE / "data" / "recordings"
MAX_REC = int(os.getenv("MAX_REC_MB", "1024")) * 1024 * 1024
PRESENT_SECS = 20                       # a participant that has not polled for this long has left
TZ_MIN = int(os.getenv("APP_TZ_MINUTES", "330"))
TZ_NAME = os.getenv("APP_TZ_NAME", "IST")


# ---------------------------------------------------------------- helpers
def _d(v) -> Optional[datetime]:
    """Raw SQL hands datetimes back as text on SQLite and datetime on MySQL."""
    if v is None or isinstance(v, datetime):
        return v
    return datetime.fromisoformat(str(v).replace("T", " ").replace("Z", "")[:26])


def _parse(s: str, what: str) -> datetime:
    try:
        d = datetime.fromisoformat(s.strip().replace("Z", "+00:00"))
    except Exception:
        raise HTTPException(400, f"{what} is not a valid date and time")
    if d.tzinfo is not None:
        d = d.astimezone(timezone.utc).replace(tzinfo=None)
    return d


def _label(d: datetime) -> str:
    return (d + timedelta(minutes=TZ_MIN)).strftime("%d %b, %I:%M %p").lstrip("0") + " " + TZ_NAME


def _meeting(mid: int) -> dict:
    mt = q1("SELECT * FROM meetings WHERE id=:i", i=mid)
    if not mt:
        raise HTTPException(404, "Meeting not found")
    for k in ("start_at", "end_at", "repeat_until", "call_started_at", "ended_at"):
        mt[k] = _d(mt[k])
    return mt


def _chat_member(chat_id: Optional[int], uid: int) -> bool:
    return bool(chat_id and q1("SELECT id FROM chat_members WHERE chat_id=:c AND user_id=:u AND removed=0", c=chat_id, u=uid))


def _can_see(mt: dict, u: dict) -> bool:
    if u["role"] == "superadmin" or mt["organizer_id"] == u["id"]:
        return True
    if q1("SELECT id FROM meeting_attendees WHERE meeting_id=:m AND user_id=:u", m=mt["id"], u=u["id"]):
        return True
    return _chat_member(mt["chat_id"], u["id"])


def _see(mid: int, u: dict) -> dict:
    mt = _meeting(mid)
    if not _can_see(mt, u):
        raise HTTPException(404, "Meeting not found")
    return mt


def _organizer_or_sa(mt: dict, u: dict):
    if u["role"] != "superadmin" and mt["organizer_id"] != u["id"]:
        raise HTTPException(403, "Only the organiser or the Super Admin can do that")


def _attendees(mid: int) -> List[dict]:
    return q("""SELECT a.user_id AS id, a.response, us.name, us.username, us.email, us.pastel_color, us.title, us.photo
                FROM meeting_attendees a JOIN users us ON us.id=a.user_id WHERE a.meeting_id=:m ORDER BY us.name""", m=mid)


def _fresh_cut() -> datetime:
    return datetime.utcnow() - timedelta(seconds=PRESENT_SECS)


def _live_count(mid: int) -> int:
    return q1("SELECT COUNT(*) AS n FROM meeting_presence WHERE meeting_id=:m AND last_seen>=:c", m=mid, c=_fresh_cut())["n"]


def _is_audio(mt: dict) -> bool:
    return bool(mt.get("instant")) and (mt["title"] or "").startswith("Audio call")


def _call_title(mt: dict, u: Optional[dict]) -> str:
    """What this person should see. A call is named after the other side: the group, or the people in it."""
    if not mt.get("instant") or not u:
        return mt["title"]
    if mt["chat_id"]:
        c = q1("SELECT name,kind FROM chats WHERE id=:i", i=mt["chat_id"])
        if c and c["kind"] != "direct" and c["name"]:
            return c["name"]
    names = [a["name"] for a in _attendees(mt["id"]) if a["id"] not in (u["id"], mt["organizer_id"])]
    if mt["organizer_id"] != u["id"]:
        org = q1("SELECT name FROM users WHERE id=:i", i=mt["organizer_id"])
        if org:
            names.insert(0, org["name"])
    if not names:
        return mt["title"]
    return ", ".join(names[:3]) + (f" and {len(names) - 3} more" if len(names) > 3 else "")


def _shape(mt: dict, u: Optional[dict] = None, full: bool = True) -> dict:
    out = {"id": mt["id"], "title": _call_title(mt, u), "audio": _is_audio(mt), "description": mt["description"], "start_at": mt["start_at"], "end_at": mt["end_at"],
           "organizer_id": mt["organizer_id"], "chat_id": mt["chat_id"], "recurrence": mt["recurrence"],
           "repeat_until": mt["repeat_until"], "cancelled": bool(mt["cancelled"]), "instant": bool(mt.get("instant")), "live": _live_count(mt["id"])}
    org = q1("SELECT name FROM users WHERE id=:i", i=mt["organizer_id"])
    out["organizer_name"] = org["name"] if org else ""
    if mt["chat_id"]:
        c = q1("SELECT name,kind FROM chats WHERE id=:i", i=mt["chat_id"])
        out["chat_name"] = c["name"] if c and c["name"] else ""
    if full:
        out["attendees"] = _attendees(mt["id"])
        if u:
            mine = next((a for a in out["attendees"] if a["id"] == u["id"]), None)
            out["my_response"] = mine["response"] if mine else ("organizer" if mt["organizer_id"] == u["id"] else None)
        out["recordings"] = q("""SELECT r.id,r.seconds,r.size,r.created_at,us.name AS by_name FROM recordings r
                                 JOIN users us ON us.id=r.user_id WHERE r.meeting_id=:m ORDER BY r.id DESC""", m=mt["id"])
        out["recording_by"] = mt["recording_by"]
    return m.clean_deep(out)


def _add_months(d: datetime, n: int) -> datetime:
    mo = d.month - 1 + n
    y, mo = d.year + mo // 12, mo % 12 + 1
    day = d.day
    while day > 28:
        try:
            return d.replace(year=y, month=mo, day=day)
        except ValueError:
            day -= 1
    return d.replace(year=y, month=mo, day=day)


def _nth(start: datetime, rec: str, i: int) -> datetime:
    if rec == "daily":
        return start + timedelta(days=i)
    if rec == "weekly":
        return start + timedelta(weeks=i)
    return _add_months(start, i)


def _occurrences(mt: dict, lo: datetime, hi: datetime):
    s, e = mt["start_at"], mt["end_at"]
    dur = e - s
    if mt["recurrence"] == "none":
        return [(s, e)] if e >= lo and s <= hi else []
    out, i = [], 0
    until = mt["repeat_until"]
    while i < 800:
        cur = _nth(s, mt["recurrence"], i)
        if cur > hi or (until and cur.date() > until.date()):
            break
        if cur + dur >= lo:
            out.append((cur, cur + dur))
        i += 1
    return out


def _notify(user_id: int, mid: int, message: str):
    insert(db.notifications, user_id=user_id, meeting_id=mid, message=message, is_read=0)


def _ics(mt: dict, attendees: List[dict]) -> str:
    f = lambda d: d.strftime("%Y%m%dT%H%M%SZ")
    esc = lambda t: (t or "").replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")
    rule = {"daily": "FREQ=DAILY", "weekly": "FREQ=WEEKLY", "monthly": "FREQ=MONTHLY"}.get(mt["recurrence"])
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//SPR Workspace//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "BEGIN:VEVENT",
             f"UID:meeting-{mt['id']}@spr-workspace", f"DTSTAMP:{f(datetime.utcnow())}", f"DTSTART:{f(mt['start_at'])}",
             f"DTEND:{f(mt['end_at'])}", f"SUMMARY:{esc(mt['title'])}", f"DESCRIPTION:{esc(mt['description'])}"]
    if rule:
        lines.append("RRULE:" + rule + (";UNTIL=" + f(mt["repeat_until"].replace(hour=23, minute=59, second=59)) if mt["repeat_until"] else ""))
    lines += ["END:VEVENT", "END:VCALENDAR"]
    return "\r\n".join(lines) + "\r\n"


def _mail_invites(mt: dict, org: dict, people: List[dict], verb: str):
    if not mailer.configured():
        return
    ics = _ics(mt, people)
    for p in people:
        if p.get("email"):
            mailer.send_invite(p["email"], f"{verb}: {mt['title']}",
                               f"{org['name']} {verb.lower()} a meeting.\n\n{mt['title']}\n{_label(mt['start_at'])} to {_label(mt['end_at'])}\n\n"
                               f"{mt['description'] or ''}\n\nJoin from SPR Workspace > Calendar.\n", ics)


# ---------------------------------------------------------------- people search
@router.get("/api/people")
def people(q_: str = Query("", alias="q"), limit: int = 25, u: dict = Depends(m.signed_in)):
    t = q_.strip().lower()
    import chat
    rows = q(f"""SELECT us.id,us.username,us.name,us.email,us.title,us.role,us.pastel_color,us.last_seen,{chat.ST_SQL} AS status,
                       us.department_id,d.name AS department
                FROM users us LEFT JOIN departments d ON d.id=us.department_id WHERE us.is_active=1 ORDER BY us.name""", **chat.st_args())
    now = datetime.utcnow()
    out = []
    for r in rows:
        hay = " ".join(str(r.get(k) or "") for k in ("name", "username", "email", "title", "department")).lower()
        if t and not all(w in hay for w in t.split()):
            continue
        ls = _d(r["last_seen"])
        r["online"] = bool(ls and (now - ls).total_seconds() < 120)
        out.append(r)
    out.sort(key=lambda r: (not r["online"], r["name"].lower()) if not t else (not r["name"].lower().startswith(t), r["name"].lower()))
    return {"people": m.clean(out[:max(1, min(limit, 100))])}


# ---------------------------------------------------------------- calendar CRUD
class MeetIn(BaseModel):
    title: str
    description: Optional[str] = None
    start_at: str
    end_at: str
    attendee_ids: List[int] = []
    chat_id: Optional[int] = None
    recurrence: str = "none"
    repeat_until: Optional[str] = None


def _check(b: MeetIn, u: dict):
    title = b.title.strip()
    if not title or len(title) > 160:
        raise HTTPException(400, "Give the meeting a title (up to 160 characters)")
    s, e = _parse(b.start_at, "Start"), _parse(b.end_at, "End")
    if e <= s:
        raise HTTPException(400, "The end must be after the start")
    if e - s > timedelta(hours=24):
        raise HTTPException(400, "A meeting can be at most 24 hours long")
    if b.recurrence not in ("none", "daily", "weekly", "monthly"):
        raise HTTPException(400, "Repeat must be none, daily, weekly or monthly")
    until = _parse(b.repeat_until, "Repeat until") if b.repeat_until and b.recurrence != "none" else None
    if b.chat_id and not (u["role"] == "superadmin" or _chat_member(b.chat_id, u["id"])):
        raise HTTPException(403, "You are not a member of that chat")
    return title, s, e, until


def _people_ids(b: MeetIn, u: dict) -> List[int]:
    ids = set(b.attendee_ids)
    if b.chat_id and not ids:
        ids = {r["user_id"] for r in q("SELECT user_id FROM chat_members WHERE chat_id=:c AND removed=0", c=b.chat_id)}
    ids.discard(u["id"])
    if ids:
        ok = {r["id"] for r in q("SELECT id FROM users WHERE is_active=1 AND id IN (" + ",".join(str(int(i)) for i in ids) + ")")}
        ids &= ok
    return sorted(ids)


def _post_to_chat(chat_id: int, u: dict, body: str):
    import chat
    c = q1("SELECT * FROM chats WHERE id=:i", i=chat_id)
    if c and _chat_member(chat_id, u["id"]):
        chat._post(c, u, body)


def _event(mt: dict, kind: str, body: str, actor_id: Optional[int] = None):
    if not mt["chat_id"]:
        return
    import chat
    actor = q1("SELECT id,name FROM users WHERE id=:i", i=actor_id or mt["organizer_id"])
    if actor:
        chat.event(mt["chat_id"], actor, kind, body, ref=mt["id"])


def _dur(sec: int) -> str:
    sec = max(0, int(sec))
    h, r = divmod(sec, 3600)
    mi, se = divmod(r, 60)
    return f"{h}h {mi}m {se}s" if h else (f"{mi}m {se}s" if mi else f"{se}s")


def _lines(mid: int) -> dict:
    """Why someone being called may not pick up: {user id: incall | presenting | dnd}."""
    import chat
    a = chat.st_args()
    out = {}
    for r in q("SELECT user_id FROM meeting_attendees WHERE meeting_id=:m AND response='pending'", m=mid):
        live = q("SELECT state FROM meeting_presence WHERE user_id=:u AND meeting_id<>:m AND last_seen>=:f", u=r["user_id"], m=mid, f=a["fresh"])
        st = "presenting" if any("s1" in (p["state"] or "") for p in live) else "dnd" if chat._status_of(r["user_id"]) == "dnd" else "incall" if live else ""
        if st:
            out[str(r["user_id"])] = st
    return out


def _end_call(mid: int):
    """Close the live call once, and tell the chat how it went."""
    now = datetime.utcnow().replace(microsecond=0)
    r = x("UPDATE meetings SET ended_at=:n, recording_by=NULL WHERE id=:m AND ended_at IS NULL AND call_started_at IS NOT NULL", n=now, m=mid)
    if not r.rowcount:
        return
    mt = _meeting(mid)
    if mt["instant"]:                              # a phone-style call: it only happened if someone picked up
        ppl = q("SELECT user_id,response FROM meeting_attendees WHERE meeting_id=:m", m=mid)
        if ppl and not any(p["response"] == "accepted" for p in ppl):
            _event(mt, "call_end", "Call declined" if all(p["response"] == "declined" for p in ppl) else "Missed call")
        else:
            _event(mt, "call_end", f"Call ended {_dur((now - mt['call_started_at']).total_seconds())}")
        import chat
        who = (q1("SELECT name FROM users WHERE id=:i", i=mt["organizer_id"]) or {}).get("name") or "Someone"
        for p in ppl:
            if p["response"] == "pending":
                chat._missed(mid, p["user_id"], who)
    elif mt["had_joined"]:
        _event(mt, "call_end", f"Call ended {_dur((now - mt['call_started_at']).total_seconds())}")
    else:
        _event(mt, "call_end", "Missed call")


@router.get("/api/meetings/status")
def status(ids: str = "", u: dict = Depends(m.signed_in)):
    out = {}
    for i in [int(t) for t in ids.split(",") if t.strip().isdigit()][:60]:
        try:
            mt = _meeting(i)
        except HTTPException:
            continue
        if not _can_see(mt, u):
            continue
        live = _live_count(i)
        state = "cancelled" if mt["cancelled"] else "live" if (live or (mt["call_started_at"] and not mt["ended_at"])) else "ended" if mt["ended_at"] else "scheduled"
        recs = q("SELECT id,seconds,size FROM recordings WHERE meeting_id=:m ORDER BY id", m=i)
        out[i] = m.clean_deep({"state": state, "call": bool(mt["instant"]), "audio": _is_audio(mt), "title": _call_title(mt, u), "start_at": mt["call_started_at"] or mt["start_at"], "end_at": mt["ended_at"],
                               "seconds": int((mt["ended_at"] - mt["call_started_at"]).total_seconds()) if mt["ended_at"] and mt["call_started_at"] else 0,
                               "live": live, "recordings": recs})
    return {"status": out}

@router.get("/api/calls")
def call_history(u: dict = Depends(m.signed_in)):
    """Teams-style call history: calls I placed or was rung for, newest first."""
    rows = q("""SELECT DISTINCT mt.id FROM meetings mt
                LEFT JOIN meeting_attendees a ON a.meeting_id=mt.id AND a.user_id=:u
                WHERE mt.instant=1 AND mt.cancelled=0 AND (mt.organizer_id=:u OR a.id IS NOT NULL)
                ORDER BY mt.id DESC LIMIT 100""", u=u["id"])
    out = []
    for r in rows:
        mt = _meeting(r["id"])
        ppl = [a for a in _attendees(mt["id"]) if a["id"] != u["id"]]
        if mt["organizer_id"] != u["id"]:
            org = q1("SELECT id,name,username,email,pastel_color,title,photo FROM users WHERE id=:i", i=mt["organizer_id"])
            if org:
                ppl.insert(0, org)
        mine = mt["organizer_id"] == u["id"]
        missed = bool(q1("SELECT 1 AS x FROM call_missed WHERE meeting_id=:m AND user_id=:u", m=mt["id"], u=u["id"]))
        rs = {a["user_id"]: a["response"] for a in q("SELECT user_id,response FROM meeting_attendees WHERE meeting_id=:m", m=mt["id"])}
        answered = not rs or "accepted" in rs.values()
        way = "outgoing" if mine else "declined" if rs.get(u["id"]) == "declined" else "missed" if missed else "incoming"
        start = mt["call_started_at"] or mt["start_at"]
        secs = int((mt["ended_at"] - mt["call_started_at"]).total_seconds()) if mt["ended_at"] and mt["call_started_at"] else 0
        out.append(m.clean_deep({"id": mt["id"], "direction": way, "answered": answered,
                                 "title": _call_title(mt, u), "start_at": start, "seconds": secs if answered else 0, "live": mt["ended_at"] is None and bool(mt["had_joined"]),
                                 "chat_id": mt["chat_id"], "people": ppl[:4], "count": len(ppl)}))
    return {"calls": out}



@router.get("/api/meetings")
def list_meetings(frm: Optional[str] = Query(None, alias="from"), to: Optional[str] = None, u: dict = Depends(m.signed_in)):
    lo = _parse(frm, "From") if frm else datetime.utcnow() - timedelta(days=1)
    hi = _parse(to, "To") if to else lo + timedelta(days=62)
    if hi - lo > timedelta(days=400):
        raise HTTPException(400, "Pick a shorter range")
    rows = q("""SELECT DISTINCT mt.id FROM meetings mt
                LEFT JOIN meeting_attendees a ON a.meeting_id=mt.id AND a.user_id=:u
                LEFT JOIN chat_members cm ON cm.chat_id=mt.chat_id AND cm.user_id=:u AND cm.removed=0
                WHERE mt.cancelled=0 AND COALESCE(mt.instant,0)=0 AND (mt.organizer_id=:u OR a.id IS NOT NULL OR cm.id IS NOT NULL)""", u=u["id"])
    out = []
    for r in rows:
        mt = _meeting(r["id"])
        occ = _occurrences(mt, lo, hi)
        if not occ:
            continue
        base = _shape(mt, u, full=False)
        mine = q1("SELECT response FROM meeting_attendees WHERE meeting_id=:m AND user_id=:u", m=mt["id"], u=u["id"])
        base["my_response"] = mine["response"] if mine else ("organizer" if mt["organizer_id"] == u["id"] else None)
        base["attendee_count"] = q1("SELECT COUNT(*) AS n FROM meeting_attendees WHERE meeting_id=:m", m=mt["id"])["n"] + 1
        for s, e in occ:
            out.append({**base, "start_at": s.isoformat() + "Z", "end_at": e.isoformat() + "Z"})
    out.sort(key=lambda r: r["start_at"])
    return {"meetings": out}


@router.post("/api/meetings")
def create(b: MeetIn, u: dict = Depends(m.signed_in)):
    title, s, e, until = _check(b, u)
    ids = _people_ids(b, u)
    mid = insert(db.meetings, title=title, description=(b.description or "").strip() or None, start_at=s, end_at=e,
                 organizer_id=u["id"], chat_id=b.chat_id or None, recurrence=b.recurrence, repeat_until=until,
                 cancelled=0, reminded=0)
    for i in ids:
        insert(db.meeting_attendees, meeting_id=mid, user_id=i, response="pending")
        _notify(i, mid, f"{u['name']} invited you to {title} on {_label(s)}")
    mt = _meeting(mid)
    _mail_invites(mt, u, _attendees(mid), "Invitation")
    if b.chat_id:
        _post_to_chat(b.chat_id, u, f"Meeting scheduled: {title}, {_label(s)}\n/meet/{mid}")
    db.audit(u["id"], "meeting_create", details=f"{title} ({mid})")
    return {"meeting": _shape(mt, u)}


class InstantIn(BaseModel):
    title: Optional[str] = None
    chat_id: Optional[int] = None
    attendee_ids: List[int] = []
    audio: bool = False


@router.post("/api/meetings/{mid}/decline")
def decline_call(mid: int, u: dict = Depends(m.signed_in)):
    """Declined a ringing call: stop ringing on this person's devices and do not count it as missed."""
    _see(mid, u)
    x("UPDATE meeting_attendees SET response='declined' WHERE meeting_id=:m AND user_id=:u AND response='pending'", m=mid, u=u["id"])
    return {"ok": True}


@router.post("/api/meetings/instant")
def instant(b: InstantIn, u: dict = Depends(m.signed_in)):
    """Call now: everyone in a chat, or picked people. This is a phone-style call, never a calendar meeting."""
    word = "Audio call" if b.audio else "Call"
    ids = set(b.attendee_ids)
    name = (b.title or "").strip()
    if b.chat_id:
        c = q1("SELECT * FROM chats WHERE id=:i", i=b.chat_id)
        if not c or not _chat_member(b.chat_id, u["id"]):
            raise HTTPException(403, "You can only start a call in a chat you are in")
        ids |= {r["user_id"] for r in q("SELECT user_id FROM chat_members WHERE chat_id=:c AND removed=0", c=b.chat_id)}
        if not name:
            name = f"{word} in {c['name']}" if c["name"] else f"{word} with {u['name']}"
    ids.discard(u["id"])
    if ids:
        ids &= {r["id"] for r in q("SELECT id FROM users WHERE is_active=1 AND id IN (" + ",".join(str(int(i)) for i in ids) + ")")}
    now = datetime.utcnow().replace(microsecond=0)
    meet = not ids and not b.chat_id               # "Meet now" in the calendar: a real meeting, nobody is being called
    title = name or f"{'Meeting' if meet else word} with {u['name']}"
    mid = insert(db.meetings, title=title, start_at=now, end_at=now + timedelta(hours=1), organizer_id=u["id"],
                 chat_id=b.chat_id or None, recurrence="none", cancelled=0, reminded=1, call_started_at=now, had_joined=0, instant=0 if meet else 1)
    for i in ids:
        insert(db.meeting_attendees, meeting_id=mid, user_id=i, response="pending")      # the ring tells them; a missed call is logged if they do not answer
    if b.chat_id:
        import chat
        chat.event(b.chat_id, u, "call", "Audio call started" if b.audio else "Call started", ref=mid)
    try:
        import push
        push.send([k for k in ids if __import__('chat')._status_of(k) not in __import__('chat').QUIET], {"type": "call", "id": mid, "who": u["name"], "audio": bool(b.audio), "title": f'{u["name"]} is calling',
                              "body": "Audio call" if b.audio else "Video call",
                              "url": f"/meet/{mid}" + ("?audio=1" if b.audio else ""), "tag": f"call-{mid}"}, ttl=45, urgent=True)
    except Exception:
        pass
    return {"meeting": _shape(_meeting(mid), u)}


@router.get("/api/meetings/{mid}")
def get_meeting(mid: int, u: dict = Depends(m.signed_in)):
    return {"meeting": _shape(_see(mid, u), u)}


@router.put("/api/meetings/{mid}")
def update(mid: int, b: MeetIn, u: dict = Depends(m.signed_in)):
    mt = _meeting(mid)
    _organizer_or_sa(mt, u)
    if mt["cancelled"]:
        raise HTTPException(400, "This meeting was cancelled")
    title, s, e, until = _check(b, u)
    ids = [i for i in _people_ids(b, u) if i != mt["organizer_id"]]
    old = {r["user_id"] for r in q("SELECT user_id FROM meeting_attendees WHERE meeting_id=:m", m=mid)}
    moved = s != mt["start_at"] or e != mt["end_at"]
    x("""UPDATE meetings SET title=:t,description=:d,start_at=:s,end_at=:e,chat_id=:c,recurrence=:r,repeat_until=:ru,reminded=:rm WHERE id=:i""",
      t=title, d=(b.description or "").strip() or None, s=s, e=e, c=b.chat_id or None, r=b.recurrence, ru=until,
      rm=0 if moved else mt["reminded"], i=mid)
    for i in set(ids) - old:
        insert(db.meeting_attendees, meeting_id=mid, user_id=i, response="pending")
        _notify(i, mid, f"{u['name']} invited you to {title} on {_label(s)}")
    for i in old - set(ids):
        x("DELETE FROM meeting_attendees WHERE meeting_id=:m AND user_id=:u", m=mid, u=i)
        _notify(i, mid, f"You were removed from the meeting {title}")
    if moved:
        for i in set(ids) & old:
            x("UPDATE meeting_attendees SET response='pending' WHERE meeting_id=:m AND user_id=:u", m=mid, u=i)
            _notify(i, mid, f"{title} was moved to {_label(s)}")
        _mail_invites(_meeting(mid), u, _attendees(mid), "Updated")
    return {"meeting": _shape(_meeting(mid), u)}


@router.delete("/api/meetings/{mid}")
def cancel(mid: int, u: dict = Depends(m.signed_in)):
    mt = _meeting(mid)
    _organizer_or_sa(mt, u)
    x("UPDATE meetings SET cancelled=1 WHERE id=:i", i=mid)
    for r in q("SELECT user_id FROM meeting_attendees WHERE meeting_id=:m", m=mid):
        _notify(r["user_id"], mid, f"{mt['title']} on {_label(mt['start_at'])} was cancelled")
    db.audit(u["id"], "meeting_cancel", details=f"{mt['title']} ({mid})")
    return {"ok": True}


class RespIn(BaseModel):
    response: str


@router.post("/api/meetings/{mid}/respond")
def respond(mid: int, b: RespIn, u: dict = Depends(m.signed_in)):
    if b.response not in ("accepted", "declined"):
        raise HTTPException(400, "Response must be accepted or declined")
    mt = _see(mid, u)
    if not q1("SELECT id FROM meeting_attendees WHERE meeting_id=:m AND user_id=:u", m=mid, u=u["id"]):
        raise HTTPException(400, "You are not on the invitation list")
    x("UPDATE meeting_attendees SET response=:r WHERE meeting_id=:m AND user_id=:u", r=b.response, m=mid, u=u["id"])
    if mt["organizer_id"] != u["id"]:
        _notify(mt["organizer_id"], mid, f"{u['name']} {b.response} {mt['title']}")
    return {"ok": True}


@router.get("/api/meetings/{mid}/ics")
def ics(mid: int, u: dict = Depends(m.signed_in)):
    mt = _see(mid, u)
    return Response(_ics(mt, []), media_type="text/calendar",
                    headers={"Content-Disposition": 'attachment; filename="meeting.ics"'})


# ---------------------------------------------------------------- live room: join / poll / signal / chat
def _me_in(mid: int, u: dict) -> dict:
    p = q1("SELECT * FROM meeting_presence WHERE meeting_id=:m AND user_id=:u", m=mid, u=u["id"])
    if not p:
        raise HTTPException(409, "Join the meeting first")
    return p


def _ice() -> list:
    """STUN is what lets two people on different networks find each other; add a TURN relay through ICE_SERVERS."""
    base = [{"urls": ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302", "stun:stun.cloudflare.com:3478"]}]
    try:
        extra = json.loads(os.getenv("ICE_SERVERS", "[]"))
    except Exception:
        extra = []
    return base + extra


@router.post("/api/meetings/{mid}/join")
def join(mid: int, u: dict = Depends(m.signed_in)):
    mt = _see(mid, u)
    if mt["cancelled"]:
        raise HTTPException(400, "This meeting was cancelled")
    if mt["instant"] and mt["ended_at"]:           # a finished call stays finished; ring again to talk again
        raise HTTPException(400, "This call has ended")
    now = datetime.utcnow()
    sid = secrets.token_hex(8)
    if not _live_count(mid):                       # first one in: a new call begins (or the first call is joined)
        if mt["ended_at"] or not mt["call_started_at"]:
            x("UPDATE meetings SET call_started_at=:n, ended_at=NULL, had_joined=1 WHERE id=:m", n=now.replace(microsecond=0), m=mid)
            _event(_meeting(mid), "call", "Call started", u["id"])
        else:
            x("UPDATE meetings SET had_joined=1 WHERE id=:m", m=mid)
    x("DELETE FROM meeting_presence WHERE meeting_id=:m AND user_id=:u", m=mid, u=u["id"])
    LOST.pop((mid, u["id"]), None)
    insert(db.meeting_presence, meeting_id=mid, user_id=u["id"], sid=sid, joined_at=now, last_seen=now)
    if q1("SELECT id FROM meeting_attendees WHERE meeting_id=:m AND user_id=:u AND response='pending'", m=mid, u=u["id"]):
        x("UPDATE meeting_attendees SET response='accepted' WHERE meeting_id=:m AND user_id=:u", m=mid, u=u["id"])
    last = q1("SELECT COALESCE(MAX(id),0) AS n FROM meeting_signals WHERE meeting_id=:m", m=mid)["n"]
    msgs = q1("SELECT COALESCE(MAX(id),0) AS n FROM meeting_messages WHERE meeting_id=:m", m=mid)["n"]
    return {"sid": sid, "ice": _ice(), "meeting": _shape(mt, u, full=False), "signal_after": last, "msg_after": max(0, msgs - 50),
            "secure": True}


class InviteIn(BaseModel):
    user_ids: List[int]


@router.post("/api/meetings/{mid}/invite")
def invite(mid: int, b: InviteIn, u: dict = Depends(m.signed_in)):
    """Add people to a call in progress: they get the ring like a new call."""
    mt = _see(mid, u)
    if mt["cancelled"] or mt["ended_at"]:
        raise HTTPException(400, "This call has ended")
    if not q1("SELECT id FROM meeting_presence WHERE meeting_id=:m AND user_id=:u", m=mid, u=u["id"]):
        raise HTTPException(403, "Join the call first")
    ids = {int(i) for i in b.user_ids} - {u["id"]}
    if ids:
        ids &= {r["id"] for r in q("SELECT id FROM users WHERE is_active=1 AND id IN (" + ",".join(str(int(i)) for i in ids) + ")")}
    now = datetime.utcnow().replace(microsecond=0)
    added = []
    for i in ids:
        if q1("SELECT id FROM meeting_presence WHERE meeting_id=:m AND user_id=:u", m=mid, u=i):
            continue
        if q1("SELECT id FROM meeting_attendees WHERE meeting_id=:m AND user_id=:u", m=mid, u=i):
            x("UPDATE meeting_attendees SET response='pending', invited_at=:n WHERE meeting_id=:m AND user_id=:u", n=now, m=mid, u=i)
        else:
            insert(db.meeting_attendees, meeting_id=mid, user_id=i, response="pending", invited_at=now)
        if not mt["instant"]:
            _notify(i, mid, f"{u['name']} asked you to join {mt['title']}")
        added.append(i)
    try:
        import push
        au = _is_audio(mt)
        push.send([k for k in added if __import__('chat')._status_of(k) not in __import__('chat').QUIET], {"type": "call", "id": mid, "who": u["name"], "audio": au, "title": f'{u["name"]} is calling',
                  "body": "Added you to a call", "url": f"/meet/{mid}" + ("?audio=1" if au else ""), "tag": f"call-{mid}"}, ttl=45, urgent=True)
    except Exception:
        pass
    return {"ok": True, "added": len(added)}


@router.post("/api/meetings/{mid}/leave")
def leave(mid: int, u: dict = Depends(m.signed_in)):
    _see(mid, u)
    LOST.pop((mid, u["id"]), None)
    x("DELETE FROM meeting_presence WHERE meeting_id=:m AND user_id=:u", m=mid, u=u["id"])
    x("UPDATE meetings SET recording_by=NULL WHERE id=:m AND recording_by=:u", m=mid, u=u["id"])
    if not _live_count(mid):
        x("DELETE FROM meeting_signals WHERE meeting_id=:m", m=mid)
        _end_call(mid)
    return {"ok": True}


LOST, LOST_SECS = {}, 25          # (meeting, user) -> when they dropped off
STATE_RE = re.compile(r"^[a-z0-9:,]{1,40}$")


@router.get("/api/meetings/{mid}/poll")
def poll(mid: int, sig: int = 0, msg: int = 0, st: str = "", u: dict = Depends(m.signed_in)):
    mt = _see(mid, u)
    me = q1("SELECT * FROM meeting_presence WHERE meeting_id=:m AND user_id=:u", m=mid, u=u["id"])
    if not me:
        raise HTTPException(409, "Join the meeting first")
    now = datetime.utcnow()
    if st and st != me["state"] and STATE_RE.match(st):
        x("UPDATE meeting_presence SET last_seen=:t, state=:s WHERE id=:i", t=now, s=st, i=me["id"])
    else:
        x("UPDATE meeting_presence SET last_seen=:t WHERE id=:i", t=now, i=me["id"])
    for g in q("SELECT user_id FROM meeting_presence WHERE meeting_id=:m AND last_seen<:c", m=mid, c=_fresh_cut()):
        LOST[(mid, g["user_id"])] = now            # went silent without hanging up: give them a moment to come back
    for k in [k for k, t in list(LOST.items()) if (now - t).total_seconds() > LOST_SECS]:
        LOST.pop(k, None)
    x("DELETE FROM meeting_presence WHERE meeting_id=:m AND last_seen<:c", m=mid, c=_fresh_cut())
    x("DELETE FROM meeting_signals WHERE created_at<:c", c=now - timedelta(minutes=3))
    # signals first: then whoever sent one is always in the list below, and no offer is thrown away as a stranger's
    sigs = q("""SELECT id,from_user,sid,kind,payload FROM meeting_signals WHERE meeting_id=:m AND to_user=:u AND id>:a ORDER BY id LIMIT 200""",
             m=mid, u=u["id"], a=sig)
    parts = q("""SELECT p.user_id AS id, p.sid, p.joined_at, p.state, us.name, us.pastel_color, us.title FROM meeting_presence p
                 JOIN users us ON us.id=p.user_id WHERE p.meeting_id=:m ORDER BY p.joined_at, p.id""", m=mid)
    msgs = q("""SELECT g.id,g.body,g.created_at,g.user_id,us.name FROM meeting_messages g JOIN users us ON us.id=g.user_id
                WHERE g.meeting_id=:m AND g.id>:a ORDER BY g.id LIMIT 100""", m=mid, a=msg)
    rec = q1("SELECT recording_by FROM meetings WHERE id=:i", i=mid)["recording_by"]
    if rec and not any(p["id"] == rec for p in parts):
        x("UPDATE meetings SET recording_by=NULL WHERE id=:i", i=mid)
        rec = None
    rec_name = next((p["name"] for p in parts if p["id"] == rec), None)
    declined = [r["user_id"] for r in q("SELECT user_id FROM meeting_attendees WHERE meeting_id=:m AND response='declined'", m=mid)] if mt["instant"] else []
    return m.clean_deep({"sid": me["sid"], "declined": declined, "lines": _lines(mid) if mt["instant"] else {}, "participants": parts, "signals": sigs, "messages": msgs,
                         "recording_by": rec, "recording_name": rec_name, "lost": [k[1] for k in list(LOST) if k[0] == mid], "cancelled": bool(mt["cancelled"])})


class SigIn(BaseModel):
    to: int
    kind: str
    payload: str


@router.post("/api/meetings/{mid}/signal")
def signal(mid: int, b: SigIn, u: dict = Depends(m.signed_in)):
    _see(mid, u)
    me = _me_in(mid, u)
    if b.kind not in ("offer", "answer", "ice", "restart") or len(b.payload) > 60000:
        raise HTTPException(400, "Bad signal")
    if not q1("SELECT id FROM meeting_presence WHERE meeting_id=:m AND user_id=:t", m=mid, t=b.to):
        return {"ok": False}
    insert(db.meeting_signals, meeting_id=mid, from_user=u["id"], to_user=b.to, sid=me["sid"], kind=b.kind, payload=b.payload)
    return {"ok": True}


class ChatIn(BaseModel):
    body: str


@router.post("/api/meetings/{mid}/messages")
def meeting_say(mid: int, b: ChatIn, u: dict = Depends(m.signed_in)):
    _see(mid, u)
    _me_in(mid, u)
    body = b.body.strip()
    if not body or len(body) > 2000:
        raise HTTPException(400, "Message must be 1 to 2000 characters")
    insert(db.meeting_messages, meeting_id=mid, user_id=u["id"], body=body)
    return {"ok": True}


# ---------------------------------------------------------------- recording
class RecIn(BaseModel):
    on: bool


@router.post("/api/meetings/{mid}/recording")
def recording_flag(mid: int, b: RecIn, u: dict = Depends(m.signed_in)):
    mt = _see(mid, u)
    _me_in(mid, u)
    cur = mt["recording_by"]
    if b.on:
        if cur and cur != u["id"] and q1("SELECT id FROM meeting_presence WHERE meeting_id=:m AND user_id=:u AND last_seen>=:c",
                                         m=mid, u=cur, c=_fresh_cut()):
            who = q1("SELECT name FROM users WHERE id=:i", i=cur)["name"]
            raise HTTPException(409, f"{who} is already recording")
        x("UPDATE meetings SET recording_by=:u WHERE id=:m", u=u["id"], m=mid)
        db.audit(u["id"], "meeting_record_start", details=f"{mt['title']} ({mid})")
        _event(mt, "rec", f"{u['name']} started recording.", u["id"])
    elif cur == u["id"] or u["role"] == "superadmin" or mt["organizer_id"] == u["id"]:
        x("UPDATE meetings SET recording_by=NULL WHERE id=:m", m=mid)
        _event(mt, "rec", "Recording stopped.", u["id"])
    return {"ok": True}


@router.post("/api/meetings/{mid}/recordings")
async def upload_recording(mid: int, file: UploadFile = File(...), seconds: int = Form(0), u: dict = Depends(m.signed_in)):
    _see(mid, u)
    RECS.mkdir(parents=True, exist_ok=True)
    key, size = secrets.token_hex(16), 0
    path = RECS / key
    too_big = False
    with open(path, "wb") as out:
        while chunk := await file.read(1024 * 1024):
            size += len(chunk)
            if size > MAX_REC:
                too_big = True
                break
            out.write(chunk)
    if too_big or size == 0:
        path.unlink(missing_ok=True)
        raise HTTPException(413 if too_big else 400, "Recording is too large for the server" if too_big else "Recording is empty")
    ctype = "video/mp4" if (file.content_type or "").startswith("video/mp4") else "video/webm"
    rid = insert(db.recordings, meeting_id=mid, user_id=u["id"], file_key=key, file_type=ctype, size=size, seconds=max(0, seconds))
    db.audit(u["id"], "meeting_record_save", details=f"meeting {mid}, {size // 1024} KB")
    _event(_meeting(mid), "rec_saved", f"Recording has been saved ({_dur(seconds)})", u["id"])
    return {"id": rid}


def _user_from_query(t: Optional[str] = Query(None), cred=Depends(m.bearer)) -> dict:
    """A <video> tag cannot send a header, so the file URL may carry the token instead."""
    return m.user_of(cred.credentials if cred else t)


@router.get("/api/recordings/{rid}/file")
def recording_file(rid: int, dl: int = 0, u: dict = Depends(_user_from_query)):
    r = q1("SELECT * FROM recordings WHERE id=:i", i=rid)
    if not r:
        raise HTTPException(404, "Recording not found")
    mt = _see(r["meeting_id"], u)
    path = RECS / r["file_key"]
    if not path.is_file():
        raise HTTPException(404, "The recording file is no longer on the server")
    ext = "mp4" if r["file_type"] == "video/mp4" else "webm"
    name = re.sub(r"[^A-Za-z0-9 ._-]", "", mt["title"])[:60].strip() or "meeting"
    return FileResponse(path, media_type=r["file_type"] or "video/webm", filename=f"{name}.{ext}",
                        content_disposition_type="attachment" if dl else "inline")


@router.delete("/api/recordings/{rid}")
def recording_delete(rid: int, u: dict = Depends(m.signed_in)):
    r = q1("SELECT * FROM recordings WHERE id=:i", i=rid)
    if not r:
        raise HTTPException(404, "Recording not found")
    mt = _see(r["meeting_id"], u)
    if u["role"] != "superadmin" and u["id"] not in (r["user_id"], mt["organizer_id"]):
        raise HTTPException(403, "Only the person who recorded it, the organiser or the Super Admin can delete a recording")
    (RECS / r["file_key"]).unlink(missing_ok=True)
    x("DELETE FROM recordings WHERE id=:i", i=rid)
    db.audit(u["id"], "meeting_record_delete", details=f"meeting {r['meeting_id']}")
    return {"ok": True}


# ---------------------------------------------------------------- reminders (10 minutes before)
def _remind_once():
    now = datetime.utcnow()
    for r in q("SELECT id FROM meetings WHERE cancelled=0 AND COALESCE(instant,0)=0"):
        mt = _meeting(r["id"])
        nxt = next((s for s, e in _occurrences(mt, now, now + timedelta(minutes=10)) if s > now), None)
        if not nxt:
            continue
        key = int(nxt.timestamp() // 60) if False else int((nxt - datetime(1970, 1, 1)).total_seconds() // 60)
        if mt["reminded"] == key:
            continue
        x("UPDATE meetings SET reminded=:k WHERE id=:i", k=key, i=mt["id"])
        ids = {mt["organizer_id"]} | {a["user_id"] for a in q("SELECT user_id FROM meeting_attendees WHERE meeting_id=:m AND response<>'declined'", m=mt["id"])}
        for i in ids:
            _notify(i, mt["id"], f"{mt['title']} starts at {_label(nxt)}")


def _sweep_calls():
    """Close calls whose last person vanished (closed the tab) or that nobody ever answered."""
    cut = datetime.utcnow() - timedelta(seconds=90)
    for r in q("SELECT id,call_started_at,had_joined FROM meetings WHERE call_started_at IS NOT NULL AND ended_at IS NULL"):
        if _live_count(r["id"]):
            continue
        if r["had_joined"] or _d(r["call_started_at"]) < cut:
            _end_call(r["id"])


def _remind_loop():
    while True:
        try:
            _remind_once()
            _sweep_calls()
        except Exception as e:                      # a bad row must never stop the reminders
            print("reminder failed:", e)
        time.sleep(30)


@m.app.on_event("startup")
def _start_reminders():
    threading.Thread(target=_remind_loop, daemon=True).start()
