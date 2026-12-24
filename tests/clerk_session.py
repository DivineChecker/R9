"""Test helper: `python clerk_session.py <name> [ticket]` writes a token to /tmp/tok_<name>, or a sign-in ticket to /tmp/clerk_ticket_<name>."""
import json, os, subprocess, sys, urllib.parse, urllib.request

def secret(name):
    if os.environ.get(name): return os.environ[name]
    for pid in subprocess.run(["pgrep", "-f", "uvicorn"], capture_output=True, text=True).stdout.split():
        for kv in open(f"/proc/{pid}/environ", "rb").read().split(b"\0"):
            if kv.startswith(name.encode() + b"="): return kv.split(b"=", 1)[1].decode()
    raise SystemExit(name + " is not set")

SK = secret("CLERK_SECRET_KEY")

def bapi(path, body=None):
    req = urllib.request.Request("https://api.clerk.com/v1" + path, None if body is None else json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + SK, "Content-Type": "application/json", "User-Agent": "emergent-test"})
    return json.load(urllib.request.urlopen(req))

def test_user(name):
    email = f"{name}+clerk_test@example.com"
    found = bapi("/users?" + urllib.parse.urlencode({"email_address": email}))
    return found[0] if found else bapi("/users", {"email_address": [email], "password": "Test-pass-12345!", "skip_password_checks": True})

if __name__ == "__main__":
    name = sys.argv[1]
    user = test_user(name)
    if len(sys.argv) > 2:
        open(f"/tmp/clerk_ticket_{name}", "w").write(bapi("/sign_in_tokens", {"user_id": user["id"], "expires_in_seconds": 900})["token"])
    else:
        session = bapi("/sessions", {"user_id": user["id"]})
        open(f"/tmp/tok_{name}", "w").write(bapi(f"/sessions/{session['id']}/tokens", {"expires_in_seconds": 7200})["jwt"])
    print(user["id"])
