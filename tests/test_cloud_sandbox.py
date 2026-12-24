"""Runs the cloud driver against a stand-in for the Freestyle API. It proves request shapes and recovery, not the live service."""
import asyncio, os, sys
import httpx
sys.path.insert(0, "/app/backend")
import sandbox


class Fake:
    def __init__(self):
        self.calls, self.state, self.ready, self.fail_setup = [], None, False, True

    async def api(self, method, path, timeout=60, **kw):
        self.calls.append((method, path, kw))
        def reply(code=200, **body): return httpx.Response(code, json=body)
        if (method, path) == ("POST", "/vms"):
            self.state = "running"; return reply(201, id="vm1")
        if path.endswith("/exec-await"):
            command = kw["json"]["command"]
            if "test -f /opt/rev9-ready" in command: return reply(statusCode=0 if self.ready else 1, stdout="", stderr="")
            if "apt-get update" in command and self.fail_setup:
                self.fail_setup = False; return reply(statusCode=1, stdout="", stderr="network down")
            if "touch /opt/rev9-ready" in command: self.ready = True
            return reply(statusCode=0, stdout="ok", stderr="")
        if path == "/vms/vm1/start": self.state = "running"
        if path == "/tls": return reply(id="rule1")
        return reply(state=self.state, id="vm1")


def test_cloud_lifecycle(monkeypatch):
    fake = Fake()
    monkeypatch.setenv("FREESTYLE_API_KEY", "x")
    box = sandbox.sandbox_for({"id": "p" * 32, "driver": "cloud"})
    async def save(**f): box.project.update(f)
    box._save, box.api = save, fake.api

    async def scenario():
        try:
            await box.ensure(); assert False
        except sandbox.SandboxError as e:
            assert "network down" in str(e)
        await box.ensure()
        assert fake.ready and sum(c[1] == "/vms" for c in fake.calls) == 1
        fake.state = "suspended"
        await box.ensure()
        assert any(c[1] == "/vms/vm1/start" for c in fake.calls)
        assert await box.expose("abc", 3000, "live") == "https://rev9-abc.style.dev/"
        await box.expose("abc", 3000, "live")
        assert ("PUT", "/tls/rule1") in [(c[0], c[1]) for c in fake.calls]
        assert await box.exec("false", 5) == (0, "ok")
    asyncio.run(scenario())
