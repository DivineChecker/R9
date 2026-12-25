#!/usr/bin/env bash
# Test the Quick Tunnel installer with fake Docker and HTTP clients; no services are touched.
set -eo pipefail
cd "$(dirname "$0")/.."
source ./install.sh
set -u
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
log="$scratch/docker.log"
touch "$log"
existing=no
docker() {
  printf '%s\n' "$*" >> "$log"
  case "$1 $2" in
    'container inspect') [[ $existing == yes ]];;
    'image inspect') return 0;;
    'inspect --format') echo 3020;;
    'run -d'|'start rev9-studio-tunnel') return 0;;
    'logs rev9-studio-tunnel') echo 'https://example-rev9.trycloudflare.com';;
    *) return 1;;
  esac
}
curl() { echo '{"ok":true,"edition":"hosted","release":"fixture"}'; }
sleep() { :; }
check_site localhost 3020 quick >/dev/null
result=$(quick_tunnel 3020)
[[ $result == *'https://example-rev9.trycloudflare.com'* ]]
grep -Fq -- '--url http://127.0.0.1:3020' "$log"
grep -Fq -- '--name rev9-studio-tunnel' "$log"
existing=yes
: > "$log"
quick_tunnel 3020 >/dev/null
grep -q 'start rev9-studio-tunnel' "$log"
! grep -q 'run -d' "$log"
echo 'Hosted tunnel health, launch and reuse passed.'
