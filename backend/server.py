import asyncio
import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI

import account
import agent
import members
import preview
import projects
import publishing
import relay
import replays
from clerk_auth import clerk_router
from core import INDEXES, db

logging.basicConfig(level=logging.INFO)
logging.getLogger("httpx").setLevel(logging.WARNING)


@asynccontextmanager
async def lifespan(app: FastAPI):
    for name, models in INDEXES.items():
        await db[name].create_indexes(models)
    await relay.start()
    await agent.resume_all()
    restoring = asyncio.create_task(publishing.restore_local())
    yield
    restoring.cancel()
    for task in list(agent.TASKS.values()):
        task.cancel()
    await relay.stop()


app = FastAPI(title="Rev9 Studio", lifespan=lifespan)


@app.get("/api/health")
async def health():
    return {"ok": True, "edition": "hosted", "release": os.environ.get("REV9_RELEASE", "unknown")}


app.include_router(clerk_router)
app.include_router(members.router)
app.include_router(preview.router)
app.include_router(account.router)
app.include_router(projects.router)
app.include_router(replays.router)
app.include_router(relay.router)
