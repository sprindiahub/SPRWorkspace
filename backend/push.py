"""SPR Workspace - Web Push (phones, browsers and the installed PWA): rings and message alerts even when the app is closed.

VAPID keys are generated once and kept in data/ (never in git). Sending runs on a thread so a slow push service
can never slow down a chat message or a call.
"""
import base64
import hashlib
import json
import threading
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

import db
import main as m
from db import insert, q, q1, x

router = APIRouter()
KEYDIR = db.BASE / "data"
_keys: dict = {}


def _vapid() -> dict:
    if _keys:
        return _keys
    from cryptography.hazmat.primitives import serialization
    from py_vapid import Vapid01
    pem = KEYDIR / "vapid_private.pem"
    KEYDIR.mkdir(parents=True, exist_ok=True)
    v = Vapid01()
    if pem.exists():
        v = Vapid01.from_file(str(pem))
    else:
        v.generate_keys()
        v.save_key(str(pem))
    pub = v.public_key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    _keys.update(pem=str(pem), pub=base64.urlsafe_b64encode(pub).decode().rstrip("="))
    return _keys


class SubIn(BaseModel):
    endpoint: str
    p256dh: str
    auth: str


@router.get("/api/push/key")
def push_key(u: dict = Depends(m.signed_in)):
    try:
        return {"key": _vapid()["pub"]}
    except Exception as e:      # library missing: the app still works, just without background alerts
        raise HTTPException(503, f"Push is not available: {e}")


@router.post("/api/push/subscribe")
def subscribe(b: SubIn, u: dict = Depends(m.signed_in)):
    h = hashlib.sha256(b.endpoint.encode()).hexdigest()
    x("DELETE FROM push_subs WHERE endpoint_hash=:h", h=h)
    insert(db.push_subs, user_id=u["id"], endpoint=b.endpoint, endpoint_hash=h, p256dh=b.p256dh, auth=b.auth, created_at=datetime.utcnow())
    return {"ok": True}


@router.post("/api/push/unsubscribe")
def unsubscribe(b: SubIn, u: dict = Depends(m.signed_in)):
    x("DELETE FROM push_subs WHERE endpoint_hash=:h", h=hashlib.sha256(b.endpoint.encode()).hexdigest())
    return {"ok": True}


def _send_all(user_ids: list, payload: dict, ttl: int, urgent: bool):
    try:
        from pywebpush import WebPushException, webpush
        k = _vapid()
    except Exception:
        return
    ids = ",".join(str(int(i)) for i in user_ids)
    for s in q(f"SELECT id,endpoint,p256dh,auth FROM push_subs WHERE user_id IN ({ids})"):
        try:
            webpush(subscription_info={"endpoint": s["endpoint"], "keys": {"p256dh": s["p256dh"], "auth": s["auth"]}},
                    data=json.dumps(payload), vapid_private_key=k["pem"], vapid_claims={"sub": "mailto:workspace@sprindia.com"},
                    ttl=ttl, headers={"Urgency": "high" if urgent else "normal"})
        except WebPushException as e:
            if getattr(e.response, "status_code", 0) in (404, 410):      # the device unsubscribed
                x("DELETE FROM push_subs WHERE id=:i", i=s["id"])
        except Exception:
            pass


def send(user_ids, payload: dict, ttl: int = 3600, urgent: bool = False):
    """Fire and forget: never raises, never blocks the request."""
    ids = [int(i) for i in user_ids if i]
    if ids:
        threading.Thread(target=_send_all, args=(ids, payload, ttl, urgent), daemon=True).start()
