# Rev9 Studio: from coding assistant to autonomous app builder

Rev9 Studio becomes a public product where a customer describes an app and an agent builds, runs, tests and fixes it.
Work continues on the server after the tab is closed, and the finished app gets a live link.

## Where R9 stands today

R9 already has several things that would otherwise need building: multiple AI providers with fallback, planner and coder roles, Autopilot with subagents, spending limits, checkpoints, an editor, web search, documents and GitHub pull requests. These stay.

| What is missing | Why it matters |
| --- | --- |
| Interactive agent runs need an open tab | Long builds stop when the browser closes |
| The agent has no lasting place to run a whole app | It cannot keep a website, server and database running together while it works |
| Startup checks cannot confirm layout or later interactions | Broken buttons and forms can be reported as finished |
| Projects live in one browser | No access from another device, and data can be lost |
| Access is for one owner or a trusted team | Strangers cannot safely use it |
| No publishing | Finished work ends as a download or pull request |

**On matching Claude and ChatGPT:** R9 does not train its own AI. Its reasoning is as strong as the model connected to it. The upgrade improves what surrounds the model: tools, a real computer, testing, memory and persistence. That is also where most of the gap with Emergent lies.

## Who it's for

- **Customers** who want a working app from a description, with or without coding experience.
- **Developers** who want to hand over a task, then review the code and take it to GitHub.
- **The owner**, who runs the service, controls access and limits costs.

## Core features and experience

All three chosen priorities are in the first version. Building full apps gets the most depth. Publishing and the everyday assistant start smaller.

### 1. Build and run full apps
- Each project gets its own private cloud computer, able to install packages and run a website, server and database together.
- The agent writes a short plan, builds, starts the app, reads errors and repairs them.
- It opens the app in a real browser, clicks through the main flows, checks desktop and phone sizes, and saves screenshots as proof.
- It reports "done" only when its checks pass. Otherwise it states what still fails.
- Runs continue with the tab closed. Customers can return, watch, redirect, pause or stop.
- If the same failure keeps repeating, the run pauses and asks for help.

### 2. Publish
- One button puts the app on a public link, separate from the working copy.
- Customers can update it, return to the previous version or take it offline.
- Private settings such as API keys are entered in a separate form and kept out of chat.

### 3. Everyday assistant
- Reads uploaded images, PDFs and spreadsheets, when the connected model supports them.
- Remembers preferences across projects. Customers can view, edit or switch off this memory.
- Existing web search, PDF and slide creation remain.

### 4. Public accounts
- Sign-in with email and password or Google.
- Projects, chats, files and keys are private to each customer and available on any device.
- Limits on running time, active projects and published apps.

### 5. Owner controls
- See customers, usage and sandbox cost; suspend an account or take down a published app.
- Set limits per customer and a monthly cost ceiling for the whole service. New runs stop when it is reached.
- Close sign-ups or make them invite-only.

## User flow

1. A visitor signs up and connects an AI provider with their own key.
2. They describe an app. The agent asks only questions that would change the result, then shows a short plan.
3. After approval, the build starts. A live preview, progress and test results appear beside the chat.
4. They can leave. On return, they see the working app, screenshots, a summary and any open problems.
5. They request changes in chat. Every version can be restored.
6. They publish to a live link, push to GitHub or download the code.

The agent asks before publishing, deleting a project, exceeding a spending limit, or touching an outside server or website. Routine commands inside the project's private computer no longer need approval.

## UI/UX feel

- R9's current look and layout stay recognizable: chat on one side, workspace on the other.
- The live app preview becomes the main focus. Code, terminal and logs are one click away.
- Progress reads as plain steps such as "Testing sign-up", with technical detail available on expansion.
- A new customer sees one prompt box. Routing, pricing and advanced limits move into settings.
- Starting a build, checking progress and publishing work well on a phone.

## Implementation phases

### Phase 1: MVP, built now
- Public accounts, private online projects and owner controls
- Background agent with a private cloud computer per project
- Full-app building with live preview, browser testing and automatic repair
- One-click publishing to a provided web address, with update, rollback and take-down
- Image, PDF and spreadsheet reading, plus memory across projects
- One-click copy of existing browser projects into an account

### Phase 2: Stronger product
- Custom domains for published apps
- Paid plans and included AI credits, so customers do not need their own key
- Image generation and voice
- Two-way GitHub sync
- Ready-made connections for payments, email and sign-in inside generated apps

### Phase 3: Scale
- Team workspaces with shared projects and roles
- Parallel agents working on larger projects
- Scheduled tasks and automatic repair of published apps
- Mobile app builds for customers
- A quality scoreboard comparing models on real build tasks

## Assumptions

**Worth challenging**
- **Cloud for customers, VPS for the owner.** Both were chosen. Customer code runs only in the paid cloud, because ordinary containers on a shared VPS are not a safe barrier between strangers. The VPS hosts R9 itself and can run the owner's own projects.
- **Customers bring their own AI keys.** The owner's keys are never used for customers, so the owner does not pay for their AI use. This makes sign-up harder for beginners until Phase 2.
- **Keys must be stored for background work.** Today they stay in the browser. Customers will be asked to allow encrypted storage on the server. Those who decline can still build, but only with the tab open. Keys are never placed inside the project's computer.
- **The owner pays for cloud computers and published apps.** Freestyle is the chosen service because R9 already supports it. It currently lists a free tier, then plans from $50 per month with usage-based charges. Published apps add to this cost.
- **The first version is free to customers.** It launches invite-only until real costs are known.

**Other choices**
- Starting limits per customer: one active build, three projects and one published app. The owner can change these.
- Idle project computers sleep and wake on return. Published apps may also sleep and take a moment to wake.
- JavaScript and TypeScript web apps are supported best at first, with Python servers also supported.
- Published apps use a provided address. High-traffic hosting is not promised.
- Public accounts replace the owner-key login on the public site. Private single-owner installation remains available.
- Sign-in uses the owner's own Clerk account, since R9 runs on the owner's server.
- Existing browser projects are not moved or deleted automatically.
- Connecting to a customer's own servers or browser tabs stays owner-only in this phase.
- Basic abuse controls are included: usage limits, suspension and take-down. Terms of service and a privacy policy must be supplied by the owner before opening sign-ups to everyone.
- The owner will need to provide access to a Freestyle account and a Clerk account. Keys are collected securely during the build, never in chat.
