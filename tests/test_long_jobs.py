"""Autopilot jobs: plan without approval, long commands, provider outages, condensed memory, a new approach before asking, time limit."""
import asyncio, sys
sys.path.insert(0, "/app/backend")
import agent
from core import db, new_id, now
from providers import ModelError


async def scenario():
    uid, pid = "test-" + new_id(), new_id()
    await db.users.insert_one({"user_id": uid, "role": "admin", "status": "active", "env": "test", "memory": {"enabled": True, "items": []}})
    await db.projects.insert_one({"id": pid, "user_id": uid, "name": "t", "driver": "local", "preview_slug": new_id(), "secrets": {}, "seq": 0, "updated_at": now()})

    async def play(script, status="running", **extra):
        rid = new_id()
        await db.histories.delete_many({"project_id": pid})
        await db.runs.insert_one({"id": rid, "project_id": pid, "user_id": uid, "kind": "build", "auto": True, "phase": "building", "status": status, "prompt": "x", "stage": "", "partial": "", "checks": [],
                                  "failures": {}, "inbox": ["go"], "seconds": 0.0, "tokens": 0, "steps": 0, "token_limit": 10 ** 9, "seconds_limit": 9999, "created_at": now(), **extra})
        turns = iter(script)

        async def fake(user_id, system, messages, tools, on_text):
            if not tools:
                return {"text": "HANDOVER", "tokens": 1, "calls": []}
            turn = next(turns)
            if isinstance(turn, Exception):
                raise turn
            return {"text": "", "tokens": 1, "calls": [{"id": new_id(), "name": n, "args": a, "bad": False} for n, a in turn]}
        agent.complete = fake
        await agent.execute(rid)
        return await db.runs.find_one({"id": rid}), (await db.histories.find_one({"project_id": pid}))["messages"]

    end = [("finish", {"summary": "s", "open_problems": ["p"]})]
    real = agent.complete
    try:
        plan = [("propose_plan", {"title": "T", "summary": "S", "steps": ["a"], "checks": ["b"]})]
        run, _ = await play([plan, end], "planning", phase="planning")
        assert run["status"] == "incomplete" and run["plan"]["title"] == "T", run["reason"]
        agent.OUTAGE_WAITS = (0.1, 0.1)
        run, _ = await play([ModelError("busy", True), ModelError("busy", True), end])
        assert run["status"] == "incomplete"
        long = lambda c: ("run_long_command", {"command": c, "purpose": "p", "minutes": 1})
        run, history = await play([[long("sleep 3; echo finished-long")], [long("echo bad; exit 7")], end])
        assert "finished-long" in str(history) and "Exit code 7" in str(history), history
        fail = [("run_command", {"command": "exit 3", "purpose": "p"})]
        run, history = await play([fail] * 12)
        assert run["status"] == "waiting_user" and run["steps"] == 8 and "different approach" in str(history)
        agent.HISTORY_LIMIT = 30000
        big = [("write_file", {"path": "a.txt", "content": "y" * 700}), ("run_command", {"command": "echo hi", "purpose": "p"})]
        run, history = await play([big] * 60 + [end])
        assert run["status"] == "incomplete" and "HANDOVER" in history[0]["content"] and len(str(history)) < 60000
        run, _ = await play([end], seconds_limit=0.0001, seconds=1.0)
        assert run["status"] == "paused" and "hours" in run["reason"]
    finally:
        agent.complete = real
        await agent.sandbox_for({"id": pid, "driver": "local"}).destroy()
        for name in ("runs", "events", "histories", "versions", "files", "projects", "users", "usage"):
            await db[name].delete_many({"$or": [{"project_id": pid}, {"user_id": uid}, {"id": pid}]})


def test_long_jobs():
    asyncio.run(scenario())
