"""Agent rules with a scripted model: unproven work is refused, repeated failures ask for help, tab-only keys pause the run."""
import asyncio, os, sys, time
sys.path.insert(0, "/app/backend")
import agent, core, providers, publishing  # noqa: F401
from core import db, new_id, now


async def make(script, kind="build"):
    pid, rid, uid = new_id(), new_id(), "test-" + new_id()
    await db.users.insert_one({"user_id": uid, "role": "admin", "status": "active", "env": "test", "memory": {"enabled": True, "items": []}})
    await db.projects.insert_one({"id": pid, "user_id": uid, "name": "t", "driver": "local", "preview_slug": new_id(), "secrets": {}, "seq": 0, "updated_at": now()})
    await db.runs.insert_one({"id": rid, "project_id": pid, "user_id": uid, "kind": kind, "phase": "building", "status": "running", "prompt": "x", "stage": "", "partial": "",
                              "checks": [], "failures": {}, "inbox": ["go"], "seconds": 0.0, "tokens": 0, "steps": 0, "token_limit": 10 ** 6, "created_at": now()})
    turns = iter(script)

    async def fake(user_id, system, messages, tools, on_text):
        calls = next(turns)
        return {"text": "", "tokens": 1, "calls": [{"id": new_id(), "name": n, "args": a, "bad": False} for n, a in calls]}
    real, agent.complete = agent.complete, fake if script else agent.complete
    try:
        await agent.execute(rid)
    finally:
        agent.complete = real
    run = await db.runs.find_one({"id": rid})
    history = (await db.histories.find_one({"project_id": pid}))["messages"]
    await agent.sandbox_for({"id": pid, "driver": "local"}).destroy()
    for name in ("runs", "events", "histories", "versions", "files"):
        await db[name].delete_many({"project_id": pid})
    await db.projects.delete_one({"id": pid}); await db.users.delete_one({"user_id": uid}); await db.usage.delete_many({"user_id": uid})
    return run, history, uid


def test_rules():
    async def scenario():
        done = ("finish", {"summary": "All good", "open_problems": []})
        run, history, _ = await make([[done], [("finish", {"summary": "s", "open_problems": ["not tested"]})]])
        assert run["status"] == "incomplete" and any("Not accepted" in str(m["content"]) for m in history)
        run, _, _ = await make([[("run_command", {"command": "exit 3", "purpose": "p"})]] * 10)
        assert run["status"] == "waiting_user" and "same problem" in run["reason"] and run["steps"] == 4
        run, _, _ = await make([[("write_file", {"path": "../../etc/x", "content": "x"})], [("finish", {"summary": "s", "open_problems": ["p"]})]])
        assert run["status"] == "incomplete"
        run, _, _ = await make([[("ask_user", {"question": "Which colour?"})]])
        assert run["status"] == "waiting_user" and run["reason"] == "Which colour?"
        run, _, uid = await make([])
        assert run["status"] == "paused" and "Connect an AI provider" in run["reason"]
        conn = {"id": "c", "user_id": "u", "storage": "tab", "provider": "openai"}
        providers.SESSION_KEYS[("u", "c")] = ("k", time.time() - 1)
        try:
            providers.key_for(conn); assert False
        except providers.KeyUnavailable:
            pass
    asyncio.run(scenario())


def test_anthropic_history():
    out = providers.to_anthropic([{"role": "user", "content": "hi"}, {"role": "assistant", "content": "", "tool_calls": [{"id": "1", "function": {"name": "f", "arguments": "{}"}}]},
                                  {"role": "tool", "tool_call_id": "1", "content": "ok"}, {"role": "user", "content": [{"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}]}])
    assert [m["role"] for m in out] == ["user", "assistant", "user"]
    assert [b["type"] for b in out[2]["content"]] == ["tool_result", "image"] and out[2]["content"][1]["source"]["media_type"] == "image/png"
