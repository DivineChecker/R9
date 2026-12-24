import logging
import time

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

import publishing
from agent import interrupt
from core import ACTIVE, DEFAULTS, USER_LIMITS, db, limits_for, month, new_id, now, seal, service_cost, settings
from members import IN_ENV, ROLES, active_member, admin_member, current_member, has_owner
from providers import BUILTIN_MODEL, PROVIDERS, SESSION_KEYS, ModelError, builtin_available, list_models
from sandbox import SandboxError, cloud_ready, local_ready
from web import WebError, search_source, tavily

router = APIRouter(prefix="/api")
log = logging.getLogger("rev9.account")


@router.get("/me")
async def me(member: dict = Depends(current_member)):
    out = {k: member.get(k) for k in ("user_id", "email", "name", "role", "status", "memory")}
    out["needs_owner"] = not await has_owner()
    if member["status"] == "active":
        limits = await limits_for(member)
        used = await db.usage.find_one({"user_id": member["user_id"], "month": month()}) or {}
        out["limits"] = {k: limits[k] for k in USER_LIMITS}
        out["usage"] = {"minutes": round(used.get("seconds", 0) / 60, 1), "tokens": used.get("tokens", 0)}
        out["connections"] = await db.connections.count_documents({"user_id": member["user_id"]})
        out["search"] = await search_source(member["user_id"], member.get("search_key_enc"))
        out["computers"] = {"cloud": cloud_ready(), "server": member["role"] == "admin" and local_ready()}
    return out


class Memory(BaseModel):
    enabled: bool
    items: list[str] = Field(max_length=50)


@router.put("/memory")
async def save_memory(body: Memory, member: dict = Depends(active_member)):
    items = [{"id": new_id(), "text": t.strip()[:300]} for t in body.items if t.strip()]
    await db.users.update_one({"user_id": member["user_id"]}, {"$set": {"memory": {"enabled": body.enabled, "items": items}}})
    return {"enabled": body.enabled, "items": items}


class Connection(BaseModel):
    provider: str
    key: str = Field("", max_length=4000)
    model: str = Field("", max_length=200)
    vision: bool = True
    storage: str = Field("server", pattern="^(server|tab)$")


def visible(conn: dict) -> dict:
    return {k: v for k, v in conn.items() if k not in ("key_enc", "user_id", "_id")}


@router.get("/connections")
async def connections(member: dict = Depends(active_member)):
    rows = await db.connections.find({"user_id": member["user_id"]}).sort("position", 1).to_list(20)
    names = [{"id": k, "name": v[0]} for k, v in PROVIDERS.items()]
    if member["role"] == "admin" and builtin_available():
        names.insert(0, {"id": "builtin", "name": "Built-in (Emergent credits)"})
    return {"connections": [visible(r) for r in rows], "providers": names}


@router.post("/connections")
async def add_connection(body: Connection, member: dict = Depends(active_member)):
    builtin = body.provider == "builtin"
    if body.provider not in PROVIDERS and not (builtin and member["role"] == "admin" and builtin_available()):
        raise HTTPException(400, "Unknown provider.")
    if not builtin and len(body.key.strip()) < 8:
        raise HTTPException(400, "Enter the provider's API key.")
    count = await db.connections.count_documents({"user_id": member["user_id"]})
    if count >= 10:
        raise HTTPException(409, "You can keep up to 10 connections.")
    conn = {"id": new_id(), "user_id": member["user_id"], "provider": body.provider, "name": "Built-in" if builtin else PROVIDERS[body.provider][0],
            "model": body.model or (BUILTIN_MODEL if builtin else ""), "vision": body.vision, "storage": "server" if builtin else body.storage, "position": count, "models": [], "created_at": now()}
    key = body.key.strip()
    if not builtin:
        try:
            conn["models"] = await list_models(conn, key)
        except ModelError as error:
            raise HTTPException(400, str(error))
        if body.storage == "server":
            conn["key_enc"] = seal(key)
        else:
            SESSION_KEYS[(member["user_id"], conn["id"])] = (key, time.time() + 90)
        conn["model"] = conn["model"] or next((m for want in ("claude-sonnet", "gpt-5", "gemini-3", "gemini-2.5-pro") for m in conn["models"] if want in m), conn["models"][0] if conn["models"] else "")
    await db.connections.insert_one(conn.copy())
    return visible(conn)


class ConnectionChange(BaseModel):
    model: str | None = Field(None, min_length=1, max_length=200)
    vision: bool | None = None
    first: bool = False


@router.patch("/connections/{conn_id}")
async def change_connection(conn_id: str, body: ConnectionChange, member: dict = Depends(active_member)):
    scope = {"id": conn_id, "user_id": member["user_id"]}
    fields = body.model_dump(exclude_none=True, exclude={"first"})
    if body.first:
        lowest = await db.connections.find_one({"user_id": member["user_id"]}, sort=[("position", 1)])
        fields["position"] = (lowest["position"] if lowest else 0) - 1
    if not fields or not (await db.connections.update_one(scope, {"$set": fields})).matched_count:
        raise HTTPException(404, "Connection not found")
    return visible(await db.connections.find_one(scope))


@router.delete("/connections/{conn_id}")
async def delete_connection(conn_id: str, member: dict = Depends(active_member)):
    SESSION_KEYS.pop((member["user_id"], conn_id), None)
    if not (await db.connections.delete_one({"id": conn_id, "user_id": member["user_id"]})).deleted_count:
        raise HTTPException(404, "Connection not found")
    return {"ok": True}


class TabKey(BaseModel):
    key: str = Field(min_length=8, max_length=4000)


@router.post("/connections/{conn_id}/tab-key")
async def tab_key(conn_id: str, body: TabKey, member: dict = Depends(active_member)):
    if not await db.connections.find_one({"id": conn_id, "user_id": member["user_id"], "storage": "tab"}):
        raise HTTPException(404, "Connection not found")
    SESSION_KEYS[(member["user_id"], conn_id)] = (body.key, time.time() + 90)
    return {"ok": True}


class SearchKey(BaseModel):
    key: str = Field(min_length=8, max_length=300)


@router.put("/search-key")
async def save_search_key(body: SearchKey, member: dict = Depends(active_member)):
    try:
        await tavily("Rev9 Studio connection check", body.key.strip())
    except WebError as error:
        raise HTTPException(400, str(error).replace(" Check it in AI connections.", ""))
    await db.users.update_one({"user_id": member["user_id"]}, {"$set": {"search_key_enc": seal(body.key.strip())}})
    return {"ok": True}


@router.delete("/search-key")
async def remove_search_key(member: dict = Depends(active_member)):
    await db.users.update_one({"user_id": member["user_id"]}, {"$unset": {"search_key_enc": ""}})
    return {"ok": True}


# Owner controls

@router.get("/users")
async def users(member: dict = Depends(admin_member)):
    rows = await db.users.find(IN_ENV, {"_id": 0, "memory": 0, "search_key_enc": 0}).sort("created_at", -1).to_list(1000)
    used = {u["user_id"]: u async for u in db.usage.find({"month": month()}, {"_id": 0})}
    rate = (await settings())["vm_hour_usd"]
    counts = {r["_id"]: r["n"] for r in await db.projects.aggregate([{"$match": {"deleted_at": None}}, {"$group": {"_id": "$user_id", "n": {"$sum": 1}}}]).to_list(5000)}
    for r in rows:
        u = used.get(r["user_id"], {})
        r["usage"] = {"minutes": round(u.get("seconds", 0) / 60, 1), "tokens": u.get("tokens", 0), "cost_usd": round(u.get("cloud_seconds", 0) / 3600 * rate, 2)}
        r["projects"] = counts.get(r["user_id"], 0)
    return {"users": rows, "roles": ROLES}


async def target_user(user_id: str) -> dict:
    target = await db.users.find_one({"user_id": user_id, **IN_ENV}, {"_id": 0})
    if not target:
        raise HTTPException(404, "User not found")
    return target


async def keep_an_admin(target: dict):
    if target["role"] == "admin" and await db.users.count_documents({"role": "admin", "status": "active", **IN_ENV}) <= 1:
        raise HTTPException(409, "The service needs at least one owner.")


class Role(BaseModel):
    role: str


@router.patch("/users/{user_id}/role")
async def set_role(user_id: str, body: Role, member: dict = Depends(admin_member)):
    if body.role not in ROLES:
        raise HTTPException(400, "Unknown role.")
    target = await target_user(user_id)
    if body.role != "admin":
        await keep_an_admin(target)
    await db.users.update_one({"user_id": user_id}, {"$set": {"role": body.role}})
    return {"ok": True}


class UserChange(BaseModel):
    status: str | None = Field(None, pattern="^(active|suspended)$")
    limits: dict[str, int | None] | None = None


@router.patch("/users/{user_id}")
async def change_user(user_id: str, body: UserChange, member: dict = Depends(admin_member)):
    target = await target_user(user_id)
    warnings = []
    if body.limits is not None:
        if any(k not in USER_LIMITS or (v is not None and v < 0) for k, v in body.limits.items()):
            raise HTTPException(400, "Unknown limit.")
        await db.users.update_one({"user_id": user_id}, {"$set": {"limits": body.limits}})
    if body.status:
        if body.status == "suspended":
            await keep_an_admin(target)
        await db.users.update_one({"user_id": user_id}, {"$set": {"status": body.status}})
    if body.status == "suspended":
        for run in await db.runs.find({"user_id": user_id, "status": {"$in": ACTIVE}}).to_list(20):
            await interrupt(run, "stopped", "This account was suspended.")
        for pub in await db.publications.find({"user_id": user_id, "status": {"$in": ["live", "deploying"]}}).to_list(100):
            warnings += await remove_app(pub, "offline")
    return {"ok": True, "warnings": warnings}


async def remove_app(pub: dict, status: str) -> list[str]:
    project = await db.projects.find_one({"id": pub["project_id"]}, {"_id": 0})
    task = publishing.TASKS.get(pub["project_id"])
    if task:
        task.cancel()
    try:
        await publishing.take_offline(project, status)
        return []
    except SandboxError as error:
        log.error("App %s may still be online: %s", pub["slug"], error)
        return [f"{pub['slug']} may still be online: {error}"]


@router.get("/admin/overview")
async def overview(member: dict = Depends(admin_member)):
    apps = await db.publications.find({"status": {"$ne": "deleted"}}, {"_id": 0, "log": 0, "releases": 0}).sort("updated_at", -1).to_list(500)
    people = {u["user_id"]: u["email"] async for u in db.users.find({}, {"user_id": 1, "email": 1})}
    return {"settings": await settings(), "invites": [i["email"] async for i in db.invites.find().sort("created_at", -1)], "cost_usd": round(await service_cost(), 2),
            "active_runs": await db.runs.count_documents({"status": {"$in": ACTIVE}}), "computers": {"cloud": cloud_ready(), "server": local_ready()},
            "apps": [{**a, "owner": people.get(a["user_id"], "")} for a in apps]}


class Settings(BaseModel):
    signup_mode: str = Field(pattern="^(invite|open|closed)$")
    max_projects: int = Field(ge=0, le=1000)
    max_active_runs: int = Field(ge=0, le=50)
    max_published: int = Field(ge=0, le=1000)
    monthly_minutes: int = Field(ge=0)
    service_ceiling_usd: float = Field(ge=0)
    vm_hour_usd: float = Field(ge=0, le=100)
    run_token_limit: int = Field(ge=50_000)
    run_hours: float = Field(gt=0, le=72)


@router.put("/admin/settings")
async def save_settings(body: Settings, member: dict = Depends(admin_member)):
    await db.settings.update_one({"id": "service"}, {"$set": {k: v for k, v in body.model_dump().items() if k in DEFAULTS}}, upsert=True)
    return await settings()


class Invite(BaseModel):
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$", max_length=200)


@router.post("/admin/invites")
async def invite(body: Invite, member: dict = Depends(admin_member)):
    await db.invites.update_one({"email": body.email.lower()}, {"$setOnInsert": {"email": body.email.lower(), "created_at": now()}}, upsert=True)
    return {"ok": True}


@router.delete("/admin/invites/{email}")
async def uninvite(email: str, member: dict = Depends(admin_member)):
    await db.invites.delete_one({"email": email.lower()})
    return {"ok": True}


@router.post("/admin/apps/{project_id}/{action}")
async def moderate(project_id: str, action: str, member: dict = Depends(admin_member)):
    pub = await db.publications.find_one({"project_id": project_id})
    if not pub or action not in ("take-down", "allow"):
        raise HTTPException(404, "App not found")
    if action == "allow":
        await publishing.mark(project_id, status="offline")
        return {"ok": True, "warnings": []}
    return {"ok": True, "warnings": await remove_app(pub, "taken_down")}
