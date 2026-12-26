# Rev9 Studio

Rev9 Studio is a chat-based coding assistant. Project files and code execution stay in the browser until you approve sharing relevant context. The coding agent defaults to Claude Sonnet 4.6 through Rev9 and supports OpenAI Chat Completions and Anthropic Messages APIs.

## Deploy on your own Ubuntu VPS

This single-owner setup runs independently of Weeny. Use a trusted checkout on a systemd host with a local Docker daemon. The service account has access to Docker, which gives it administrative power over the machine. Keep the owner key private. App and build containers never receive that key.

Run as root on the VPS. The installer adds missing Docker, Python, curl, OpenSSL and SSH client packages using apt. It builds the committed checkout in Docker and installs Node and the app under /opt/rev9. Studio listens on 127.0.0.1:3019. Keep port 3019 closed to the internet. The optional Android image builds after Studio passes its login check. Leave off `--android` for the smaller installation.

### Cloudflare Tunnel when ports 80 and 443 are busy

The connector uses an outbound connection to Cloudflare and forwards requests to HTTP on 127.0.0.1:3019. Leave inbound ports closed for Studio. Allow outbound DNS, HTTPS and Cloudflare Tunnel traffic on port 7844. The public login page requires the Studio owner key. Cloudflare terminates HTTPS. Keep both the key and any connector token private.

For a [Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) without a domain, run these commands as root on the VPS.

```bash
[ -d /root/R9/.git ] || git clone https://github.com/DivineChecker/R9.git /root/R9
cd /root/R9 && git switch main && git pull --ff-only origin main
bash server/vps/deploy.sh --cf --android
```

The installer prints the HTTPS address after checking the login page. Use `cat /etc/rev9/owner-key` privately to read your login key. To look up the current address after a restart, run `bash /opt/rev9/current/server/vps/cloudflare.sh url`.

A Quick Tunnel is temporary. Ordinary app updates keep the running connector. Restarting the connector or rebooting the server can change the URL. Studio picks up the new origin and restarts, ending sessions and jobs. Browser files and chats stay associated with the old address. Export projects regularly. Quick Tunnels lack server-sent events, so the hosted model relay requests complete replies. Long requests can time out. Direct provider connections keep their existing behavior.

For a stable hostname and streaming, [create a dedicated named tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/) and add a published application route from your hostname to `http://127.0.0.1:3019`. Leave the Host header override blank. Run `bash server/vps/deploy.sh --cf studio.example.com --android` with your hostname and paste just the tunnel token at the hidden prompt. The installer stores it under /etc/rev9 and mounts it read-only into the connector. Only use a new dedicated token here. If a connector is already running on the VPS, add the route to that connector and deploy with `--origin https://studio.example.com --android` to keep managing it yourself.

For managed tunnels, check `systemctl status rev9-cloudflare --no-pager` and `journalctl -u rev9-cloudflare -n 30 --no-pager`. A Cloudflare Access sign-in challenge can prevent the public login check from passing. Updates remember the selected mode. Switching to a different deployment method stops only Studio's managed connector.

### Direct HTTPS on the public VPS IP

Allow inbound TCP 80 and 443 at the host and provider firewalls. Both ports must be free for initial setup. Port 80 is used for certificate validation and renewal. An Nginx container serves HTTPS on 443, including terminal WebSockets and streamed responses. The installer does not open firewall ports or displace an existing web server.

```bash
git clone https://github.com/DivineChecker/R9.git /root/R9
cd /root/R9
bash server/vps/deploy.sh --ip --android
cat /etc/rev9/owner-key
```

The installer selects the single public IPv4 address on the machine. For NAT or multiple addresses, use `--ip YOUR_VPS_IPV4`. Review the Let's Encrypt agreement when prompted. IP certificates appear in public transparency logs. After the HTTPS check, open the printed `https://YOUR_VPS_IPV4` URL. Read the owner key privately. Do not enter it if the browser shows a certificate warning.

Certbot uses the Let's Encrypt shortlived profile. The systemd timer checks for renewal twice daily and reloads Nginx. Keep TCP 80 reachable. Use `systemctl list-timers rev9-cert.timer`, `journalctl -u rev9-cert.service` and `docker logs rev9-ip-https` to check status. Future deploys remember the IP. Switching back to a tunnel or an external proxy stops the managed proxy and timer.

### SSH tunnel or existing proxy

For a private SSH tunnel use `bash server/vps/deploy.sh --tunnel` instead. From your own computer, replace YOUR_VPS_IP with the address you use for SSH. Keep this connection open and visit [Studio](http://localhost:3019) using the exact hostname localhost.

```bash
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:3019:127.0.0.1:3019 root@YOUR_VPS_IP
```

### Access and updates

Sign in with the generated key. Login sessions expire in 12 hours or at server restart. Use **Sign out of Studio** in the remote terminal to sign out. This leaves local browser storage intact. Files, chats and provider settings belong to the original browser origin. Export important projects from your old site as ZIP files and import them on the new one. The old terminal volume, provider keys and server settings are separate.

For an existing HTTPS reverse proxy, use `bash server/vps/deploy.sh --origin https://studio.example.com` with your own domain. Forward only that site to 127.0.0.1:3019 with the original Host, WebSocket upgrades and streaming enabled. The installer does not modify DNS, certificates, web servers or firewall rules. Use `--tunnel` to switch back. Updates preserve the chosen origin and login key.

```bash
cd /root/R9
git switch main && git pull --ff-only origin main && bash server/vps/deploy.sh --android
systemctl status rev9 --no-pager
journalctl -u rev9 -n 50 --no-pager
cd /opt/rev9/current
runuser -u rev9 -G docker -- ./node server/terminal/check-builds.mjs --android
```

Omit the last flag if you skipped Android. The checks run real npm and PyPI downloads and an optional sample Gradle build. The app stays online if the Android image fails. Each deployment keeps its release directory for rollback. Check disk usage under /opt/rev9 and remove obsolete releases only after verifying the new one. For optional server-side pricing, store the key in /var/lib/rev9/costpertoken-key readable only by rev9, then restart rev9. The service also supports a freestyle-key file and an ssh-servers directory there.

## Start locally

```sh
npm ci
npm run dev
```

## Connections and models

Open the URL printed by Vite. Choose **Connection settings** in the sidebar or **Connections & routing** in the composer. Use **Enter key** for the existing Rev9 connection or **Add connection** to create another. Multiple accounts at the same provider need distinct names.

1. Select a provider, verify the API base and format, enter the corresponding key and choose **Save & load models**. Model discovery sends credentials to the selected endpoint without any conversation or file content. You can enter the URL and key in either order. Provider presets preserve your edits. When reusing a key at a different base URL, confirm that you trust the new destination. Saving a provider or base URL change resets that connection's catalog and routes.
2. Select **Models** on a connection to enable, hide or manually add model IDs. Some catalogs include media and embedding models. Choose a chat model with tool support for coding.
3. Open the composer picker to search across providers. Pins are local to each group. Arrow keys and Enter choose a model, Escape closes the picker. The selected model applies wherever no role override is configured.
4. In **Routing**, optionally assign a planner for Plan mode and an extra planning step before Code tasks, a coder for Code tasks or a summarizer for long chats. Ask always starts with the composer model. A disabled or missing routed model stops that route and asks you to update settings.
5. Optionally add and reorder fallback models. Only HTTP 429, 5xx and equivalent provider stream errors qualify. Authentication failures stop routing, even when wrapped in a server error. Missing keys, denied consent, connection failures without HTTP status and invalid requests do not trigger fallback. Backoff starts at 0.5 seconds and doubles to 8 seconds. Longer Retry-After delays are respected up to two minutes, after which the request stops. Each distinct destination is tried once per request. Successful fallbacks stay selected for that role within the task. A new task starts at the configured primary.

Use **Allow & send** in the composer to approve the first request to a provider. Consent applies to one connection across its models, roles and tasks until reload, disconnect or a change of credentials, destination, format or relay. First use through fallback or summarization also requires approval. Declining stops the task. Rejected partial responses are removed before retrying. Tools run only after a complete response. Completed tool results may go to an approved fallback as plain data. Private reasoning and signatures are kept only in the current task's protocol history for the originating connection and model.

The existing settings and session keys are reused. The previous active profile, its per-base model preferences and matching tab credential migrate on first save. Keys are memory-only unless **Keep key for this browser tab** is checked separately for a connection. Session credentials are bound to its ID, provider and base URL. Reload restores profiles, roles and cached model lists, then refreshes catalogs for connections with keys. Opening the picker refreshes catalogs older than five minutes. Disconnect removes the key while preserving the profile.

Use HTTPS or local HTTP for custom endpoints. Bare hosts default to `/v1`. Rev9 defaults to `https://api.rev9.top/v1`. Auto format uses Messages for Claude IDs and Chat Completions for other models. Choose an explicit format if the gateway always uses one protocol. The hosted relay is available only for the built-in destinations.

For local development, the app also supports `VITE_ANTHROPIC_API_KEY` in `.env.local`. Vite exposes this variable in the client bundle. Use the in-app key field for hosted builds.

## Source layout

`src/main.tsx` loads the styles and mounts the app. The modules under `src/` are organized by responsibility.

| Directory | Responsibility |
| --- | --- |
| `store/` | Zustand state, chat switching, browser persistence and storage types |
| `agent/` | Task loop, tool definitions and execution, prompt construction and context summaries |
| `providers/` | Connection settings, model discovery, API requests and streaming responses |
| `sandbox/` | Isolated worker, browser runtime and simulated shell |
| `workspace/` | Starter files, path validation, file operations, import validation and ZIP export |
| `components/` | App and chat views, provider settings, model pickers and shared controls |

Provider presets and the optional relay remain under `server/`. Keep `workerProgram` self-contained because the runner serializes it into a fresh worker. To check a source change, run `npm run check` followed by `npm run build`.

## Completion checks

After edits in Code mode, Studio holds the final answer while it checks the saved files. Autopilot also runs these checks before accepting its named goal checks. The isolated preview loads the selected HTML page, the default entry and changed pages, with a limit of three distinct pages. Startup checks listen for errors through 1.2 seconds after load. They cannot confirm layout, animations or later interactions. Use **Preview → Terminal → Fix with agent** to draft a repair request for an error you encounter.

Studio credits explicitly tested files from successful dependency-backed Node, unittest and pytest jobs on the same saved revision. It runs up to eight remaining discovered JavaScript and Python test files in the offline sandbox. If there are more targets, the result is unverified. For standalone scripts in Code mode, a successful sandbox run on the latest saved files can supply execution evidence. Ask and Plan stay read-only.

Failures go back to the model as diagnostic data within the execution retry and task budgets. Identical consecutive failures stop the repair loop. When checks cannot pass, Studio withholds the success reply and keeps the saved work available for review. Agents can use `editFile` for a unique literal replacement without rewriting a large file.

## Autopilot

Select **Autopilot** beside Code, Ask and Plan, describe a goal and send it. The agent updates the task list as it plans, edits and runs checks. Only goal checks that actually pass against the current workspace can verify the run. A failed check stays open until it passes on rerun. If the same failure repeats, the agent is asked to change approach. The third occurrence pauses the run for review.

Code and Autopilot continue automatically by default. After 18 tool rounds, or sooner when context is tight, Studio condenses older actions locally and retains the goal, recent tool calls with their results, and current workspace. This checkpoint uses no extra model call. Repeating the same actions and results without edits triggers a warning on the second cycle and a pause on the third. Review the saved work before choosing **Resume**.

Open **Run limits** in the mode menu or **Settings** on the Autopilot panel. Turn off **Continue automatically after each checkpoint** for a hard round limit. Ask and Plan always use a hard round limit. Token and estimated spending limits apply across checkpoints and resumes. Code and Autopilot pause when the next request would exceed a limit or the connection goes idle. Adjust the limit if needed, then select **Resume**. Settings edited on a paused Autopilot run apply to that run only. The default token budget is 2 million and can be raised manually to 20 million. Fallback requests count as rounds. The app reserves an estimate before each request and reconciles against reported usage. Exact counts depend on the provider's tokenizer and usage reporting. The provider may report more than the estimate after a request has already run.

Autopilot can edit saved files and run isolated code without routine prompts. File deletion and Wikipedia searches need separate consent unless you enable the relevant setting before starting. An unsaved editor conflict always needs review, and each new model connection still asks for sharing consent.

The app stores a starting checkpoint before edits. **Pause** interrupts the active stream or sandbox run. **Resume** uses the saved goal, check history, remaining budgets and current files. A reload leaves the run paused and may require reconnecting memory-only keys. **Stop** ends the run and keeps its changes available for review or revert. Read the summary for changed files, test results, open problems and accounted tokens. IndexedDB and browser storage must be available to resume across reloads.

### Autopilot subagents

Set **Concurrent subagents** in Autopilot settings to Off or a maximum of one, two, or three. In **Connections → Routing**, choose a connection and model for each role, or inherit the main coder model. Connections share one consent flow and the configured fallback order. A subagent waits before retrying a rate-limited final route once.

Autopilot handles small or dependent tasks directly. For independent work, it can send several `spawnAgent(role, task, files, model?)` calls together. Assign exact paths, including test dependencies and any new files the agent should create. Explorer and reviewer can inspect assigned files. Tester can also run Python or JavaScript on its private snapshot. Coder can propose edits and deletions. A code run's generated files stay inside its sandbox. Subagents return a short report and have no delegation tool.

Use **Agents** to see live steps, estimated token usage, and reports. A coder's proposed edits stay private until the main agent merges them. Merge refuses paths with conflicting saved changes or unsaved drafts. Autopilot reruns checks against the merged project before it can verify the goal. All agents share the same round, token, time, and estimated spending limits. **Pause** or **Stop** applies to the whole team. Completed merges survive a pause. Unmerged proposals are discarded when the run ends or the page reloads.

## Agent web access

Open **Response preferences → Web access settings**. Leave **Search provider** on Tavily and enter a [Tavily API key](https://docs.tavily.com/documentation/api-reference/endpoint/search), or select a model from a connected OpenAI, xAI or compatible custom account. The search model can differ from the coding model. It must support the Responses API with the built-in `web_search` tool and structured URL citations. Custom endpoints must allow browser requests. Official OpenAI and xAI connections can use **Use workspace relay** on the VPS.

The model search design is inspired by [ChatLuna LLM Web Search](https://github.com/CookSleep/chatluna-llm-web-search). R9 runs the search directly through your chosen connection. No Koishi service is required. Search sends only public keywords from the current request with a short search instruction. Provider search charges and search model usage are billed separately and excluded from the task estimate and spend limit. R9 never silently switches providers. Uncited answers are rejected. Sources appear under **Web sources** and are available to the agent for inline links and follow-up page reads.

Search asks once per task unless you opt into automatic search. Changing the provider resets that choice. Search selection persists across reloads. Keys entered in Web access clear on reload. Model credentials follow the saved connection settings. Reads ask separately per origin, including redirects. The browser execution sandbox stays offline.

**Private VPS.** Owner sign-in authorizes the public web relay when no separate token is configured. If you set `REV9_WEB_RELAY_TOKEN`, enter it in Web access for Tavily and page reads. The internal reader still requires its token.

**Run both tools locally or on Weeny.** Set `REV9_WEB_RELAY_TOKEN` in the Node server environment to a random value of at least 24 characters, restart the app, then enter the same value in **Self-hosted relay access token**. A Vite server bound to loopback can use `REV9_WEB_ALLOW_LOCAL=1 npm run dev -- --host 127.0.0.1` for development instead. The direct Node routes use the app's exact browser origin. On Weeny set `REV9_TERMINAL_ORIGIN` to the app's actual HTTPS origin and start the existing Node server. A static-only build has no web relay.

**Hosted Sites.** Tavily search uses Sites sign-in. Page reading requires a private HTTP tunnel bound as `WEB_READER` (`CUSTOMER_HTTP_WEB_READER` at runtime) to the Node server running `server/terminal/server.mjs`. Put the same `REV9_WEB_RELAY_TOKEN` in the Site's server secrets and the Node environment. The hosted reader invokes `/internal/web/read` with that token. The hosted app reports an unavailable reader until the binding and secret are configured.

The relay can read a named URL or bare domain without a Tavily key. Bare domains use HTTPS. It caps each hop at 10 seconds and pages at 512 KB, extracts up to 12,000 characters, and allows at most three redirects. It makes anonymous GET requests to public standard HTTP(S) ports, validates every DNS answer, and connects directly to a vetted IP while preserving the TLS hostname. It rejects private, special-use and cloud metadata addresses. The reader uses the initial response text and flags common JavaScript loading screens. Pages requiring login, JavaScript rendering, non-text formats, or unsupported encodings may be unavailable. The relay enforces 20 requests per authenticated client and 120 per server instance per minute, with up to eight concurrent requests. Tab tasks have their own 12-request cap. Web results are untrusted reference data and cannot grant tool permissions.

## PDF and PowerPoint attachments

Ask the agent for a PDF or editable PowerPoint deck. For example, request “Create a PDF in Hindi with a sample table and numbered pages” or “Create an Ocean theme PowerPoint with a chart and presenter notes.” Files appear under the reply with **Preview**, **Download**, and **Revise**. Preview follows the export's pagination. Revisions use the selected spec and create a new attachment. The original remains available in the chat.

The agent uses structured `createPdf(spec)` and `createSlides(spec)` calls. The app validates the content and renders it directly in the browser. PNG and JPEG images are accepted from saved workspace paths. No code execution or remote image URLs are required. Layout wraps long text, continues overflowing tables with repeated headers, and adds linked sources from the task's web research. PDFs embed regular and bold Noto Sans and Noto Sans Devanagari, which cover Hindi, Latin, Greek, and Cyrillic text. The app reports unsupported glyphs so the agent can revise the document. Slides offer Paper, Midnight, and Ocean themes with editable tables, bar or line charts, and speaker notes.

The export libraries load on demand. `pdf-lib` 1.17.1 writes the PDF, `@pdf-lib/fontkit` 1.1.1 shapes and embeds the fonts, and `regenerator-runtime` 0.14.1 supports fontkit's Indic shaper. `pptxgenjs` 4.0.1 writes native PowerPoint objects and chart worksheets. The bundled Noto fonts are covered by their [SIL Open Font License](public/artifact-fonts/OFL.txt).

## Compact a long chat

Send `/compact` on its own or choose **+ → Compact context** when the agent is idle. This sends the unsummarized chat and previous notes to your configured summarizer. Expand **Context compacted** in the transcript to review the notes. The next request uses those notes plus new messages. The full transcript and workspace files stay available. Very long messages may be excerpted, so restate any critical detail missing from the notes.

Code, Ask, Plan and Autopilot also summarize older turns automatically when the estimated chat size reaches 60% of the model input window. The current goal stays in the request. For models with no published limit, Rev9 uses 32,768 tokens as a working estimate. Long tool outputs are shortened oldest first when space is tight. Summary calls use normal provider consent, tokens and usage billing. Compaction cannot increase the provider's limit or reset a task budget.

Rev9 removes repeated identical reads from requests. If a provider rejects the context before streaming text, Rev9 retries once with the goal, latest exchange and reduced output allowance. Use `searchCode` for bounded, numbered excerpts with definitions first.

Use **+ → Project memory** for project decisions and conventions that should survive chat switches and compaction. Review any replacement proposed by an agent. Notes live in this browser's project storage and are included in prompts to approved models. Keep secrets out of notes.

After a full successful run of discovered tests, open **Checkpoints** in the same chat to review and restore the last passing snapshot. A failed run leaves the previous passing snapshot intact.

## Usage estimates and prices

Rev9 supports a combined context window of up to 1,000,000 tokens and up to 128,000 output tokens per coding or chat response. Input, including tool data and chat history, uses space in that window. Smaller model limits, remaining task budgets and timeouts still apply. Refresh the model list to load provider limits. The default total budget for new tasks is 2,000,000 tokens across all calls. Existing saved budgets are preserved. Adjust **Total tokens** in Autopilot settings if needed.

After a task finishes, expand **Task estimate** under the reply for a token and cost breakdown by provider. The row stays hidden while that task is running, paused or being continued. Open **Workspace → ⋯ → Usage estimates** to see totals for the current project. Planning, context summaries, fallback attempts, and model calls made during coding are included. Older usage without recorded provider attribution appears separately.

Open **Connections → Pricing** on a connection to see catalog rates or enter manual USD rates per million input and output tokens. A request fee is optional. Rev9 uses compatible catalog pricing when supplied and saves the applied estimate with each task. An unpriced request is marked separately from any known dollar subtotal.

The server uses the public CostPerToken price file by default. Optionally set `COSTPERTOKEN_API_KEY` for the authenticated API. If that request fails, the server tries the public file. The Weeny server also accepts a private `costpertoken-key` file under `WEENY_DATA_DIR`. Never put the key in a Vite client variable. The server requests only the CostPerToken price table, caches it for an hour and returns model identifiers and USD rates through `/api/usage/prices`. Static-only hosting needs a backend for this endpoint.

Rev9 uses the provider catalog first, including dollar-prefixed per-token prices, then manual rates, then CostPerToken. Custom gateways can match model IDs, canonical keys and OpenRouter aliases with unambiguous rates. Use **Refresh CostPerToken** in Pricing to check access and enter a manual rate if the gateway uses an alias. New estimates use separate input and output rates per million tokens. Previously unpriced groups can show an estimate at current rates for the same connection and model. Stored charges stay unchanged. Mixed groups keep their known charges and flag the unpriced portion.

Set an optional **Estimated spending limit (USD)** in **Run limits**. Code and Autopilot check each model attempt, cap output to fit the remaining estimate, and pause when a price is missing or there is too little budget for the next request. A zero-dollar cap permits explicitly free models. The cap applies to the task and carries through pauses and resumes. Provider-reported tokens replace reservations when available, and interrupted requests can retain reserved estimates. Provider billing may differ because of tokenization, caching, reasoning, tier pricing, and fees.

## System instructions

The shared `systemInstructions` in `src/agent/prompts.ts` apply to every task across providers. Code can modify files and run checks. Ask and Plan stay read-only. The internal history summary has a separate prompt. The simulated shell cannot run npm, so run `npm run check` and `npm run build` in a local checkout to verify changes to Rev9 Studio.

## Workspace panel

The **Workspace** button opens the tool panel beside the chat on wide screens and fills the workspace on narrow screens. Open a file in **Files** to show the editor. **Editor** appears when the project has files, **Preview** when a saved HTML page is available, and **Terminal** is always available. Code execution opens **Terminal → Output** automatically. The same tab contains the separate Weeny shell.

Use Left and Right or Home and End to move between workspace tabs. Press Escape from the panel controls to close the panel. In the connected Linux shell, Shift+Escape returns focus to its controls. Open the workspace menu for checkpoint history and storage details.

## Python packages

Python runs and Python tests include NumPy 2.0.2, pandas 2.2.3, Matplotlib 3.8.4, and Pillow 10.2.0 (`import PIL`), plus their pinned dependencies. Import them directly in Python. Matplotlib uses the Agg backend so plots can be saved to workspace files.

Both builds embed the restricted Pyodide lock in the app and emit hashed Python binaries in `dist/client/assets/`. Deploy the entire `dist/client/` directory together. The browser fetches the binaries from the same origin and verifies their SHA-256 hashes before starting the isolated worker. The worker has up to 120 seconds to initialize Python, load packages and prepare files. The 30-second execution limit begins when that setup finishes. Python code runs with network access disabled and the package set is fixed. See [wheel provenance](vendor/pyodide/README.md).

## Tests

In Code and Autopilot, the agent can use `runCode` with a saved path and `test: true` to run a discovered test. Use `compileOnly: true` instead for a syntax check of a Python file or a JavaScript async script without executing it. This does not resolve dependencies, build a project, or count as a behavioral test.

Open **Workspace → Tests** to discover saved Python unittest files and JavaScript test files. Select **Run** beside a file or **Run all** to run the listed files in order. Expand **Output** to inspect each result. Runs use a snapshot of the saved project, and the panel marks results when the saved workspace changes. The terminal also records test output.

- Python discovery matches `test*.py`, `*_test.py`, and files that import unittest and reference `TestCase`. It collects tests with Python's standard library even when the file has no main guard.
- JavaScript discovery matches test and spec names such as `math.test.js`, `math.spec.mjs`, and `test.cjs`, plus JavaScript files under `__tests__`. The browser runner supports standalone assertions, synchronous and asynchronous `test` and `it` callbacks, `describe`, local modules, and a subset of `node:test` and `node:assert/strict`. Node APIs, external packages, and circular ES module imports require a separate runtime.
- **Fix with agent** opens a Code-mode draft with the failed test path, diagnostic output, and the arguments for rerunning the same harness. Review the draft, then send it. The provider consent flow still applies.

## Edit workspace files

Select **Workspace → Editor** or open a text file under **Files**. Select more files to open tabs. Switch to **Chat** and back without losing drafts. CodeMirror 6 loads on demand with syntax highlighting for Python, JavaScript, TypeScript, JSX, TSX, JSON, Markdown, HTML, CSS, YAML and shell scripts. Other text opens as plain text. Binary files remain download-only.

- **Ctrl/Cmd+F** opens Find and Replace for the active file. Use **Replace** or **Replace all** and press **Esc** to close the panel.
- **Ctrl/Cmd+S** or **Save** saves the active tab. An orange dot marks unsaved edits. Closing an edited tab offers Save, Discard edits and Cancel. Save drafts before refreshing or leaving the page.
- The editor download button saves the current draft subject to credential filtering. The agent, file references, sandbox, and project ZIP use saved files.
- If an agent proposes a different version of an edited file, compare the line diff. **Keep my edits** preserves your unsaved draft and blocks further agent changes to that path for this task. **Use agent version** saves the agent version and replaces the draft. Deleting an edited file also requires explicit approval.
- Clean tabs refresh automatically. If importing, reverting or accepting a sandbox file changes the saved version underneath a draft, saving prompts you to review the newer version first.

To try a conflict, edit src/main.py, leave it unsaved and switch to Chat. In Code mode, ask the agent to change src/main.py using writeFile. Select **Keep my edits**, return to the editor and save.

## Project skills

Open **Skills** from the sidebar or the composer’s **+** menu. Review a guide and choose **Use in chat**, or start a message with its command. For example, try `/web-design Design a mobile-first bakery homepage`, `/app-builder Build a habit tracker` or `/daily-plan Organize my week`. Explicit commands take priority over the optional automatic matching of up to three built-in guides.

Use **New skill** to write a reusable guide. Models with tool calling can use `listSkills`, `useSkill` and `createSkill`. Try `/skill-builder Create a weekly review skill that groups completed work, blockers and next steps`. Review the text before saving. Each project stores up to 40 custom skills in IndexedDB. Approved models may receive these guides. Skills contain plain text and grant no additional permissions.

The built-in guides were written for Rev9 with inspiration from [UI/UX Skills](https://github.com/drkvenom786/ui-ux-skills), [Vercel Agent Skills](https://github.com/vercel-labs/agent-skills), [Anthropic Skills](https://github.com/anthropics/skills) and [Superpowers](https://github.com/obra/superpowers).

## Web preview

Preview bundles Three.js 0.180.0 for offline ES modules. Use `import * as THREE from 'three'` and `import { OrbitControls } from 'three/addons/controls/OrbitControls.js'` in a module script. The supported add-ons are listed in `src/preview/threeSources.ts`. Common jsDelivr, unpkg and esm.sh module imports resolve to the bundled version. Remote assets are blocked. WebGL rendering requires WebGL2 in the browser.

Open **Workspace → Preview** to render a saved HTML entry. The preview resolves linked workspace stylesheets, scripts, relative JavaScript module imports and common local image and font assets. It runs directly in the browser. Framework build steps, bare package imports and external resources are outside the preview's scope.

Use the toolbar to interact with the page, select an element or edit plain text. **Save text** updates the matching HTML source and keeps surrounding markup. Save any unsaved draft in the editor first. For nested markup, dynamically rendered elements or styling changes, describe the edit and choose **Send to chat**. Review the drafted request and send it through the normal agent flow.

Use **Expand preview** for the full work area, **Fullscreen preview** for just the page or **Pop out preview** to work in a separate window. **Dock preview** returns to the panel. Allow pop-ups for Studio if your browser blocks the window. A detached preview stays live on other tabs of the workspace panel. Switching chats or projects closes its window. Moving between windows or changing saved files restarts the page, so game state can reset.

Drag the divider on wide screens, or focus it and use the arrow keys. Double-click or press Enter to reset. **Viewport size** offers Fit, Desktop, Tablet, Mobile and custom dimensions of 160–4096 CSS pixels per side. It scales the display while keeping the selected layout dimensions.

**Download screenshot** saves a local PNG of the preview viewport. It reconstructs the page from HTML and canvas pixels inside the sandbox. Videos, cross-origin images, dynamic styles, shadow DOM and some WebGL frames can differ from the live view.

The renderer runs inside an iframe sandbox with an opaque origin. Its content security policy blocks network connections and external resources. An outer frame constrains navigation. The terminal receives bounded console output, uncaught errors, promise rejections and policy warnings. The agent can call `readPreviewConsole` to read the latest captured output. Closing the preview stops execution and leaves those diagnostics available until you open a new preview.

## Weeny Linux terminal

Switch to **Workspace → Terminal → Linux shell / SSH** for a real Bash PTY on a private Weeny deployment of Rev9 Studio. Copy the deployment's HTTPS URL into Linux shell on the existing hosted site to open it in a separate tab. The Weeny copy includes the same workspace editor, browser preview and API relay. Browser files are origin-specific, so use the existing ZIP export and import to move a project between the two sites.

### Deploy to an existing Weeny server

Use a private SSH session on your own server with Node 24, Python 3 on the host for the PTY bridge, Docker with socket access for the Weeny app process, and curl for the health check. Weeny's [Docker setup recipe](https://weeny.cloud/recipes/code-server) covers Docker installation. The provided Dockerfile uses a pinned Node image and installs Python and its virtual environment tools from Debian for work inside the shell.

From the extracted Rev9 Studio source, sign in with the Weeny CLI and deploy to your existing server. These commands do not provision a new server.

```sh
npx --yes weeny-cloud@0.19.2 login
npx --yes weeny-cloud@0.19.2 push . rev9-studio-terminal --build "npm ci && npm run build && docker build -t rev9-workspace:2026-12 server/terminal" --health "curl -fsS http://127.0.0.1:3019/health" -- node server/terminal/server.mjs
npx --yes weeny-cloud@0.19.2 ssh "weeny expose rev9-studio-terminal 3019 --private"
```

### Update a private deployment and enable pricing

On the existing Weeny host, run the following from your checkout.

```sh
git switch main && git pull --ff-only origin main && bash server/terminal/deploy-update.sh
```

Enter the CostPerToken key at the hidden prompt or press Enter to keep the existing setting. This uses `weeny env`, rebuilds the app and the workspace image when Docker is available, and checks the server health. Keep the existing owner and origin configuration.

### Background jobs

On your VPS or private Weeny deployment, open **+ → Background jobs**. Select the project directory and saved files, including manifests and any lockfile. Each job copies up to 300 files, 750 KB per file and 2 MB total. The default job runs offline for up to three minutes with Node, npm, Python, TypeScript and Vite.

Open **Code → Run limits** or **Autopilot → Settings** and choose **Builds and tests in this project**. The choice covers both modes from the next task or resume. Existing Autopilot-only approvals stay limited to Autopilot until you choose a shared setting. The setting applies to this project and account in the current browser, including resumed runs. Only enable it for trusted projects. It allows the agent to upload selected files and run project code on your server, including owner-only package installation and Android jobs. Other permissions, such as connecting a provider or running SSH commands, stay separate.

By default, one prompt covers the build and optional log sharing. Leave **Allow retries** checked to reuse approval for the same preset, directory, install option and file paths after edits until the task pauses or ends. Both modes receive status and download details without a second prompt. Logs stay in **Background jobs** unless you choose to share redacted logs. Redaction may miss sensitive data.

The owner can select **Install dependencies before running** or approve a Code or Autopilot request for `runBuild` with `install: true`. The job has eight minutes to install and run the command. Edit the manifest to add packages. Each new job starts empty, so include the install option on every test or build that needs it. The browser sandbox stays offline.

- npm uses `npm ci` with a lockfile or `npm install` without one. Install scripts are disabled. Use **Install dependencies** to check resolution and download the npm lockfile (up to 2 MB).
- Python uses a fresh virtual environment and named PyPI wheels from `requirements.txt`. The pytest preset includes pytest even when it is absent from the manifest. Direct URLs, pip options and source builds are excluded.
- Docker runs with networking disabled. A temporary Unix socket permits HTTPS connections to the approved package hosts. The broker closes these connections before ordinary test and build commands. Use a local Docker daemon on the same host as the terminal server.

#### Android debug builds

On an x86-64 Linux host with Docker and enough RAM for an 8 GB container plus the server, run `bash server/vps/deploy.sh --android` on a standalone VPS or `bash server/terminal/deploy-update.sh --android` on Weeny to build the optional image with JDK 17, Gradle 8.14.3 and Android SDK 36. Run `node server/terminal/check-builds.mjs --android` to smoke-test the images on the host. Omit the flag on both commands for npm and Python only.

Select **Build Android debug APK** on a compatible Gradle project with an `:app` module or an Expo app with package.json and app config. Expo prebuild uses a matching bare template if the native folder is missing. The job uses the installed Gradle version. Only approve trusted projects because Expo plugins and Gradle scripts can contact npm, Google Maven, Maven Central and Gradle plugin hosts during the build. Private repositories, missing SDK components or required install scripts can prevent compilation. Jobs have 20 minutes and must produce one signed debug APK up to 128 MiB. Download it from Background jobs. A debug build may require Metro. Verify app startup and backend connectivity separately.

For a review or patch proposal, choose a built-in provider using the hosted relay and select up to 150 KB of text. This sends one billed request with up to 4,096 output tokens. Its usage appears with the job, separate from interactive task budgets. Read the proposal before applying edits. Interactive agent runs still need an open tab for approvals.

Once a job starts you can close the tab. Reopen Background jobs under the same Studio account to see results or cancel a job. One job runs per account at a time. Up to twelve results are retained in server memory for one hour or until restart. Clear old results to free space.

### Set up private team access

Rev9 uses the signed-in email forwarded by Weeny on a **private** app. From your SSH session on the existing Weeny VM, run the following in the checkout, using your own deployed URL.

```bash
cd ~/R9
git pull --ff-only origin main
bash server/terminal/deploy-team.sh https://your-rev9.onweeny.com
```

The script asks for your existing Weeny sign-in email twice. It sets the route private, sets `REV9_OWNER_EMAIL` and `REV9_TERMINAL_ORIGIN`, and builds from the current checkout. For a fresh deployment, set those two variables with `weeny env rev9-studio-terminal` after the initial private expose. Missing owner configuration blocks the app. Keep the original owner email stable. Changing it transfers access to the original Docker volume and SSH profiles. No first visitor can claim them. The former passphrase file is ignored and left untouched.

1. Open Studio in a fresh tab and choose **Workspace → Terminal → Linux shell / SSH → Start shell**. There is no additional terminal password. Check your projects and confirm that your existing files are present.
2. Grant individual app access with `weeny allow rev9-studio-terminal teammate@example.com`. Invite trusted people to the app only. Never reveal your Weeny credentials, relay token or server keys. Do not grant a server contributor role for app access.
3. Test the invite in a different browser profile. Run two shells, create a different test file in each and confirm the other shell cannot see it. End one session and verify the other stays connected. Guests get an offline, non-root shell and a separate persistent volume. Only the owner can use the registered SSH profiles.
4. The owner can opt members into paid Freestyle use by setting `REV9_FREESTYLE_USERS` to comma-separated invited email addresses with `weeny env`. Each authorized session has its own temporary VM and idle timer. Provider charges remain on the owner's account. Guests should enter their own model keys.

**Trust boundary.** Leave the Node service on loopback behind Weeny's private HTTPS proxy. The proxy must strip client-supplied identity headers and set a single authenticated `X-Weeny-User` on both HTTP and WebSocket requests. Never expose the port directly or use a public route. Processes already running on the host can impersonate the proxy. Use a dedicated host without untrusted local accounts. A missing identity or an identity mismatch fails closed. Keep the terminal origin exact. The separate authenticated internal reader and the health check remain available to the deployment.

**Storage.** The original owner retains existing IndexedDB, settings, session storage and Docker volume names. Other accounts get separate names. Browser workspaces stay on their own device and are not synchronized across devices. Everyone who uses the same browser profile can inspect its underlying local storage. Use separate OS or browser profiles on shared devices. Hosted builds suppress the Vite development key.

### Use the shell

- Each account has one interactive shell at a time, up to four across the deployment. Input, commands, uploads and new sessions are bounded. The browser rechecks Weeny access every 30 seconds while connected. Sessions expire after one hour and idle shells close after 15 minutes. **End terminal session** closes your shell and cancels your commands. Sign out of Weeny separately before leaving a shared computer.
- Docker is required for interactive Linux and **Copy workspace**. The browser editor, approved SSH profiles and Freestyle are independent of Docker. The copy tool imports filtered saved files into a new folder. Remote changes stay in the container volume.
- Networking is off by default. The optional `REV9_TERMINAL_NETWORK=bridge` applies only to the owner's interactive container. The browser sandbox and guest shells stay offline. Individual files are limited to 512 MiB. Monitor aggregate host disk usage separately. Persistent volumes have no aggregate quota here. Docker containers share the host kernel. Keep app invitations limited to trusted teammates.
- **Disconnect** ends the interactive shell. Hiding the terminal keeps it open until disconnect or expiry. The agent uses separate approved SSH commands.

## Freestyle sandbox for Code and Autopilot

This is an optional cloud command runner on the private Weeny relay. It starts no VM until you approve a command. Local Python, JavaScript and preview execution are unchanged. Keep your [Freestyle API key](https://dash.freestyle.sh/) on the server. Never put it in chat, the project, or a Vite variable.

For an existing private deployment, run these commands in Bash on the Weeny host. The hidden prompt saves a key outside the checkout. A server-only `FREESTYLE_API_KEY` environment variable takes precedence over that file.

```bash
(
  set -eu
  cd ~/R9
  git pull --ff-only origin main
  umask 077
  read -rsp 'Freestyle API key: ' key
  printf '\n'
  test -n "$key"
  printf '%s' "$key" > /data/rev9-studio-terminal/freestyle-key
  chmod 600 /data/rev9-studio-terminal/freestyle-key
  unset key
  weeny deploy rev9-studio-terminal --from "$PWD" --build "npm ci && npm run build" -- node server/terminal/server.mjs
)
```

1. Refresh Studio, open **Workspace → Terminal → Linux shell / SSH**, and choose **Attach Freestyle to agent**. No interactive shell is required.
2. In Code or Autopilot, try “Use Freestyle to check that Linux is running with `test "$(uname -s)" = Linux && uname -s`. Send no files.” Review the command and any files before approving. Review output separately before sharing it with the model.
3. Look for **Rev9 temporary sandbox** on the dashboard. The relay requests deletion 60 seconds after the last foreground command finishes, even if you leave the page. Starting another approved command during that minute resets the timer. A quiet foreground check stays active for up to 270 seconds. Background processes and chat activity do not keep the VM alive. Locking the terminal or canceling an active request triggers immediate cleanup. If the relay fails, the VM also has a rolling provider-side expiry. Freestyle processes expiry asynchronously.

One VM is reused per active attachment until idle. Each command runs in a fresh directory. The same VM can still see earlier temporary files during that interval. Switching attachments creates a fresh VM on next use. Changes inside the VM are temporary. Have the agent edit saved workspace files and upload only what each check needs. The relay accepts up to 300 files, 2 MB total and 1 MiB compressed input. It grants no network rules. Use a clean, trusted Linux snapshot with dependencies preinstalled via the optional server setting `REV9_FREESTYLE_SNAPSHOT` for offline builds. The image must include sh, gzip, mktemp, mkdir and base64. No SSH credentials or model keys are required in the VM.

## Connect a system or a website

As the owner, open **+ → Connect SSH server** or **+ → Connect browser tab**. The same controls are under **Workspace → Terminal**. Attach targets before sending a Code or Autopilot task. Attached targets appear above the prompt and are cleared when switching conversations or projects and on reload. Ask, Plan and delegated agents have no remote tools. The local Python and JavaScript sandboxes stay offline.

### Sign in to a VPS for one task

On the private HTTPS deployment, the owner can send a Code or Autopilot request such as “Install opencode on my VPS”. Clear VPS action requests open **Connect SSH server** before the model starts. The main agent can also open it during a task with the argument-free requestSSH tool. You can open it yourself from **+ → Connect SSH server** or **Linux shell / SSH → SSH sign-in for agent**.

1. Enter a public hostname or IP, SSH port and dedicated non-root username. Choose **Check server**. For an existing key profile choose **Use a saved SSH key** instead.
2. Compare the SHA256 fingerprint with the corresponding SSH host key from the VPS provider’s trusted console. For an Ed25519 key on Linux use \`ssh-keygen -E sha256 -lf /etc/ssh/ssh_host_ed25519_key.pub\`. Cancel on any mismatch. The check expires after two minutes.
3. Confirm the match, then enter your password in the dialog only. Use a trusted deployment. The relay receives it over HTTPS and uses it for one SSH authentication against the same IP and host key. Rev9 keeps the connection in memory and does not save the password or put the fields into model requests. For systems requiring keys or MFA, keep those protections and use the existing key profile flow where permitted.
4. Review each command and its output separately. A command can print private data, including your account name or host. Decline sharing sensitive results. This temporary connection is for agent commands, with a fresh shell per command. Detach via the chip above the composer. It closes on task end, stop, pause, logout or after ten minutes idle. Reattach when resuming. A disconnected remote process may continue running.

The relay pins \`ssh2\` at 1.17.0 to verify the host before password authentication and reuse one authenticated transport without writing passwords to a file or passing them through shell arguments. Guest accounts cannot access SSH.

### Register an SSH system

Only the owner can provision or use these targets. Rotate any relay token previously shared with others. The relay needs the OpenSSH client, ssh-keygen and Python 3. The remote machine needs a reachable SSH service with a dedicated, restricted non-root account. Agent commands run under its default shell. Linux, macOS and Windows have different shell commands and service managers.

1. Obtain the server's **public host key** from its trusted console. On Linux, run `cat /etc/ssh/ssh_host_ed25519_key.pub`. Verify the host identity independently. Never send a private key or password to the model.
2. Provision a target on the relay as the account running Studio. For the Weeny app in this guide, replace the example address, account and public key in the following command. Use a separate lowercase alias for each system.

```sh
weeny exec rev9-studio-terminal -- node server/terminal/ssh.mjs \
  /data/rev9-studio-terminal/ssh-servers staging vps.example.org deploy 22 \
  "ssh-ed25519 REPLACE_WITH_VERIFIED_HOST_PUBLIC_KEY"
```

3. Add the single printed **client public key** to the destination account's authorized_keys. Limit its permissions to the work required. The new private key stays in the relay's data directory. No private key upload is needed. Keep the directory outside the release, workspace and web root. An absolute `REV9_SSH_DIR` overrides the default `$WEENY_DATA_DIR/ssh-servers`.
4. Refresh Studio, open **Linux shell / SSH**, select the server and choose **Start shell** to test interactively. Choose **Attach to agent** for model tools. Interactive input and shell history do not go to the model. The agent starts a fresh noninteractive session per command, independent of your current shell directory. No password or automatic sudo prompt is handled.
5. Start with a small task such as “Check the attached machine's OS and available disk space. Make no changes.” For an installation, ask for a preflight, backup and a final health check. Review the target, complete command, files and privilege requirements before approving. To revoke access, remove the client public key from the destination, end running sessions and move its alias directory outside the configured directory. Re-provision with a verified new host key if the server identity changes.

A single command is limited to five minutes and 16 KiB of input. Output is bounded to 64 KiB and the model sees at most 14,000 characters after review. Stop, timeout or logout closes the local SSH process. Check the remote state before retrying because detached processes and completed actions can survive disconnection.

### Share a website

1. Open **Terminal → Browser** on your trusted HTTPS Studio origin. Download and extract the generated extension. It is bound to that origin. In desktop Chrome or Brave, enable Developer mode in Extensions and choose **Load unpacked**. On Firefox, use **about:debugging → This Firefox → Load Temporary Add-on** and select manifest.json. Temporary add-ons must be reloaded after a browser restart.
2. Refresh Studio. Sign in to the site yourself. On its tab, click the extension, return to Studio and click **Attach shared tab**. The extension shares one selected top-level HTTP(S) site for up to 30 minutes. Switching to another origin requires sharing again. Click the extension again in the shared tab or use **Stop sharing** to revoke access. Detaching a composer chip only removes the target from the agent.
3. The agent can inspect page text, click, fill ordinary inputs, select options, scroll and navigate to a path on the same site. Review each action, especially submissions under your signed-in identity. Browser-internal pages, private windows, cross-origin frames, custom widgets, CAPTCHA and sign-in or protected fields may require manual work. The extension has no model-provided JavaScript execution tool.

### Review and verification

Every SSH command and browser interaction requires explicit approval. Inspection reads a bounded snapshot into Studio. Review page content and nonempty SSH output separately before sharing it with your task's providers. Filtering cannot guarantee removal of secrets. Deny any result containing sensitive information. Treat all external content as untrusted. Approved data can appear in replies and conversation history.

For SSH, verify with a separate meaningful command whose nonzero exit indicates failure. For the browser, verify an expected visible string with a fresh inspection. A passing local sandbox test alone cannot verify an external action. These checks verify only the chosen condition. Workspace checkpoints and Revert affect local project files only. They cannot undo actions on a machine or website.

## Workspace storage

Rev9 stores saved workspace files, folders, chats and session context in IndexedDB. Existing workspaces are copied on first open. Rev9 reads the committed copy back before marking the migration verified and removing the unchanged localStorage copy. A failed migration leaves the original in place. Browser preferences and connection settings still use their existing storage. Each project keeps its own files, folders, chats, summaries, token counts, and checkpoint history in IndexedDB.

Open **Workspace → Workspace menu → Workspace storage** to see the most recent saved snapshot size and the browser's estimated site usage and quota. The workspace size measures its serialized content. The site estimate can include other data, such as checkpoints, and varies by browser.

If a save fails, use **Retry save** after freeing space or fixing browser permissions. Rev9 keeps unsaved changes in the open tab. If another tab saved first, download your changes before reloading. When IndexedDB fails to open, **Work temporarily** lets you use the previous workspace if it can be read. Temporary changes need to be downloaded before reloading.

## Projects

**New chat** starts with an empty file tree. Select an earlier chat to return to its saved files, folders and GitHub source. The preview and output reset on each switch. Editor drafts and pending sandbox changes stay in this browser tab. Versions of the same conversation use the same saved files. Skills and usage totals belong to the project.

Older releases stored a single shared file tree. It stays with the chat open at upgrade. If there were chats but none was open, look under **Files → Saved files without a chat**. This section also keeps saved files after a chat is deleted. Open a set and send a message to work on it in a new chat. Earlier per-chat file versions cannot be reconstructed from the shared tree.

Open the named project at the top of the sidebar to switch projects. Choose **New project** to start empty, or **Import project** to review and import files, a folder, or a ZIP into a new project. Use the row buttons to rename, duplicate, or delete a project. Deletion requires confirmation.

On the first open after updating, the existing workspace becomes **Workspace**, with its saved chats, summaries, checkpoints, and any paused Autopilot run. **Duplicate** copies saved files, chats, summaries, and checkpoints. A paused run can be resumed from its original project. Unsaved editor and composer drafts stay with their project in the current tab. Pause or finish an active agent task before switching.

## GitHub branches and pull requests

Open **Projects → Import from GitHub** and enter a GitHub repository and branch. Leave the branch blank to import the default branch. Review the skipped files before importing. The new project tracks the exact imported commit. Import supports up to 500 UTF-8 text files and 8 MiB, within a tree of up to 10,000 entries.

For the GitHub fine-grained token, select the single repository. Grant **Contents** read access for importing or read and write for pushing. Add **Pull requests** read and write only if you want to open a pull request from Rev9. The token is sent directly to GitHub's API and is cleared when its dialog closes.

Save your edits and open **Workspace → Workspace menu → Push to GitHub**. Enter a new branch name and commit message. Review the diff, including any exclusions, then select **Check reviewed files**. This runs discovered sandbox tests against the imported baseline plus eligible changes. Fix failures before pushing. If no tests are found, Rev9 labels the push unverified. Select **Approve and push** or explicitly choose **Push without tests**. Imported projects also have a **+ → Review and push** shortcut. Rev9 creates one commit on a brand-new branch. It rechecks the default branch and rejects existing branch names. The imported branch must still point to the original commit when you approve. Skipped remote files stay in the Git tree. Credentials, binaries, conflicting paths, and GitHub Actions workflow changes are excluded from pushes.

Once the new branch is confirmed, you can enter a pull request title and description and select **Open pull request**. The pull request targets the imported branch.

## Run and export

In **Code** mode, ask the agent to run Python, JavaScript or a simulated shell command. Review results in **Agent activity**. Python runs from a copy of the workspace with its standard library. JavaScript supports async scripts with `workspace.readFile()` and `workspace.listFiles()`. Both run with network access disabled. The simulated shell supports a small set of commands listed by `help`.

The agent asks before deleting files, running shell commands, or sending a Wikipedia search query. Sharing consent is separate for each connection. Workspace files and chat persist in the browser. Expand **Files** to edit files or download a saved file using its row button. The workspace file picker also supports individual downloads. **Download project ZIP** saves the workspace files and folders.

### Chat controls

Expand the activity row above a reply to see elapsed time, tool steps and any public thinking summaries returned by the model. When a provider supplies only private reasoning or encrypted data, Studio shows the activity without exposing that content. The most recent 20 activity histories stay in memory for this tab and are excluded from chat exports and model context.

**Idle timeout** replaces the fixed task deadline, using the same saved seconds setting. Text, thinking, tool calls and increasing output usage reset the timer for the task and its subagents. Empty keepalives do not. Active streams can run beyond that duration. Round, token and spending limits still apply. Pausing stops the timer and resuming starts a new idle interval.

Open **Select effort** in the composer. Drag the slider or use the arrow keys to adjust thinking effort. The reset arrow restores Auto, which uses the provider default. Low, Medium, High and Extra high request increasing effort from supported models. Levels are mapped to provider capabilities and can increase token use and latency. Other models use prompt guidance. **Response preferences** controls answer detail independently. Autopilot keeps its original effort when resumed.

On `router.hostinger.com`, Chat Completions requests for `gpt-6.3-astra` with function tools use `reasoning_effort: "none"`, including on Auto. The chosen effort still guides the prompt. Requests without tools keep their normal effort settings. If another Chat Completions gateway explicitly requests this workaround, Studio retries once with the same functions and endpoint.

Label fenced code blocks with a language such as `js`, `ts`, `python`, or `html` to see syntax highlighting after the response finishes. **Copy** and **Download** use the original code.

Select **Edit** below your message, then **Resend**, or select **Regenerate** below an agent reply. The new version starts from that turn inside the same chat. Use the version arrows below the conversation to switch between transcripts. Each version keeps its own context. Workspace files stay at their current state, and you can use **Review changes** to revert edits separately. Use the pencil or trash button beside a chat and confirm in the dialog to rename or delete it.

### Download files and chat

- Open a project file and choose **Download file**. Use **Select files to download** next to Files or the composer’s **+** button to select several paths and choose **Download ZIP**. The ZIP keeps the paths relative to the workspace.
- Each chat code block has **Copy** and **Download**. Code downloads use the language for the file extension and default to plain text. **Export current chat as Markdown** next to Chats includes only the visible conversation’s user and assistant messages.
- Downloads exclude connection settings and filter all loaded connection keys and the build-time key, common credential patterns and sensitive paths such as .env and private key files. A binary file containing a recognized credential is excluded. Review untrusted content before sharing. Arbitrary secrets embedded in encoded or encrypted data cannot be reliably identified.

### Review sandbox output

Ask the agent in Code mode to run either of these snippets.

~~~python
from pathlib import Path
Path("report.txt").write_text("Generated locally", encoding="utf-8")
~~~

~~~js
workspace.writeFile("out/report.json", JSON.stringify({ ok: true }))
console.log(workspace.readFile("out/report.json"))
~~~

Python captures new and modified regular files under /project. JavaScript can pass a string or Uint8Array to workspace.writeFile. Writes are visible to the running script. Each subsequent run starts from the accepted project. Sandbox deletions, links and outside paths never modify the project.

Open **Review changes** above the conversation. Choose a run, expand a path for a line diff and select files to accept, download as a ZIP or discard. The arrow beside each path downloads that file alone. Downloads leave the review open. Acceptance checks for later workspace edits and asks before replacing them. Pending files stay in memory across chats and disappear on reload. A failed run can leave partial files. Stopped or timed-out workers cannot return results.

Both the worker and host enforce limits. The pending queue holds up to 500 files or 8 MiB of file data. Each workspace record allows 750,000 characters. Binary files use a tagged base64 string within that limit, allowing about 549 KiB per binary file. Downloads and later runs restore the original bytes. Binary files do not have text diffs.

## Import project files

Open **+ → Import files, folders or ZIP** in the composer and choose **Files or ZIPs** or **Folder**. You can also drop a selection onto the chat window. Folders keep their root name. Top-level ZIP files expand directly into the workspace, preserving their internal paths. Folder pickers may omit empty directories. Dropping a folder or importing a ZIP preserves explicit directory entries.

Review new files, folders, conflicts and skipped paths before committing. Existing files stay untouched unless you check **Overwrite** and select **Import & overwrite**. Cancel discards the entire review. Import does not execute files or contact a provider. Only import files you want in the saved workspace, including future exports and agent context.

- Imports support UTF-8 text and standard stored or deflated ZIP entries. Binary files, nested archives, excluded directories (.git and node_modules), unsafe paths and unsupported entries are listed with a reason.
- The batch allows 500 candidate files, 8 MiB of expanded content, 16 MiB of ZIP input, 1,000 new folders and 10,000 scanned entries. The usual 750,000-character limit applies per file. Invalid archives and batch limit failures leave the workspace unchanged.
- To test, import a ZIP with a new file, a modified copy of src/main.py and a binary file. Confirm the skipped reason, select **Import new only**, then check both files in **Files**.

## API adapters and response fixtures

`src/providers/adapters/` contains one adapter for each supported wire format. Both parse JSON and fragmented server-sent events. `tests/fixtures/` records reduced examples from the linked documentation, with unrelated fields removed and identifiers or private text replaced. No production traffic or credentials were recorded. The tests also construct synthetic error, signature, tool and usage sequences and mock the HTTP transport.

| Provider | Protocol and sample coverage |
| --- | --- |
| [OpenAI](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) | Chat Completions delta and stop events, indexed tool calls and optional final usage. Reasoning token details are part of the total. |
| [Anthropic](https://platform.claude.com/docs/en/build-with-claude/streaming) | Messages start, text, cumulative usage and stop events. Tests add partial tool JSON, thinking signatures and cache counts. |
| [DeepSeek](https://api-docs.deepseek.com/api/create-chat-completion) | Chat Completions tail with usage and DONE. Tests add [reasoning replay](https://api-docs.deepseek.com/guides/thinking_mode) on tool calls. |
| [OpenRouter](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens) | Chat Completions reasoning detail sample with a synthetic final usage event. Handles [in-stream errors](https://openrouter.ai/docs/api/reference/streaming). |
| [Gemini](https://ai.google.dev/gemini-api/docs/openai) | Google OpenAI compatibility endpoint. The [parallel call sample](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/thought-signatures) is wrapped in a completion event. Its signature stays on the first call. Native generateContent is outside the supported formats. |
| Custom and Rev9 | Use the configured protocol. Nonstandard fields or native provider endpoints may require another adapter. |

For a manual check, add two accounts and configure a coder on one and a fallback on the other. Use a controlled test endpoint that responds with 429, confirm the second approval appears before retrying and try denying it. Repeat with 401 to confirm the second connection is never contacted for generation. Reload to check that only opted-in credentials remain.

## Task checkpoints

Each approved task starts with an in-memory snapshot of the current workspace files and folders. On completion, failure or cancellation, the app saves the before and after contents of changed paths and folder changes in IndexedDB. This keeps the last 20 tasks across all chats in each project, including tasks with no changes. Closing the tab during an active task can interrupt recording.

Use **Review changes** beneath a task to inspect its file list and diffs. **Revert** in the task summary targets the remaining changes from that task. The file list also offers per-file reverts. Open **Workspace → Workspace menu → Checkpoint history** to browse earlier tasks. Both show a confirmation and identify any later edits that would be lost. Unrelated files and nonempty folders are preserved. Conflicting file and folder paths block the operation.

If checkpoint storage is unavailable or full, recent checkpoints stay available in the open tab. Free space and use **Retry** before reloading. If the workspace itself cannot be saved, use **Download ZIP** to keep the current files. The ZIP omits checkpoint history.

Run the provider, routing, editor, checkpoint, import, sandbox and export tests with Node 22.15+ or Node 24.

```sh
node --experimental-strip-types --test tests/*.test.mjs
```

## Build

```sh
npm run build
```

The hosted build outputs static assets to `dist/client/` and an optional same-origin relay to `dist/server/`. The relay forwards discovery and generation requests to the fixed provider URLs in `server/providers.mjs`. It streams responses without saving keys or workspace data. Vite exposes the same routes during development.

Run `npm run build:static` for a static-only deployment and serve `dist/client/`. Custom endpoints and static-only builds connect directly and require providers that allow browser requests from the app's origin. Both builds include the Pyodide runtime.

Provider marks are bundled from LobeHub Icons under the MIT license.
