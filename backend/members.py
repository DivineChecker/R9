import hmac
import os

import requests
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError
from starlette.concurrency import run_in_threadpool

from clerk_auth import require_user
from core import db, now, settings

ROLES = ["admin", "member"]
DEFAULT_ROLE = "member"
ENV = "live" if os.environ.get("CLERK_PUBLISHABLE_KEY", "").startswith("pk_live_") else "preview"
IN_ENV = {"env": {"$in": [ENV, None]}}
router = APIRouter(prefix="/api")


def _clerk_profile(user_id: str) -> dict:
    r = requests.get(f"https://api.clerk.com/v1/users/{user_id}", timeout=10,
                     headers={"Authorization": f"Bearer {os.environ['CLERK_SECRET_KEY']}", "User-Agent": "rev9-studio"})
    r.raise_for_status()
    data = r.json()
    verified = [e for e in data["email_addresses"] if (e.get("verification") or {}).get("status") == "verified"]
    main = next((e for e in verified if e["id"] == data.get("primary_email_address_id")), verified[0] if verified else None)
    return {"email": main["email_address"].lower() if main else "",
            "name": " ".join(filter(None, [data.get("first_name"), data.get("last_name")]))}


def _admin_emails() -> set:
    raw = os.environ.get("ADMIN_EMAIL", "") + "," + os.environ.get("OWNER_EMAIL", "")
    return {e.strip().lower() for e in raw.split(",") if e.strip()}


async def current_member(user: dict = Depends(require_user)) -> dict:
    uid = user["user_id"]
    member = await db.users.find_one({"user_id": uid}, {"_id": 0})
    if member is None:
        profile = await run_in_threadpool(_clerk_profile, uid)
        role = "admin" if profile["email"] in _admin_emails() else DEFAULT_ROLE
        doc = {"user_id": uid, **profile, "role": role, "status": "active" if role == "admin" else "waiting", "env": ENV,
               "memory": {"enabled": True, "items": []}, "limits": {}, "created_at": now()}
        try:
            member = await db.users.find_one_and_update({"user_id": uid}, {"$setOnInsert": doc}, upsert=True,
                                                        projection={"_id": 0}, return_document=ReturnDocument.AFTER)
        except DuplicateKeyError:
            member = await db.users.find_one({"user_id": uid}, {"_id": 0})
    if member["status"] == "waiting":
        invited = member["email"] and await db.invites.find_one({"email": member["email"]})
        if invited or (await settings())["signup_mode"] == "open":
            await db.users.update_one({"user_id": uid, "status": "waiting"}, {"$set": {"status": "active"}})
            member["status"] = "active"
    member["role"] = member["role"] if member["role"] in ROLES else DEFAULT_ROLE
    return member


async def active_member(member: dict = Depends(current_member)) -> dict:
    if member["status"] != "active":
        raise HTTPException(403, "This account is suspended." if member["status"] == "suspended" else "This account is waiting for an invitation.")
    return member


async def admin_member(member: dict = Depends(active_member)) -> dict:
    if member["role"] != "admin":
        raise HTTPException(403, "Not allowed")
    return member


class Claim(BaseModel):
    code: str


@router.post("/claim-owner")
async def claim_owner(body: Claim, member: dict = Depends(current_member)):
    expected = os.environ.get("OWNER_SETUP_CODE", "")
    if await db.users.count_documents({"role": "admin", **IN_ENV}):
        raise HTTPException(409, "This service already has an owner.")
    if not expected or not hmac.compare_digest(body.code.strip().encode(), expected.encode()):
        raise HTTPException(403, "That setup code is not correct.")
    await db.users.update_one({"user_id": member["user_id"]}, {"$set": {"role": "admin", "status": "active"}})
    return {"ok": True}


async def has_owner() -> bool:
    return await db.users.count_documents({"role": "admin", **IN_ENV}) > 0
