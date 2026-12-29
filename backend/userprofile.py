"""SPR Workspace - own profile: photo and basic details. Photos are small JPEG/PNG/WebP files under data/photos."""
import secrets
from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel

import db
import main as m
from db import audit, q, q1, x

router = APIRouter()
PHOTOS = db.BASE / "data" / "photos"
EXT = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}


class ProfileIn(BaseModel):
    name: str
    title: Optional[str] = None
    phone: Optional[str] = None


def _me(uid: int) -> dict:
    return m.public_user(q1("SELECT * FROM users WHERE id=:i", i=uid))


@router.put("/api/auth/profile")
def save_profile(b: ProfileIn, u: dict = Depends(m.signed_in)):
    name = b.name.strip()
    if len(name) < 2:
        raise HTTPException(400, "Enter your name")
    x("UPDATE users SET name=:n, title=:t, phone=:p WHERE id=:i", n=name[:120],
      t=(b.title or "").strip()[:120] or None, p=(b.phone or "").strip()[:30] or None, i=u["id"])
    audit(u["id"], "profile_update")
    return {"user": _me(u["id"])}


@router.post("/api/auth/photo")
async def set_photo(file: UploadFile = File(...), u: dict = Depends(m.signed_in)):
    ext = EXT.get((file.content_type or "").lower())
    if not ext:
        raise HTTPException(400, "Choose a JPG, PNG or WebP picture")
    data = await file.read(2 * 1024 * 1024 + 1)
    if len(data) > 2 * 1024 * 1024:
        raise HTTPException(413, "Picture is larger than 2 MB")
    PHOTOS.mkdir(parents=True, exist_ok=True)
    _drop(u["id"])
    name = f"{u['id']}-{secrets.token_hex(6)}.{ext}"
    (PHOTOS / name).write_bytes(data)
    x("UPDATE users SET photo=:p WHERE id=:i", p=name, i=u["id"])
    return {"user": _me(u["id"])}


def _drop(uid: int):
    old = q1("SELECT photo FROM users WHERE id=:i", i=uid)
    if old and old["photo"]:
        (PHOTOS / old["photo"]).unlink(missing_ok=True)


@router.delete("/api/auth/photo")
def remove_photo(u: dict = Depends(m.signed_in)):
    _drop(u["id"])
    x("UPDATE users SET photo=NULL WHERE id=:i", i=u["id"])
    return {"user": _me(u["id"])}


@router.get("/api/people/photos")
def photos(u: dict = Depends(m.signed_in)):
    return {str(r["id"]): r["photo"] for r in q("SELECT id,photo FROM users WHERE photo IS NOT NULL")}


@router.get("/api/photo/{name}")
def get_photo(name: str):
    f = (PHOTOS / name).resolve()
    if PHOTOS.resolve() not in f.parents or not f.is_file():
        raise HTTPException(404, "Not found")
    return FileResponse(f, headers={"Cache-Control": "public, max-age=31536000, immutable"})
