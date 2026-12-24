#!/usr/bin/env bash
# Run over SSH on the Weeny host for an existing Rev9 deployment.
set -euo pipefail
cd "$(dirname "$0")/../.."
app=rev9-studio-terminal
origin=${1:-}
if [[ ! $origin =~ ^https://[a-z0-9-]+\.onweeny\.com$ ]]; then
  echo "Usage: bash server/terminal/deploy-team.sh https://YOUR-APP.onweeny.com" >&2
  exit 1
fi
printf '%s\n' 'The owner retains the original workspace, SSH profiles and Freestyle access.'
read -rp "Your own Weeny sign-in email: " owner
node --input-type=module -e '
  import { email } from "./server/terminal/identity.mjs"
  if (!email(process.argv[1])) { console.error("Invalid Weeny email."); process.exit(1) }
' -- "$owner"
read -rp "Re-enter your email to confirm ownership: " again
[[ $owner = "$again" ]] || { echo "Emails did not match." >&2; exit 1; }

build='npm ci && npm run build'
if docker info >/dev/null 2>&1; then
  build+=' && docker build -t rev9-workspace:2026-12 server/terminal'
else
  echo 'Docker unavailable. The interactive Linux shell and workspace copy require Docker.' >&2
fi
weeny expose "$app" 3019 --private
weeny env "$app" REV9_OWNER_EMAIL="$owner" REV9_TERMINAL_ORIGIN="$origin"
weeny deploy "$app" --from "$PWD" --build "$build" --health 'curl -fsS http://127.0.0.1:3019/health' -- node server/terminal/server.mjs
