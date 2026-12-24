import asyncio
import logging

from agent import app_env, launch_app, open_project
from core import db, new_id, now
from sandbox import SandboxError, q, sandbox_for

log = logging.getLogger("rev9.publish")
TASKS: dict[str, asyncio.Task] = {}
KEEP = 5


async def mark(project_id: str, **fields):
    await db.publications.update_one({"project_id": project_id}, {"$set": {**fields, "updated_at": now()}})


async def switch_to(project: dict, box, release: dict, build: bool):
    folder = "releases/" + release["sha"]
    out = await launch_app(box, "app", await box.port(), await app_env(project), folder, build)
    pub = await db.publications.find_one({"project_id": project["id"]})
    url = await box.expose(pub["slug"], await box.port(), "live")
    await mark(project["id"], status="live", url=url, current=release["sha"], log=out[-3000:], error="")


async def deploy(project: dict, version: dict):
    pid = project["id"]
    pub = await db.publications.find_one({"project_id": pid})
    previous = next((r for r in pub["releases"] if r["sha"] == pub.get("current")), None)
    release = {"id": new_id(), "sha": version["sha"], "number": version["number"], "label": version["label"], "at": now()}
    box = None
    try:
        source = await open_project(project)
        await source.sh(f"git archive --format=tar.gz -o ../.rev9/release.tgz {q(version['sha'])}")
        data = await source.read(".rev9/release.tgz")
        box = sandbox_for(project, published=True)
        await box.ensure()
        folder = "releases/" + version["sha"]
        await box.write(".rev9/release.tgz", data)
        await box.sh(f"rm -rf {folder} && mkdir -p {folder} && tar -xzf .rev9/release.tgz -C {folder}", cwd="")
        await switch_to(project, box, release, True)
        releases = [release, *[r for r in pub["releases"] if r["sha"] != version["sha"]]]
        for old in releases[KEEP:]:
            await box.sh(f"rm -rf releases/{q(old['sha'])}", cwd="")
        await mark(pid, releases=releases[:KEEP])
    except Exception as error:
        text = str(error)[-1500:] if isinstance(error, SandboxError) else "Publishing failed unexpectedly."
        if not isinstance(error, SandboxError):
            log.exception("Publish failed for %s", pid)
        if previous and box:
            try:
                await switch_to(project, box, previous, False)
                await mark(pid, error="The update failed, so the previous version is still online. " + text)
                return
            except Exception:
                log.exception("Previous release could not be restarted for %s", pid)
        await mark(pid, status="failed", error=text)


async def rollback(project: dict, release: dict):
    try:
        box = sandbox_for(project, published=True)
        await box.ensure()
        await switch_to(project, box, release, False)
    except Exception as error:
        log.exception("Rollback failed for %s", project["id"])
        await mark(project["id"], status="failed", error=str(error)[-1500:])


async def take_offline(project: dict, status: str = "offline"):
    await mark(project["id"], status=status)
    box = sandbox_for(project, published=True)
    await box.unexpose("live")
    if project["driver"] == "local" or project.get("pub_vm"):
        await box.ensure()
        await box.stop_service("app")


def start(project_id: str, work) -> None:
    task = asyncio.create_task(work)
    TASKS[project_id] = task
    task.add_done_callback(lambda _: TASKS.pop(project_id, None))


async def restore_local():
    """After a server restart, bring the owner's locally hosted apps back."""
    await db.publications.update_many({"status": "deploying"}, {"$set": {"status": "failed", "error": "Publishing was interrupted by a server restart. Try again."}})
    async for pub in db.publications.find({"status": "live"}):
        project = await db.projects.find_one({"id": pub["project_id"]}, {"_id": 0})
        if not project or project["driver"] != "local":
            continue
        try:
            box = sandbox_for(project, published=True)
            release = next(r for r in pub["releases"] if r["sha"] == pub["current"])
            await box.ensure()
            if (await box.exec(f"test -d releases/{q(release['sha'])}", 20, cwd=""))[0]:
                await deploy(project, {**release})
            elif not await box.alive("app", await box.port()):
                await switch_to(project, box, release, False)
        except Exception:
            log.exception("Published app %s did not restart", pub["slug"])
