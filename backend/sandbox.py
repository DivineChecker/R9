import asyncio
import glob
import json
import os
import pwd
import re
import shlex
import signal
import socket
import time
from pathlib import Path

import httpx

from core import db

LOCAL_ROOT = Path("/var/lib/rev9/projects")
LOCAL_USER = "rev9sbx"
CLOUD_HOME = "/srv/rev9"
FREESTYLE = "https://api.freestyle.sh/v5"
IDLE_SECONDS = 600
CHECK_SCRIPT = (Path(__file__).parent / "browser_check.py").read_bytes()
IGNORED = "node_modules/\n.next/\ndist/\nbuild/\n.venv/\nvenv/\n__pycache__/\n*.pyc\n*.log\n*.db\n*.sqlite*\n.env\n.env.*\n.cache/\n"


class SandboxError(Exception):
    pass


def cloud_ready() -> bool:
    return bool(os.environ.get("FREESTYLE_API_KEY"))


def local_ready() -> bool:
    return os.environ.get("LOCAL_SANDBOX") == "1" and os.geteuid() == 0


def q(value) -> str:
    return shlex.quote(str(value))


class Sandbox:
    """One computer. `home` holds workspace/, data/, uploads/, releases/ and .rev9/ for logs and process ids."""
    home = ""
    preview_port = 3000

    async def ensure(self):
        raise NotImplementedError

    async def exec(self, command: str, timeout: int = 120, env: dict | None = None, cwd: str = "workspace") -> tuple[int, str]:
        raise NotImplementedError

    async def write(self, path: str, data: bytes):
        raise NotImplementedError

    async def read(self, path: str) -> bytes:
        raise NotImplementedError

    async def port(self) -> int:
        return self.preview_port

    async def sh(self, command: str, timeout: int = 120, cwd: str = "workspace") -> str:
        code, out = await self.exec(command, timeout, cwd=cwd)
        if code != 0:
            raise SandboxError(out[-600:] or f"Command failed with code {code}")
        return out.strip()

    async def prepare(self):
        await self.sh("mkdir -p workspace data uploads releases .rev9 && cd workspace && (git rev-parse --git-dir >/dev/null 2>&1 || git init -q -b main)"
                      f" && printf %s {q(IGNORED)} > .git/info/exclude && git config user.name 'Rev9 Studio' && git config user.email 'studio@rev9.local'", cwd="")
        await self.write(".rev9/browser_check.py", CHECK_SCRIPT)

    async def start_service(self, name: str, command: str, port: int, env: dict, cwd: str = "workspace"):
        await self.stop_service(name)
        base = f"{self.home}/.rev9/{name}"
        await self.exec(f"setsid nohup bash -c {q(command)} > {base}.log 2>&1 < /dev/null & echo $! > {base}.pid", 30,
                        env={**env, "PORT": str(port), "HOST": "0.0.0.0", "DATA_DIR": f"{self.home}/data", "NODE_ENV": "production"}, cwd=cwd)

    async def run_long(self, command: str, minutes: int, env: dict | None = None, cwd: str = "workspace") -> tuple[int, str]:
        """Runs beyond the limit of a single call: started in the background, then watched."""
        base = f"{self.home}/.rev9/job"
        wrapped = "( " + command + "\n); echo $? > " + base + ".code"
        await self.stop_service("job")
        await self.exec(f"rm -f {base}.code; setsid nohup bash -c {q(wrapped)} > {base}.log 2>&1 < /dev/null & echo $! > {base}.pid", 30, env=env, cwd=cwd)
        deadline = time.monotonic() + minutes * 60
        delay = 1.0
        try:
            while time.monotonic() < deadline:
                await asyncio.sleep(delay)
                delay = min(delay * 1.5, 10)
                code, out = await self.exec("cat .rev9/job.code 2>/dev/null || { kill -0 $(cat .rev9/job.pid) 2>/dev/null && echo busy; }", 20, cwd="")
                if out.strip() != "busy":
                    return int(out.strip() or 137), (await self.exec("tail -c 60000 .rev9/job.log", 20, cwd=""))[1]
            return 124, await self.logs("job", 60) + f"\nCommand stopped after {minutes} minutes."
        finally:
            await self.stop_service("job")

    async def stop_service(self, name: str):
        base = f"{self.home}/.rev9/{name}"
        await self.exec(f"[ -f {base}.pid ] && kill -TERM -- -$(cat {base}.pid) 2>/dev/null; sleep 0.5; "
                        f"[ -f {base}.pid ] && kill -KILL -- -$(cat {base}.pid) 2>/dev/null; rm -f {base}.pid; true", 20, cwd="")

    async def logs(self, name: str, lines: int = 80) -> str:
        return (await self.exec(f"tail -n {int(lines)} .rev9/{name}.log 2>/dev/null; true", 20, cwd=""))[1]

    async def wait_port(self, name: str, port: int, seconds: int = 45) -> bool:
        pid = f"{self.home}/.rev9/{name}.pid"
        code, _ = await self.exec(
            f"for i in $(seq {seconds}); do curl -s -o /dev/null -m 5 http://127.0.0.1:{port}/ && kill -0 $(cat {pid}) && exit 0; "
            f"kill -0 $(cat {pid}) 2>/dev/null || exit 1; sleep 1; done; exit 1", seconds * 6, cwd="")
        return code == 0

    async def alive(self, name: str, port: int) -> bool:
        pid = f"{self.home}/.rev9/{name}.pid"
        return (await self.exec(f"kill -0 $(cat {pid}) && curl -s -o /dev/null -m 8 http://127.0.0.1:{port}/", 15, cwd=""))[0] == 0

    async def browser(self, spec: dict) -> dict:
        await self.write(".rev9/check.json", json.dumps(spec).encode())
        code, out = await self.exec(self.browser_command(), 200, cwd="")
        try:
            return json.loads(out[out.index("{\"ok\""):])
        except ValueError:
            raise SandboxError("The browser could not run: " + out[-500:])


class LocalSandbox(Sandbox):
    """Runs on the Rev9 server as an unprivileged account. Only for the owner's own projects."""

    def __init__(self, project: dict, prefix: str = ""):
        self.project = project
        self.root = LOCAL_ROOT / (prefix + project["id"])
        self.home = str(self.root)

    def _env(self, extra: dict | None) -> dict:
        return {"PATH": "/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin", "HOME": self.home, "LANG": "C.UTF-8", "CI": "1", **(extra or {})}

    async def ensure(self):
        if not local_ready():
            raise SandboxError("Running projects on this server is turned off.")
        try:
            pwd.getpwnam(LOCAL_USER)
        except KeyError:
            p = await asyncio.create_subprocess_exec("useradd", "--system", "--user-group", "--no-create-home", LOCAL_USER)
            await p.wait()
        if not self.root.exists():
            self.root.mkdir(parents=True, exist_ok=True)
            user = pwd.getpwnam(LOCAL_USER)
            os.chown(self.root, user.pw_uid, user.pw_gid)
            self.root.chmod(0o700)
        await self.prepare()

    async def exec(self, command, timeout=120, env=None, cwd="workspace"):
        process = await asyncio.create_subprocess_exec(
            "setpriv", f"--reuid={LOCAL_USER}", f"--regid={LOCAL_USER}", "--clear-groups", "bash", "-c", command,
            cwd=self.root / cwd, env=self._env(env), stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, start_new_session=True)
        try:
            out, _ = await asyncio.wait_for(process.communicate(), timeout)
            return process.returncode, out.decode(errors="replace")
        except (asyncio.TimeoutError, asyncio.CancelledError) as error:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            if isinstance(error, asyncio.CancelledError):
                raise
            return 124, f"Command stopped after {timeout} seconds."

    async def _pipe(self, command: str, data: bytes | None) -> bytes:
        process = await asyncio.create_subprocess_exec(
            "setpriv", f"--reuid={LOCAL_USER}", f"--regid={LOCAL_USER}", "--clear-groups", "bash", "-c", command,
            cwd=self.root, env=self._env(None), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        out, err = await process.communicate(data)
        if process.returncode:
            raise SandboxError(err.decode(errors="replace")[-300:])
        return out

    async def write(self, path, data):
        await self._pipe(f"mkdir -p {q(os.path.dirname(path) or '.')} && cat > {q(path)}", data)

    async def read(self, path):
        return await self._pipe(f"cat {q(path)}", b"")

    async def port(self) -> int:
        key = "pub_port" if self.root.name.startswith("pub-") else "port"
        if self.project.get(key):
            return self.project[key]
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.project[key] = s.getsockname()[1]
        await db.projects.update_one({"id": self.project["id"]}, {"$set": {key: self.project[key]}})
        return self.project[key]

    def browser_command(self) -> str:
        found = sorted(glob.glob("/pw-browsers/chromium_headless_shell-*/*/*headless-shell") + glob.glob("/pw-browsers/chromium_headless_shell-*/*/headless_shell"))
        return f"PYTHONPATH=/opt/rev9-browser REV9_CHROMIUM={q(found[-1] if found else '')} /usr/local/bin/python3 .rev9/browser_check.py .rev9/check.json"

    async def expose(self, slug: str, port: int, kind: str) -> str:
        return f"/api/{kind}/{slug}/"

    async def unexpose(self, kind: str):
        pass

    async def destroy(self):
        if not self.root.exists():
            return
        await self.stop_service("app")
        process = await asyncio.create_subprocess_exec("rm", "-rf", self.home)
        await process.wait()


class CloudSandbox(Sandbox):
    """A private Freestyle virtual machine. Sleeps when idle and wakes on the next request."""
    home = CLOUD_HOME

    def __init__(self, project: dict, prefix: str = ""):
        self.project = project
        self.field = "pub_vm" if prefix else "vm"
        self.slug = f"rev9-{prefix}{project['id'][:24]}"

    async def api(self, method: str, path: str, timeout: float = 60, **kwargs) -> httpx.Response:
        async with httpx.AsyncClient(timeout=httpx.Timeout(timeout, connect=15)) as client:
            try:
                r = await client.request(method, FREESTYLE + path, headers={"Authorization": "Bearer " + os.environ["FREESTYLE_API_KEY"]}, **kwargs)
            except httpx.HTTPError:
                raise SandboxError("The cloud computer service could not be reached.")
        if r.status_code in (401, 403):
            raise SandboxError("The cloud computer service rejected the owner's key.")
        if r.status_code >= 400 and not (r.status_code == 404 and method in ("GET", "DELETE")):
            raise SandboxError(f"The cloud computer service returned HTTP {r.status_code}: {r.text[:200]}")
        return r

    @property
    def vm(self) -> str:
        return self.project.get(self.field) or ""

    async def _save(self, **fields):
        self.project.update(fields)
        await db.projects.update_one({"id": self.project["id"]}, {"$set": fields})

    async def ensure(self):
        state = None
        if self.vm:
            r = await self.api("GET", f"/vms/{self.vm}")
            state = None if r.status_code == 404 else r.json().get("state")
        if state is None:
            r = await self.api("POST", "/vms", 120, json={
                "displayName": self.slug, "idleTimeoutSeconds": IDLE_SECONDS, "autoDeleteSeconds": -1, "automaticRestart": True,
                "firewall": {"rules": [{"action": "allow", "source": {}, "destination": {"public": True}}]}})
            await self._save(**{self.field: r.json()["id"]})
        elif state != "running":
            await self.api("POST", f"/vms/{self.vm}/start", 120)
        for _ in range(60):
            if (await self.api("GET", f"/vms/{self.vm}")).json().get("state") == "running":
                break
            await asyncio.sleep(2)
        else:
            raise SandboxError("The cloud computer did not start in time.")
        if (await self.exec("test -f /opt/rev9-ready", 20, cwd=None))[0]:
            await self.sh(f"mkdir -p {CLOUD_HOME}/workspace", cwd=None)
            await self.sh("export DEBIAN_FRONTEND=noninteractive; apt-get update -qq && apt-get install -y -qq git curl ca-certificates build-essential python3 python3-pip python3-venv >/dev/null", 280, cwd=None)
            await self.sh("node -v 2>/dev/null | grep -qE 'v(2[2-9]|[3-9][0-9])' || (curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null 2>&1 && apt-get install -y -qq nodejs >/dev/null); node -v && touch /opt/rev9-ready", 280, cwd=None)
        await self.prepare()

    async def exec(self, command, timeout=120, env=None, cwd="workspace"):
        place = "" if cwd is None else f"cd {q(CLOUD_HOME + '/' + cwd)} && "
        body = {"command": f"bash -c {q(place + command)}", "timeoutMs": min(timeout, 290) * 1000, "env": {"HOME": "/root", "CI": "1", **(env or {})}}
        data = (await self.api("POST", f"/vms/{self.vm}/exec-await", min(timeout, 290) + 30, json=body)).json()
        out = "\n".join(filter(None, [data.get("stdout"), data.get("stderr")]))
        code = data.get("statusCode")
        return (124, out + f"\nCommand stopped after {timeout} seconds.") if code is None else (code, out)

    async def write(self, path, data):
        folder = os.path.dirname(path)
        if folder:
            await self.sh(f"mkdir -p {q(folder)}", cwd="")
        await self.api("PUT", f"/vms/{self.vm}/fs/write", 120, params={"path": f"{CLOUD_HOME}/{path}"}, content=data,
                       headers={"Content-Type": "application/octet-stream"})

    async def read(self, path):
        r = await self.api("GET", f"/vms/{self.vm}/fs/read", 120, params={"path": f"{CLOUD_HOME}/{path}"})
        if r.status_code == 404:
            raise SandboxError("File not found.")
        return r.content

    def browser_command(self) -> str:
        return "/opt/rev9-browser/bin/python .rev9/browser_check.py .rev9/check.json"

    async def browser(self, spec):
        if (await self.exec("test -f /opt/rev9-browser/ready", 20, cwd=""))[0]:
            await self.sh("python3 -m venv /opt/rev9-browser && /opt/rev9-browser/bin/pip install -q playwright", 280, cwd="")
            await self.sh("/opt/rev9-browser/bin/playwright install --with-deps chromium >/dev/null 2>&1 && touch /opt/rev9-browser/ready", 290, cwd="")
        return await super().browser(spec)

    async def expose(self, slug: str, port: int, kind: str) -> str:
        field = "tls_" + kind
        domain = f"rev9-{slug}.style.dev"
        rule = {"action": "allow", "domain": domain, "source": {"public": True}, "destination": {"vmId": self.vm, "port": port}}
        current = self.project.get(field)
        if current and (await self.api("GET", f"/tls/{current}")).status_code == 200:
            await self.api("PUT", f"/tls/{current}", json=rule)
        else:
            r = await self.api("POST", "/tls", json=rule)
            await self._save(**{field: r.json()["id"]})
        return f"https://{domain}/"

    async def unexpose(self, kind: str):
        rule = self.project.get("tls_" + kind)
        if rule:
            await self.api("DELETE", f"/tls/{rule}")
            await self._save(**{"tls_" + kind: None})

    async def destroy(self):
        if self.vm:
            await self.api("DELETE", f"/vms/{self.vm}")
            await self._save(**{self.field: None})


def sandbox_for(project: dict, published: bool = False) -> Sandbox:
    prefix = "pub-" if published else ""
    if project["driver"] == "local":
        return LocalSandbox(project, prefix)
    if not cloud_ready():
        raise SandboxError("Cloud computers are not connected yet. The owner needs to add a Freestyle key.")
    return CloudSandbox(project, prefix)


def safe_path(path: str) -> str:
    clean = os.path.normpath(path.strip().removeprefix("/workspace/"))
    if not path.strip() or clean.startswith(("/", "..")) or clean == "." or re.match(r"^\.git(/|$)", clean) or "\0" in clean:
        raise SandboxError("Use a path inside the project, for example src/app.js.")
    return clean
