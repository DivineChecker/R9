import os
import uuid
from datetime import datetime, timezone
from pathlib import Path

from cryptography.fernet import Fernet
from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import ASCENDING, DESCENDING, IndexModel
from starlette.concurrency import run_in_threadpool

from storage import APP_NAME, get_object, put_object

load_dotenv(Path(__file__).parent / ".env")
db = AsyncIOMotorClient(os.environ["MONGO_URL"])[os.environ["DB_NAME"]]
fernet = Fernet(os.environ["APP_ENCRYPTION_KEY"].encode())

INDEXES = {
    "users": [IndexModel([("user_id", ASCENDING)], unique=True)],
    "invites": [IndexModel([("email", ASCENDING)], unique=True)],
    "projects": [IndexModel([("id", ASCENDING)], unique=True), IndexModel([("user_id", ASCENDING), ("updated_at", DESCENDING)])],
    "runs": [IndexModel([("id", ASCENDING)], unique=True), IndexModel([("project_id", ASCENDING), ("created_at", DESCENDING)]),
             IndexModel([("user_id", ASCENDING), ("status", ASCENDING)])],
    "events": [IndexModel([("project_id", ASCENDING), ("seq", ASCENDING)], unique=True)],
    "histories": [IndexModel([("project_id", ASCENDING)], unique=True)],
    "versions": [IndexModel([("project_id", ASCENDING), ("number", DESCENDING)])],
    "connections": [IndexModel([("user_id", ASCENDING), ("position", ASCENDING)])],
    "files": [IndexModel([("id", ASCENDING)], unique=True), IndexModel([("project_id", ASCENDING)])],
    "publications": [IndexModel([("project_id", ASCENDING)], unique=True), IndexModel([("slug", ASCENDING)], unique=True)],
    "replays": [IndexModel([("slug", ASCENDING)], unique=True), IndexModel([("run_id", ASCENDING)], unique=True)],
    "usage": [IndexModel([("user_id", ASCENDING), ("month", ASCENDING)], unique=True)],
}

DEFAULTS = {
    "signup_mode": "invite", "max_projects": 3, "max_active_runs": 1, "max_published": 1,
    "monthly_minutes": 600, "service_ceiling_usd": 50.0, "vm_hour_usd": 0.1, "run_token_limit": 20_000_000, "run_hours": 4.0,
}
USER_LIMITS = ("max_projects", "max_active_runs", "max_published", "monthly_minutes")
ACTIVE = ["planning", "running"]


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def month() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m")


def new_id() -> str:
    return uuid.uuid4().hex


def seal(text: str) -> str:
    return fernet.encrypt(text.encode()).decode()


def unseal(text: str) -> str:
    return fernet.decrypt(text.encode()).decode()


async def settings() -> dict:
    saved = await db.settings.find_one({"id": "service"}, {"_id": 0, "id": 0}) or {}
    return {**DEFAULTS, **saved}


async def limits_for(member: dict) -> dict:
    base = await settings()
    if member["role"] == "admin":
        return {**base, "max_projects": 1000, "max_active_runs": 5, "max_published": 50, "monthly_minutes": 10 ** 7}
    own = {k: v for k, v in (member.get("limits") or {}).items() if k in USER_LIMITS and v is not None}
    return {**base, **own}


async def service_cost() -> float:
    rows = await db.usage.aggregate([{"$match": {"month": month()}}, {"$group": {"_id": None, "s": {"$sum": "$cloud_seconds"}}}]).to_list(1)
    return (rows[0]["s"] if rows else 0) / 3600 * (await settings())["vm_hour_usd"]


async def save_file(user_id: str, project_id: str, name: str, data: bytes, content_type: str, kind: str, **extra) -> dict:
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else "bin"
    ext = ext if ext.isalnum() and len(ext) < 6 else "bin"
    stored = await run_in_threadpool(put_object, f"{APP_NAME}/{kind}/{user_id}/{new_id()}.{ext}", data, content_type)
    record = {"id": new_id(), "user_id": user_id, "project_id": project_id, "path": stored["path"], "name": name,
              "content_type": content_type, "size": len(data), "kind": kind, "created_at": now(), **extra}
    await db.files.insert_one(record.copy())
    return record


async def load_file(record: dict) -> bytes:
    return (await run_in_threadpool(get_object, record["path"]))[0]
