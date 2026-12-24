#!/usr/bin/env bash
# Update an existing private deployment without changing its owner or origin.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
app=rev9-studio-terminal
if [[ ${1:-} == --android ]]; then
  docker info >/dev/null 2>&1 || { echo 'Android builds require local Docker.' >&2; exit 1; }
fi
read -rsp 'CostPerToken API key (Enter to keep the current setting): ' pricekey
printf '\n'
if [[ -n $pricekey ]]; then
  [[ $pricekey =~ ^cpt_[[:alnum:]_-]{16,}$ ]] || { echo 'Invalid key format.' >&2; exit 1; }
  if ! weeny env "$app" COSTPERTOKEN_API_KEY="$pricekey" >/dev/null 2>&1; then
    echo 'Could not set the pricing key. Check Weeny access and the app name.' >&2
    exit 1
  fi
fi
unset pricekey
build='npm ci --include=dev && npm run build'
if docker info >/dev/null 2>&1; then
  build+=' && docker build -t rev9-workspace:2026-12 server/terminal'
  if [[ ${1:-} == --android ]]; then
    build+=' && docker build -t rev9-android:2026-12 -f server/terminal/Dockerfile.android server/terminal'
  fi
else
  echo 'Docker unavailable. Isolated build jobs and the Linux shell require Docker.' >&2
fi
weeny deploy "$app" --from "$PWD" --build "$build" --health 'curl -fsS http://127.0.0.1:3019/health' -- node server/terminal/server.mjs
curl -fsS http://127.0.0.1:3019/health
