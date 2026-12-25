# Rev9 Studio PRD
**Original request:** "github.com/DivineChecker/R9 what else i can do to make it as powerful as claude and chatgpt and make it autonomous coder like emergent". Approved plan: /app/plan/plan.md.

**Users:** customers who want an app from a description; developers who review code and take it to GitHub; the owner who controls access and cost.

**Core requirements (static):** work continues with the tab closed; "done" only after browser tests pass on desktop and phone; customer data and keys private; customer code never runs on the studio server; owner's AI key never used for customers.

## Implemented (Dec 2026, Phase 1)
- Sign-in through Emergent-managed Clerk (plan said owner's own Clerk; that slot is platform-managed here). Invite/open/closed sign-up, owner claim by code or OWNER_EMAIL.
- Background agent: plan, approval, build, repair, pause/continue/stop/redirect, resume after restart, repeated-failure and usage stops.
- Project computers: Freestyle driver (contract-checked, not run live), local driver for the owner only.
- Browser tests with screenshots, versions, restore, code editor, terminal, logs, ZIP, GitHub push.
- Publish, update, rollback, offline, owner take-down, private settings.
- Images, PDF, XLSX, CSV, text; memory across projects; Ask mode; encrypted or tab-only AI keys; backup connections.
- Owner page: customers, limits, suspension, cost estimate and ceiling, published apps.
- R9 classic workspace kept (now the only workspace, see third round).

### Second round (Dec 2026)
- Agent web search and page reading while planning and building (`web.py`): Tavily key, or the customer's Anthropic/OpenAI connection, or the owner's built-in one. Private addresses blocked. OpenAI, Anthropic-direct and Tavily paths are checked only with stand-in replies.
- Build replay (`replays.py`, `ReplayPlayer.tsx`): every build that ends as done; shared by link, can be unshared.
- `finish` has `notes`, so caveats no longer mark a working build as unfinished.
- VPS installer (`install.sh`, `deploy/`): Docker Compose with MongoDB, API and Caddy. Rehearsed without Docker; container images have never been built.

### Third round (Dec 2026): Classic is the only workspace
- `/` is Classic; `/classic` redirects. The separate studio home is gone; job, settings, owner and replay pages open inside Classic.
- Autopilot is the default mode: no plan approval. Code, Ask and Plan still run in the tab.
- Long jobs: 4 h / 20M token defaults (owner page), hour-long commands (`run_long`), waits out provider outages, condenses memory, backs up along the way, tries a new approach before asking.
- Copy a job's files back to the browser workspace; start a job from workspace files.
- Checked: one 26-step, 8-minute, 1.2M-token job across a server restart; a command of over 5 minutes. A multi-hour job has NOT been run.
- `tests/conftest.py` shares one event loop because the database client binds to one. `backend/tests/backend_test.py` has owner checks that assume a single admin; they fail now that the real owner exists.

## Remaining
**P0:** Freestyle key and first live cloud build and publish; owner's terms and privacy policy before open sign-up.
**P1:** first real VPS install; automatic backups on the VPS; published-app cost in the estimate.
**P2 (plan Phase 2 and 3):** custom domains, paid plans and credits, image and voice generation, two-way GitHub sync, ready-made connections, teams, parallel agents, scheduled tasks, mobile builds, model scoreboard.

## Next tasks
1. Save FREESTYLE_API_KEY, run a customer build end to end. 2. First real VPS install. 3. VPS backups.
