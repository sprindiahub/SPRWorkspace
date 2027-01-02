"""SPR Workspace - the extra chat features: pinned chats and messages, saved messages, forwarding, polls,
"is typing", seen receipts, messages sent later, and the personal status message.

Every rule that protects a chat still goes through chat._access / chat._writable_message.
"""
import json
import secrets
import shutil
import threading
import time
from datetime import datetime, timedelta
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

import chat as ch
import db
import main as m
from db import insert, q, q1, x
from meetings import _parse

router = APIRouter()
MAX_PINNED_CHATS, MAX_LATER, MAX_FORWARD = 15, 50, 10
_typing: dict = {}          # chat id -> {user id: (name, when)}; short-lived, so memory is the right place for it


def _post_rights(cid: int, u: dict):
    c, mem, cut, can_post = ch._access(cid, u)
    if not can_post:
        raise HTTPException(403, "You were removed from this chat and can no longer post")
    return c


def _readable(mid: int, u: dict) -> dict:
    g = q1("SELECT * FROM messages WHERE id=:i", i=mid)
    if not g:
        raise HTTPException(404, "Message not found")
    c, mem, cut, can_post = ch._access(g["chat_id"], u)
    if (cut is not None and g["id"] > cut) or g["deleted"] or g["kind"]:
        raise HTTPException(404, "Message not found")
    return g


# ---------------------------------------------------------------- typing and seen
def typing_in(cid: int, uid: int) -> List[str]:
    now = time.time()
    return [n for k, (n, at) in list(_typing.get(cid, {}).items()) if k != uid and now - at < 6]


def stop_typing(cid: int, uid: int):
    _typing.get(cid, {}).pop(uid, None)


@router.post("/api/chats/{cid}/typing")
def typing(cid: int, u: dict = Depends(m.signed_in)):
    _post_rights(cid, u)
    _typing.setdefault(cid, {})[u["id"]] = (u["name"], time.time())
    return {"ok": True}


# ---------------------------------------------------------------- pinned chats
class PinIn(BaseModel):
    on: bool


@router.put("/api/chats/{cid}/pin")
def pin_chat(cid: int, b: PinIn, u: dict = Depends(m.signed_in)):
    ch._access(cid, u)
    if b.on and q1("SELECT COUNT(*) AS n FROM chat_members WHERE user_id=:u AND pinned=1 AND chat_id<>:c", u=u["id"], c=cid)["n"] >= MAX_PINNED_CHATS:
        raise HTTPException(400, f"You can pin up to {MAX_PINNED_CHATS} chats")
    x("UPDATE chat_members SET pinned=:p WHERE chat_id=:c AND user_id=:u", p=int(b.on), c=cid, u=u["id"])
    return {"pinned": b.on}


# ---------------------------------------------------------------- pinned messages
@router.put("/api/messages/{mid}/pin")
def pin_message(mid: int, b: PinIn, u: dict = Depends(m.signed_in)):
    g = ch._writable_message(mid, u)
    if g["deleted"]:
        raise HTTPException(400, "A deleted message cannot be pinned")
    x("UPDATE messages SET pinned_by=:p WHERE id=:i", p=u["id"] if b.on else None, i=mid)
    return {"pinned": b.on}


@router.get("/api/chats/{cid}/pins")
def pins(cid: int, u: dict = Depends(m.signed_in)):
    c, mem, cut, can_post = ch._access(cid, u)
    return {"messages": ch._shape(q(ch.MSG_SQL + " WHERE g.chat_id=:c AND g.pinned_by IS NOT NULL AND g.deleted=0 AND g.id<=:k ORDER BY g.id DESC LIMIT 50",
                                    c=cid, k=cut if cut is not None else 10 ** 12))}


# ---------------------------------------------------------------- saved messages (private to each person)
@router.put("/api/messages/{mid}/save")
def save_message(mid: int, b: PinIn, u: dict = Depends(m.signed_in)):
    _readable(mid, u)
    have = q1("SELECT id FROM saved_messages WHERE user_id=:u AND message_id=:m", u=u["id"], m=mid)
    if b.on and not have:
        insert(db.saved_messages, user_id=u["id"], message_id=mid)
    elif not b.on and have:
        x("DELETE FROM saved_messages WHERE id=:i", i=have["id"])
    return {"saved": b.on}


@router.get("/api/saved")
def saved(u: dict = Depends(m.signed_in)):
    rows = q(ch.MSG_SQL + """ JOIN saved_messages s ON s.message_id=g.id AND s.user_id=:u
                JOIN chat_members cm ON cm.chat_id=g.chat_id AND cm.user_id=:u
                WHERE g.deleted=0 AND (cm.removed=0 OR g.id<=COALESCE(cm.read_upto,0)) ORDER BY s.id DESC LIMIT 200""", u=u["id"])
    return {"messages": ch.name_chats(ch._shape(rows), u)}


# ---------------------------------------------------------------- forward
class ForwardIn(BaseModel):
    chat_ids: List[int] = []
    user_ids: List[int] = []
    note: Optional[str] = None


@router.post("/api/messages/{mid}/forward")
def forward(mid: int, b: ForwardIn, u: dict = Depends(m.signed_in)):
    g = _readable(mid, u)
    if g["poll"]:
        raise HTTPException(400, "A poll cannot be forwarded")
    note = (b.note or "").strip()
    if len(note) > 2000:
        raise HTTPException(400, "Note is too long")
    targets = set(b.chat_ids)
    if not targets and not b.user_ids:
        raise HTTPException(400, "Choose who to forward this to")
    if len(targets) + len(set(b.user_ids)) > MAX_FORWARD:
        raise HTTPException(400, f"Forward to at most {MAX_FORWARD} chats at a time")
    chats = [_post_rights(c, u) for c in targets]                  # check every target before sending to any
    for uid in set(b.user_ids):
        cid = ch.direct(ch.DirectIn(user_id=uid), u)["id"]
        if cid not in targets:
            targets.add(cid)
            chats.append(_post_rights(cid, u))
    author = q1("SELECT name FROM users WHERE id=:i", i=g["user_id"])
    for c in chats:
        f = None
        if g["file_key"]:
            src = ch.FILES / g["file_key"]
            if not src.is_file():
                raise HTTPException(404, "The attached file is no longer available")
            key = secrets.token_hex(16)                             # its own copy, so deleting one message keeps the other
            shutil.copyfile(src, ch.FILES / key)
            f = {"name": g["file_name"], "key": key, "size": g["file_size"], "type": g["file_type"]}
        ch._post(c, u, g["body"], file=f, forwarded=g["forwarded"] or (author or {}).get("name") or "someone")
        if note:
            ch._post(c, u, note)
    return {"sent": len(chats)}


# ---------------------------------------------------------------- polls
class PollIn(BaseModel):
    question: str
    options: List[str]
    multi: bool = False


@router.post("/api/chats/{cid}/polls")
def create_poll(cid: int, b: PollIn, u: dict = Depends(m.signed_in)):
    c = _post_rights(cid, u)
    question, opts = b.question.strip(), [o.strip() for o in b.options if o.strip()]
    if not question or len(question) > 300:
        raise HTTPException(400, "Write a question of up to 300 characters")
    if not 2 <= len(opts) <= 10:
        raise HTTPException(400, "A poll needs between 2 and 10 options")
    if len({o.lower() for o in opts}) != len(opts):
        raise HTTPException(400, "Two options are the same")
    if any(len(o) > 120 for o in opts):
        raise HTTPException(400, "An option can be up to 120 characters")
    return {"message": ch._post(c, u, question, poll=json.dumps({"options": opts, "multi": b.multi, "closed": False}))}


def _poll(mid: int, u: dict):
    g = ch._writable_message(mid, u)
    if not g["poll"] or g["deleted"]:
        raise HTTPException(404, "Poll not found")
    return g, json.loads(g["poll"])


class VoteIn(BaseModel):
    option: int


@router.post("/api/messages/{mid}/vote")
def vote(mid: int, b: VoteIn, u: dict = Depends(m.signed_in)):
    g, p = _poll(mid, u)
    if p["closed"]:
        raise HTTPException(400, "This poll is closed")
    if not 0 <= b.option < len(p["options"]):
        raise HTTPException(400, "Unknown option")
    mine = q1("SELECT id FROM poll_votes WHERE message_id=:m AND user_id=:u AND opt=:o", m=mid, u=u["id"], o=b.option)
    if mine:
        x("DELETE FROM poll_votes WHERE id=:i", i=mine["id"])
    else:
        if not p["multi"]:
            x("DELETE FROM poll_votes WHERE message_id=:m AND user_id=:u", m=mid, u=u["id"])
        insert(db.poll_votes, message_id=mid, user_id=u["id"], opt=b.option)
    return {"ok": True}


@router.post("/api/messages/{mid}/close-poll")
def close_poll(mid: int, u: dict = Depends(m.signed_in)):
    g, p = _poll(mid, u)
    if g["user_id"] != u["id"] and not ch._sa(u):
        raise HTTPException(403, "Only the person who started the poll can close it")
    p["closed"] = True
    x("UPDATE messages SET poll=:p WHERE id=:i", p=json.dumps(p), i=mid)
    return {"ok": True}


# ---------------------------------------------------------------- send later
class LaterIn(BaseModel):
    body: str
    send_at: str


@router.post("/api/chats/{cid}/later")
def send_later(cid: int, b: LaterIn, u: dict = Depends(m.signed_in)):
    _post_rights(cid, u)
    body, at, now = b.body.strip(), _parse(b.send_at, "Send time"), datetime.utcnow()
    if not body:
        raise HTTPException(400, "Message is empty")
    if len(body) > 8000:
        raise HTTPException(400, "Message is too long")
    if at < now - timedelta(seconds=30):
        raise HTTPException(400, "Choose a time in the future")
    if at > now + timedelta(days=365):
        raise HTTPException(400, "Choose a time within the next year")
    if q1("SELECT COUNT(*) AS n FROM later_messages WHERE user_id=:u", u=u["id"])["n"] >= MAX_LATER:
        raise HTTPException(400, f"You can have up to {MAX_LATER} messages waiting")
    return {"id": insert(db.later_messages, chat_id=cid, user_id=u["id"], body=body, send_at=at)}


@router.get("/api/chats/{cid}/later")
def later_list(cid: int, u: dict = Depends(m.signed_in)):
    ch._access(cid, u)
    return {"items": m.clean_deep(q("SELECT id,body,send_at FROM later_messages WHERE chat_id=:c AND user_id=:u ORDER BY send_at", c=cid, u=u["id"]))}


@router.delete("/api/later/{lid}")
def later_cancel(lid: int, u: dict = Depends(m.signed_in)):
    if not x("DELETE FROM later_messages WHERE id=:i AND user_id=:u", i=lid, u=u["id"]).rowcount:
        raise HTTPException(404, "That message was already sent or cancelled")
    return {"ok": True}


def send_due():
    for r in q("SELECT * FROM later_messages WHERE send_at<=:n ORDER BY send_at LIMIT 50", n=datetime.utcnow()):
        if not x("DELETE FROM later_messages WHERE id=:i", i=r["id"]).rowcount:
            continue                                                # cancelled, or taken by another worker
        u = q1("SELECT * FROM users WHERE id=:i AND is_active=1", i=r["user_id"])
        if not u:
            continue
        try:
            ch._post(_post_rights(r["chat_id"], u), u, r["body"])
        except HTTPException:                                       # removed from the chat since: tell the sender
            insert(db.notifications, user_id=u["id"], message="A scheduled message was not sent because you can no longer post in that chat", is_read=0)


def _later_loop():
    while True:
        try:
            send_due()
        except Exception as e:                                      # one bad row must never stop the rest
            print("scheduled message failed:", e)
        time.sleep(5)


@m.app.on_event("startup")
def _start_later():
    threading.Thread(target=_later_loop, daemon=True).start()


# ---------------------------------------------------------------- status message
class StatusMsgIn(BaseModel):
    text: str = ""


@router.put("/api/me/status-message")
def status_message(b: StatusMsgIn, u: dict = Depends(m.signed_in)):
    t = " ".join(b.text.split())
    if len(t) > 140:
        raise HTTPException(400, "A status message can be up to 140 characters")
    x("UPDATE users SET status_msg=:t WHERE id=:i", t=t or None, i=u["id"])
    return {"status_msg": t}
