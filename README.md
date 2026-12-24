# Rev9 Studio

Describe an app; an agent plans it, builds it on its own computer, tests it in a real browser and publishes it.

- `frontend/`: React and Vite. `src/studio` is the hosted product; the original R9 app is at `/classic`. R9's own guide is `frontend/README.md`.
- `backend/`: FastAPI and MongoDB. `agent.py` runs builds in the background, `sandbox.py` drives project computers, `publishing.py` puts apps online.
- Tests: `cd tests && python -m pytest`, and in `frontend`: `node --experimental-strip-types --test tests/*.test.mjs`.

Backend settings: `APP_ENCRYPTION_KEY` (losing it makes saved keys unreadable), `FREESTYLE_API_KEY` (customer computers), `OWNER_EMAIL` or the one-time `OWNER_SETUP_CODE`, and `LOCAL_SANDBOX=1` to let the owner run projects on this server. Run one backend process only: builds are tracked in its memory.

The VPS installer in `frontend/server/vps` still installs the original single-owner R9, not this version.
