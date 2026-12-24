import secrets

from fastapi import APIRouter, Depends, HTTPException, Response

from core import db, load_file, now
from projects import owned

router = APIRouter(prefix="/api")
MAX_SHOTS = 10
MAX_WORK = 8


def spread(items: list, limit: int) -> list:
    if len(items) <= limit:
        return items
    return [items[round(i * (len(items) - 1) / (limit - 1))] for i in range(limit)]


def pick_shots(checks: list[dict]) -> list[dict]:
    final = {(c["name"], c["viewport"]): c["shot_id"] for c in checks if c["ok"]}
    passed = [c["shot_id"] for c in checks if c["shot_id"] in final.values()][-(MAX_SHOTS - 3):]
    failed = [c["shot_id"] for c in checks if not c["ok"]][-(MAX_SHOTS - len(passed)):]
    keep = {*passed, *failed}
    return [{"id": c["shot_id"], "name": c["name"].replace("-", " ").replace("_", " "), "viewport": c["viewport"], "ok": c["ok"]} for c in checks if c["shot_id"] in keep]


async def compose(run: dict, project: dict) -> dict:
    events = await db.events.find({"project_id": project["id"], "run_id": run["id"], "type": "step"}, {"_id": 0, "text": 1}).sort("seq", 1).to_list(2000)
    work = list(dict.fromkeys(e["text"] for e in events if not e["text"].startswith(("Testing ", "Starting the app"))))
    checks = run.get("checks") or []
    pub = await db.publications.find_one({"project_id": project["id"], "status": "live"})
    plan = run.get("plan")
    return {"title": plan["title"] if plan else project["name"], "request": run["prompt"], "plan": plan, "work": spread(work, MAX_WORK), "work_total": len(work),
            "shots": pick_shots(checks), "tests": len({c["name"] for c in checks if c["ok"]}), "fixes": sum(not c["ok"] for c in checks),
            "summary": run["summary"], "seconds": run["seconds"], "finished_at": run["ended_at"], "app_url": pub["url"] if pub else None}


async def finished_run(run_id: str, project: dict = Depends(owned)) -> dict:
    run = await db.runs.find_one({"id": run_id, "project_id": project["id"], "kind": "build", "status": "done"}, {"_id": 0})
    if not run:
        raise HTTPException(404, "Only finished builds have a replay.")
    return run


@router.get("/projects/{project_id}/runs/{run_id}/replay")
async def private_replay(project: dict = Depends(owned), run: dict = Depends(finished_run)):
    shared = await db.replays.find_one({"run_id": run["id"], "active": True})
    return {"replay": await compose(run, project), "slug": shared["slug"] if shared else None}


@router.post("/projects/{project_id}/runs/{run_id}/replay")
async def share(project: dict = Depends(owned), run: dict = Depends(finished_run)):
    shared = await db.replays.find_one({"run_id": run["id"], "active": True})
    if shared:
        return {"slug": shared["slug"]}
    slug = secrets.token_urlsafe(12)
    await db.replays.update_one({"run_id": run["id"]}, {"$set": {"slug": slug, "active": True, "project_id": project["id"], "user_id": project["user_id"], "created_at": now()}}, upsert=True)
    return {"slug": slug}


@router.delete("/projects/{project_id}/runs/{run_id}/replay")
async def unshare(project: dict = Depends(owned), run: dict = Depends(finished_run)):
    await db.replays.update_one({"run_id": run["id"]}, {"$set": {"active": False}})
    return {"ok": True}


async def shared_run(slug: str) -> tuple[dict, dict]:
    missing = HTTPException(404, "This replay is not available.")
    shared = await db.replays.find_one({"slug": slug, "active": True})
    if not shared:
        raise missing
    project = await db.projects.find_one({"id": shared["project_id"], "deleted_at": None}, {"_id": 0})
    author = await db.users.find_one({"user_id": shared["user_id"], "status": "active"})
    blocked = await db.publications.find_one({"project_id": shared["project_id"], "status": "taken_down"})
    run = await db.runs.find_one({"id": shared["run_id"], "status": "done"}, {"_id": 0})
    if not project or not author or blocked or not run:
        raise missing
    return run, project


@router.get("/replays/{slug}")
async def public_replay(slug: str):
    return await compose(*await shared_run(slug))


@router.get("/replays/{slug}/shots/{shot_id}")
async def public_shot(slug: str, shot_id: str):
    run, project = await shared_run(slug)
    if shot_id not in {s["id"] for s in pick_shots(run.get("checks") or [])}:
        raise HTTPException(404, "Screenshot not found")
    record = await db.files.find_one({"id": shot_id, "project_id": project["id"], "kind": "shot"})
    if not record:
        raise HTTPException(404, "Screenshot not found")
    return Response(await load_file(record), media_type="image/jpeg", headers={"Cache-Control": "private, max-age=600", "X-Content-Type-Options": "nosniff"})
