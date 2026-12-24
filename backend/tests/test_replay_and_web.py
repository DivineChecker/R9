"""Backend tests for Replay sharing (private/public access, slug lifecycle, screenshot access, no secrets leaked) and Settings Web-search endpoints."""
import os, subprocess, sys, requests, pytest

def _backend_url() -> str:
    for line in open("/app/frontend/.env"):
        if line.startswith("REACT_APP_BACKEND_URL="):
            return line.split("=", 1)[1].strip().strip('"').rstrip("/")
    raise SystemExit("REACT_APP_BACKEND_URL not set")

BASE = _backend_url()
PID = open("/tmp/pid").read().strip()
RID = open("/tmp/rid").read().strip()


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


FORBIDDEN_FIELDS = ("user_id", "email", "search_key_enc", "key_enc", "secrets", "port", "pub_port", "vm", "pub_vm", "storage_path", "log")


def _no_leaks(data):
    text = str(data)
    # user ids look like 'user_...'
    assert "user_3" not in text, "Leaked user_id in public replay"
    for f in ("email", "search_key_enc", "key_enc", "storage_path"):
        assert f not in text, f"Leaked field {f}"


class TestReplayAccess:
    def test_no_token_401(self):
        assert requests.get(f"{BASE}/api/projects/{PID}/runs/{RID}/replay", timeout=10).status_code == 401
        assert requests.post(f"{BASE}/api/projects/{PID}/runs/{RID}/replay", timeout=10).status_code == 401
        assert requests.delete(f"{BASE}/api/projects/{PID}/runs/{RID}/replay", timeout=10).status_code == 401

    def test_other_user_404(self, member_h):
        # Member is not owner of PID -> every route 404
        for method in ("GET", "POST", "DELETE"):
            r = requests.request(method, f"{BASE}/api/projects/{PID}/runs/{RID}/replay", headers=member_h, timeout=10)
            assert r.status_code in (403, 404), f"{method} -> {r.status_code}"

    def test_owner_private_get_ok(self, owner_h):
        r = requests.get(f"{BASE}/api/projects/{PID}/runs/{RID}/replay", headers=owner_h, timeout=15)
        assert r.status_code == 200
        d = r.json()
        assert "replay" in d and "slug" in d
        assert d["replay"]["title"]


class TestShareLifecycle:
    def test_share_create_public_access_then_unshare(self, owner_h):
        # Ensure not shared first
        requests.delete(f"{BASE}/api/projects/{PID}/runs/{RID}/replay", headers=owner_h, timeout=10)
        # Share
        r = requests.post(f"{BASE}/api/projects/{PID}/runs/{RID}/replay", headers=owner_h, timeout=10)
        assert r.status_code == 200
        slug_a = r.json()["slug"]
        assert isinstance(slug_a, str) and len(slug_a) >= 10
        # Idempotent
        r = requests.post(f"{BASE}/api/projects/{PID}/runs/{RID}/replay", headers=owner_h, timeout=10)
        assert r.json()["slug"] == slug_a
        # Private GET now shows slug
        priv = requests.get(f"{BASE}/api/projects/{PID}/runs/{RID}/replay", headers=owner_h, timeout=10).json()
        assert priv["slug"] == slug_a
        # Public GET works without auth
        pub = requests.get(f"{BASE}/api/replays/{slug_a}", timeout=10)
        assert pub.status_code == 200
        body = pub.json()
        assert "title" in body and "shots" in body
        _no_leaks(body)
        # Only screenshots from this replay
        shots = body.get("shots", [])
        if shots:
            sid = shots[0]["id"]
            img = requests.get(f"{BASE}/api/replays/{slug_a}/shots/{sid}", timeout=15)
            assert img.status_code == 200
            assert img.headers.get("content-type", "").startswith("image/")
            # Unknown shot id -> 404
            bad = requests.get(f"{BASE}/api/replays/{slug_a}/shots/not-a-real-shot-id", timeout=10)
            assert bad.status_code == 404
        # Stop sharing
        r = requests.delete(f"{BASE}/api/projects/{PID}/runs/{RID}/replay", headers=owner_h, timeout=10)
        assert r.status_code == 200
        # Public endpoints 404
        assert requests.get(f"{BASE}/api/replays/{slug_a}", timeout=10).status_code == 404
        if shots:
            assert requests.get(f"{BASE}/api/replays/{slug_a}/shots/{shots[0]['id']}", timeout=10).status_code == 404
        # Re-share -> new slug
        r = requests.post(f"{BASE}/api/projects/{PID}/runs/{RID}/replay", headers=owner_h, timeout=10)
        assert r.status_code == 200
        slug_b = r.json()["slug"]
        assert slug_b != slug_a
        # Old slug now 404 (replay doc uses new slug)
        assert requests.get(f"{BASE}/api/replays/{slug_a}", timeout=10).status_code == 404
        # New slug works
        assert requests.get(f"{BASE}/api/replays/{slug_b}", timeout=10).status_code == 200

    def test_unknown_slug_404(self):
        assert requests.get(f"{BASE}/api/replays/does-not-exist-xxxxxx", timeout=10).status_code == 404

    def test_taken_down_hides_public_replay(self, owner_h):
        # Ensure sharing is active first
        share = requests.post(f"{BASE}/api/projects/{PID}/runs/{RID}/replay", headers=owner_h, timeout=10).json()
        slug = share["slug"]
        # Public before take-down
        assert requests.get(f"{BASE}/api/replays/{slug}", timeout=10).status_code == 200
        # Take down via admin moderation
        td = requests.post(f"{BASE}/api/admin/apps/{PID}/take-down", headers=owner_h, timeout=30)
        assert td.status_code == 200, td.text
        try:
            # Public replay should 404 while taken_down
            r = requests.get(f"{BASE}/api/replays/{slug}", timeout=10)
            assert r.status_code == 404, f"Expected 404 while taken_down, got {r.status_code}"
        finally:
            # Re-allow (owner wants the finished project left in place / live)
            allow = requests.post(f"{BASE}/api/admin/apps/{PID}/allow", headers=owner_h, timeout=30)
            assert allow.status_code == 200, allow.text
        # After allow, public replay works again
        r = requests.get(f"{BASE}/api/replays/{slug}", timeout=10)
        assert r.status_code == 200, r.text


# Users list never includes search_key_enc for admin
class TestUsersPrivacy:
    def test_no_search_key_enc(self, owner_h):
        d = requests.get(f"{BASE}/api/users", headers=owner_h, timeout=15).json()
        assert "search_key_enc" not in str(d)


class TestSearchKey:
    def test_invalid_tavily_key_400(self, owner_h):
        r = requests.put(f"{BASE}/api/search-key", headers=owner_h, json={"key": "tvly-definitely-not-valid-aaaaa"}, timeout=20)
        assert r.status_code == 400, r.text
        msg = r.json().get("detail", "")
        assert msg and ("tavily" in msg.lower() or "key" in msg.lower() or "auth" in msg.lower() or "invalid" in msg.lower() or "unauth" in msg.lower())

    def test_too_short_key_422(self, owner_h):
        r = requests.put(f"{BASE}/api/search-key", headers=owner_h, json={"key": "x"}, timeout=10)
        assert r.status_code == 422


class TestMeSearch:
    def test_me_has_search_field(self, owner_h):
        d = requests.get(f"{BASE}/api/me", headers=owner_h, timeout=10).json()
        assert "search" in d  # None, or provider name, or 'Tavily'
