# Rev9 Studio

Describe an app; an agent plans it, builds it on its own computer, tests it in a real browser and publishes it.

- `frontend/`: React and Vite. `src/studio` is the hosted product; the original R9 workspace is embedded inside the hosted app. R9's own guide is `frontend/README.md`.
- `backend/`: FastAPI and MongoDB. `agent.py` runs builds in the background, `sandbox.py` drives project computers, `publishing.py` puts apps online.
- Tests: `cd tests && python -m pytest`, and in `frontend`: `node --experimental-strip-types --test tests/*.test.mjs`.

Backend settings: `APP_ENCRYPTION_KEY` (losing it makes saved keys unreadable), `FREESTYLE_API_KEY` (customer computers), `OWNER_EMAIL` or the one-time `OWNER_SETUP_CODE`, and `LOCAL_SANDBOX=1` to let the owner run projects on this server. Run one backend process only: builds are tracked in its memory.

## Install on your own VPS

Needs Debian or Ubuntu, 4 GB of memory and swap together, 12 GB of free disk, and a Clerk application. Run:

```bash
curl -fsSL https://raw.githubusercontent.com/DivineChecker/R9/main/install.sh | sudo bash -s -- studio.example.com
```

It installs Docker when missing, asks for your Clerk keys, owner email and optional Freestyle key, builds the studio, and gets an HTTPS certificate for your domain. If a proxy already uses ports 80 and 443, add `--port 3020` and forward the domain to `127.0.0.1:3020`.

### Cloudflare Tunnel (no public inbound ports)

From the repository on the VPS, run:

```bash
git switch main
git pull --ff-only origin main
sudo bash install.sh --cf
```

This starts the new hosted product on loopback ports 3020/3021 and creates a dedicated Quick Tunnel. It prints the verified public URL after checking `/api/health`. Use Clerk development keys for testing on a temporary Quick Tunnel hostname; for production use a named tunnel, your own domain, and matching live Clerk keys. A Quick Tunnel URL can change when its connector restarts. The classic R9 service on port 3019 and its old tunnel are left alone.

The same command updates the hosted deployment. Check its edition and commit with `curl -fsS http://127.0.0.1:3020/api/health`. For the original owner-key deployment use `sudo bash frontend/server/vps/deploy.sh` instead; that rebuilds the workspace image (including pytest) and reuses its existing tunnel and data. Do not use the classic deployment command to install the hosted edition.


- Update: run the same command again. If the new version does not start, the previous one is put back.
- Change keys: add `--settings`.
- Keys are in `/etc/rev9-studio/app.env`. Data is in the Docker volumes `rev9-studio_mongo`, `rev9-studio_files` and `rev9-studio_projects`. Back up all of them; the installer does not.
- For a fork or another branch, set `REV9_REPO` and `REV9_BRANCH`.

`frontend/server/vps` installs the original single-owner R9 and is separate from this version.
