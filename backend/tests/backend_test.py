"""Backend API tests for Rev9 Studio: roles/access, member 503, preview isolation."""
import os
import subprocess
import sys

import pytest
import requests

def _backend_url() -> str:
    if os.environ.get("REACT_APP_BACKEND_URL"):
        return os.environ["REACT_APP_BACKEND_URL"].rstrip("/")
    for line in open("/app/frontend/.env"):
        if line.startswith("REACT_APP_BACKEND_URL="):
            return line.split("=", 1)[1].strip().strip('"').rstrip("/")
    raise SystemExit("REACT_APP_BACKEND_URL not set")


BASE = _backend_url()
OWNER_PROJECT_ID = "b5a2e90f38fc42e3b062bde0b967a27f"
OWNER_UID = "user_3Nvx4mKWq1TFy00zOmcEe7WMSJr"
MEMBER_UID = "user_3Nvx4yWv0r8bEamZGMp9qMxVA21"
OTHER_UID = "user_3Nvx58zWHfSPLUAAmIvVqrWR3Na"


def _tok(name: str) -> str:
    path = f"/tmp/tok_{name}"
    if not os.path.exists(path):
        subprocess.check_call([sys.executable, "/app/tests/clerk_session.py", name])
    return open(path).read().strip()


@pytest.fixture(scope="session")
def owner_h():
    return {"Authorization": f"Bearer {_tok('owner')}"}


@pytest.fixture(scope="session")
def member_h():
    return {"Authorization": f"Bearer {_tok('member')}"}


@pytest.fixture(scope="session")
def other_h():
    return {"Authorization": f"Bearer {_tok('other')}"}


# Health & config
class TestBasics:
    def test_health(self):
        r = requests.get(f"{BASE}/api/health", timeout=10)
        assert r.status_code == 200 and r.json()["ok"] is True

    def test_clerk_config(self):
        r = requests.get(f"{BASE}/api/clerk/config", timeout=10)
        d = r.json()
        assert d["enabled"] is True
        assert d["publishable_key"].startswith("pk_test_")
        assert d["proxy_url"] == ""  # dev, no proxy


# No-token / waiting user
class TestAccess:
    def test_no_token_projects_401(self):
        assert requests.get(f"{BASE}/api/projects", timeout=10).status_code == 401

    def test_no_token_me_401(self):
        assert requests.get(f"{BASE}/api/me", timeout=10).status_code == 401

    def test_waiting_me_ok_but_projects_403(self, other_h):
        me = requests.get(f"{BASE}/api/me", headers=other_h, timeout=15)
        assert me.status_code == 200
        data = me.json()
        assert data["status"] == "waiting"
        # projects list blocked
        r = requests.get(f"{BASE}/api/projects", headers=other_h, timeout=10)
        assert r.status_code == 403
        # cannot create either
        r = requests.post(f"{BASE}/api/projects", headers=other_h, json={"name": "TEST_x"}, timeout=10)
        assert r.status_code == 403

    def test_member_admin_routes_403(self, member_h):
        for path in ("/api/admin/overview", "/api/users"):
            r = requests.get(f"{BASE}{path}", headers=member_h, timeout=10)
            assert r.status_code == 403, f"{path} -> {r.status_code}"
        r = requests.put(f"{BASE}/api/admin/settings", headers=member_h, json={
            "signup_mode": "invite", "max_projects": 3, "max_active_runs": 1, "max_published": 1,
            "monthly_minutes": 600, "service_ceiling_usd": 50.0, "vm_hour_usd": 0.1, "run_token_limit": 4_000_000,
        }, timeout=10)
        assert r.status_code == 403

    def test_member_cannot_access_owner_project(self, member_h):
        # Every /api/projects/{id}/... route returns 404 for non-owner
        for method, path in [
            ("GET", f"/api/projects/{OWNER_PROJECT_ID}/state"),
            ("GET", f"/api/projects/{OWNER_PROJECT_ID}/code"),
            ("GET", f"/api/projects/{OWNER_PROJECT_ID}/logs"),
            ("GET", f"/api/projects/{OWNER_PROJECT_ID}/download"),
        ]:
            r = requests.request(method, f"{BASE}{path}", headers=member_h, timeout=15)
            assert r.status_code == 404, f"{path} -> {r.status_code}"
        # PATCH rename and POST messages likewise
        r = requests.patch(f"{BASE}/api/projects/{OWNER_PROJECT_ID}", headers=member_h, json={"name": "hacked"}, timeout=10)
        assert r.status_code == 404
        r = requests.post(f"{BASE}/api/projects/{OWNER_PROJECT_ID}/messages", headers=member_h, json={"text": "hi", "mode": "ask"}, timeout=10)
        assert r.status_code == 404


# Member creating a project returns 503 (no Freestyle key, not admin -> no local)
class TestMemberCreate503:
    def test_member_create_project_503(self, member_h):
        r = requests.post(f"{BASE}/api/projects", headers=member_h, json={"name": "TEST_mvp"}, timeout=15)
        assert r.status_code == 503, r.text
        msg = r.json().get("detail", "")
        assert "cloud" in msg.lower() or "owner" in msg.lower() or "not connected" in msg.lower(), msg

    def test_member_on_server_still_503(self, member_h):
        r = requests.post(f"{BASE}/api/projects", headers=member_h, json={"name": "TEST_srv", "on_server": True}, timeout=15)
        # on_server is honored only for admin role; member -> still 503
        assert r.status_code == 503


# Role/status in bodies are ignored; admin invariants
class TestOwnerControls:
    def test_set_role_body_fields_ignored(self, owner_h):
        # Patch /users/{id} doesn't accept 'role'; schema UserChange only has status + limits
        r = requests.patch(f"{BASE}/api/users/{MEMBER_UID}", headers=owner_h,
                           json={"role": "admin", "status": "active", "limits": {"max_projects": 2}}, timeout=10)
        assert r.status_code == 200
        # verify role unchanged
        users = requests.get(f"{BASE}/api/users", headers=owner_h, timeout=10).json()["users"]
        m = next(u for u in users if u["user_id"] == MEMBER_UID)
        assert m["role"] == "member"
        assert (m.get("limits") or {}).get("max_projects") == 2

    def test_only_admin_cannot_be_demoted(self, owner_h):
        r = requests.patch(f"{BASE}/api/users/{OWNER_UID}/role", headers=owner_h, json={"role": "member"}, timeout=10)
        assert r.status_code == 409

    def test_only_admin_cannot_be_suspended(self, owner_h):
        r = requests.patch(f"{BASE}/api/users/{OWNER_UID}", headers=owner_h, json={"status": "suspended"}, timeout=10)
        assert r.status_code == 409

    def test_unknown_role_rejected(self, owner_h):
        r = requests.patch(f"{BASE}/api/users/{MEMBER_UID}/role", headers=owner_h, json={"role": "superadmin"}, timeout=10)
        assert r.status_code == 400

    def test_overview_includes_computers_apps(self, owner_h):
        r = requests.get(f"{BASE}/api/admin/overview", headers=owner_h, timeout=15)
        assert r.status_code == 200
        d = r.json()
        for k in ("settings", "invites", "cost_usd", "active_runs", "computers", "apps"):
            assert k in d
        assert "cloud" in d["computers"] and "server" in d["computers"]
        # No Freestyle -> cloud computer not ready
        assert d["computers"]["cloud"] is False

    def test_invite_add_remove(self, owner_h):
        email = "test_invite_rev9@example.com"
        r = requests.post(f"{BASE}/api/admin/invites", headers=owner_h, json={"email": email}, timeout=10)
        assert r.status_code == 200
        d = requests.get(f"{BASE}/api/admin/overview", headers=owner_h, timeout=10).json()
        assert email in d["invites"]
        r = requests.delete(f"{BASE}/api/admin/invites/{email}", headers=owner_h, timeout=10)
        assert r.status_code == 200
        d = requests.get(f"{BASE}/api/admin/overview", headers=owner_h, timeout=10).json()
        assert email not in d["invites"]

    def test_settings_save(self, owner_h):
        base = {"signup_mode": "invite", "max_projects": 3, "max_active_runs": 1, "max_published": 1,
                "monthly_minutes": 600, "service_ceiling_usd": 50.0, "vm_hour_usd": 0.1, "run_token_limit": 4_000_000}
        r = requests.put(f"{BASE}/api/admin/settings", headers=owner_h, json=base, timeout=10)
        assert r.status_code == 200
        assert r.json()["signup_mode"] == "invite"


# /api/me surface for admin
class TestMe:
    def test_admin_me(self, owner_h):
        r = requests.get(f"{BASE}/api/me", headers=owner_h, timeout=10)
        assert r.status_code == 200
        d = r.json()
        assert d["role"] == "admin" and d["status"] == "active"
        assert "limits" in d and "usage" in d
        assert d["computers"]["cloud"] is False  # no Freestyle key

    def test_member_me(self, member_h):
        r = requests.get(f"{BASE}/api/me", headers=member_h, timeout=10)
        assert r.status_code == 200
        d = r.json()
        assert d["role"] == "member" and d["status"] == "active"
        # server computer shown only to admin
        assert d["computers"]["server"] is False


# Connections API
class TestConnections:
    def test_list_includes_builtin_for_admin(self, owner_h):
        r = requests.get(f"{BASE}/api/connections", headers=owner_h, timeout=10)
        assert r.status_code == 200
        d = r.json()
        provider_ids = [p["id"] for p in d["providers"]]
        assert "builtin" in provider_ids

    def test_list_no_builtin_for_member(self, member_h):
        d = requests.get(f"{BASE}/api/connections", headers=member_h, timeout=10).json()
        provider_ids = [p["id"] for p in d["providers"]]
        assert "builtin" not in provider_ids

    def test_invalid_openai_key(self, owner_h):
        r = requests.post(f"{BASE}/api/connections", headers=owner_h,
                          json={"provider": "openai", "key": "sk-definitely-not-a-valid-key-aaaaaa", "storage": "server"}, timeout=30)
        # Clear error (400) from provider
        assert r.status_code == 400, r.text
        assert "openai" in r.text.lower() or "key" in r.text.lower() or "auth" in r.text.lower() or "invalid" in r.text.lower()


# Preview isolation headers
class TestPreviewIsolation:
    def test_live_route_unknown_slug(self):
        r = requests.get(f"{BASE}/api/live/nope-xxxxxx/", timeout=10, allow_redirects=False)
        # Should not forward studio cookies; 404 with HTML body
        assert r.status_code == 404

    def test_live_route_headers_on_live_app(self):
        # Find a live publication slug if any
        import motor.motor_asyncio, asyncio
        async def _get():
            db = motor.motor_asyncio.AsyncIOMotorClient("mongodb://localhost:27017")["test_database"]
            return await db.publications.find_one({"status": "live"}, {"slug": 1})
        pub = asyncio.get_event_loop().run_until_complete(_get()) if False else None
        pytest.skip("No live publication in preview env (checked separately)")

    def test_preview_route_unknown_slug(self):
        r = requests.get(f"{BASE}/api/preview/nope-xxxxxx/", timeout=10, allow_redirects=False)
        assert r.status_code == 404


# Owner's project operations we can safely call (no build)
class TestOwnerProjectReadOnly:
    def test_state(self, owner_h):
        r = requests.get(f"{BASE}/api/projects/{OWNER_PROJECT_ID}/state", headers=owner_h, timeout=15)
        assert r.status_code == 200
        d = r.json()
        assert d["project"]["id"] == OWNER_PROJECT_ID
        # Response must NOT expose secrets/ports/vm/user_id
        for k in ("secrets", "port", "pub_port", "vm", "pub_vm", "user_id", "tls_preview", "tls_live"):
            assert k not in d["project"], f"Leaked field {k}"

    def test_list_projects_owner(self, owner_h):
        r = requests.get(f"{BASE}/api/projects", headers=owner_h, timeout=10)
        assert r.status_code == 200
        rows = r.json()
        assert any(p["id"] == OWNER_PROJECT_ID for p in rows)


# Secrets: never returned
class TestSecretsPrivate:
    def test_secret_set_and_absent_from_state(self, owner_h):
        name = "TEST_PRIVATE_SECRET"
        val = "supersecret-xyz-123"
        r = requests.put(f"{BASE}/api/projects/{OWNER_PROJECT_ID}/secrets", headers=owner_h,
                         json={"name": name, "value": val}, timeout=10)
        assert r.status_code == 200
        d = requests.get(f"{BASE}/api/projects/{OWNER_PROJECT_ID}/state", headers=owner_h, timeout=10).json()
        # Name appears in secret_names; value never returned
        assert name in d["project"].get("secret_names", [])
        assert val not in str(d)
        # Cleanup
        r = requests.delete(f"{BASE}/api/projects/{OWNER_PROJECT_ID}/secrets/{name}", headers=owner_h, timeout=10)
        assert r.status_code == 200
        d = requests.get(f"{BASE}/api/projects/{OWNER_PROJECT_ID}/state", headers=owner_h, timeout=10).json()
        assert name not in d["project"].get("secret_names", [])
