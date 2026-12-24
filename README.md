# Rev9 Studio

Describe an app; an agent plans it, builds it on its own computer, tests it in a real browser and publishes it.

- `frontend/`: React and Vite. `src/studio` is the hosted product; the original R9 app is at `/classic`. R9's own guide is `frontend/README.md`.
- `backend/`: FastAPI and MongoDB. `agent.py` runs builds in the background, `sandbox.py` drives project computers, `publishing.py` puts apps online.
- Tests: `cd tests && python -m pytest`, and in `frontend`: `node --experimental-strip-types --test tests/*.test.mjs`.

Backend settings: `APP_ENCRYPTION_KEY` (losing it makes saved keys unreadable), `FREESTYLE_API_KEY` (customer computers), `OWNER_EMAIL` or the one-time `OWNER_SETUP_CODE`, and `LOCAL_SANDBOX=1` to let the owner run projects on this server. Run one backend process only: builds are tracked in its memory.

## Install on your own VPS

Needs Debian or Ubuntu, 4 GB of memory and swap together, 12 GB of free disk, a domain pointing at the server, and a Clerk application. Run:

```bash
curl -fsSL https://raw.githubusercontent.com/DivineChecker/R9/main/install.sh | sudo bash -s -- studio.example.com
```

It installs Docker when missing, asks for your Clerk keys, owner email and optional Freestyle key, builds the studio, and gets an HTTPS certificate. If a proxy already uses ports 80 and 443, add `--port 3020` and forward the domain to `127.0.0.1:3020`.

- Update: run the same command again. If the new version does not start, the previous one is put back.
- Change keys: add `--settings`.
- Keys are in `/etc/rev9-studio/app.env`. Data is in the Docker volumes `rev9-studio_mongo`, `rev9-studio_files` and `rev9-studio_projects`. Back up all of them; the installer does not.
- For a fork or another branch, set `REV9_REPO` and `REV9_BRANCH`.

`frontend/server/vps` installs the original single-owner R9 and is separate from this version.
