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
- R9 classic workspace kept at /classic; copy its browser projects into an account.

## Remaining
**P0:** Freestyle key and first live cloud build and publish; owner's terms and privacy policy before open sign-up.
**P1:** VPS installer for this version (Python, MongoDB, storage, sign-in off Emergent); published-app cost in the estimate; web search and document creation inside the new studio (today in /classic).
**P2 (plan Phase 2 and 3):** custom domains, paid plans and credits, image and voice generation, two-way GitHub sync, ready-made connections, teams, parallel agents, scheduled tasks, mobile builds, model scoreboard.

## Next tasks
1. Save FREESTYLE_API_KEY, run a customer build end to end. 2. VPS installer. 3. Web search tool for the agent.
