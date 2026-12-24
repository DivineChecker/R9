#!/usr/bin/env bash
# Installs or updates Rev9 Studio on a Debian or Ubuntu VPS. Run it again to update.
#   curl -fsSL https://raw.githubusercontent.com/DivineChecker/R9/main/install.sh | sudo bash -s -- studio.example.com
# Options: --port 3020 (serve plain HTTP on this local port, for a proxy you already run)  --settings (enter the keys again)
set -euo pipefail
repo=${REV9_REPO:-https://github.com/DivineChecker/R9}
branch=${REV9_BRANCH:-main}
root=/opt/rev9-studio
config=/etc/rev9-studio
die() { echo "Error: $*" >&2; exit 1; }
say() { printf '\n== %s\n' "$*"; }

main() {
  local domain='' port='' settings=no
  while (( $# )); do
    case $1 in
      --port) shift; port=${1:-} ;;
      --settings) settings=yes ;;
      -*) die "Unknown option $1" ;;
      *) domain=${1#https://}; domain=${domain%/} ;;
    esac
    shift
  done
  [[ $EUID == 0 ]] || die 'Run this as root, for example with sudo.'
  install -d -m 0700 "$config"
  install -d -m 0755 "$root"
  [[ -f $root/compose.env ]] && load_saved
  domain=${domain:-${SAVED_DOMAIN:-}}
  port=${port:-${SAVED_PORT:-}}
  [[ $domain =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || die 'Give the lowercase domain for the studio, for example: install.sh studio.example.com'
  [[ -z $port || $port =~ ^[1-9][0-9]{1,4}$ ]] || die '--port needs a number.'
  check_machine "$port"
  need_docker
  collect_settings "$settings"
  fetch_source
  build_and_start "$domain" "$port"
  check_site "$domain" "$port"
}

load_saved() {
  SAVED_DOMAIN=$(sed -n 's/^DOMAIN=//p' "$root/compose.env")
  SAVED_PORT=$(sed -n 's/^PORT=//p' "$root/compose.env")
  OLD_TAG=$(sed -n 's/^TAG=//p' "$root/compose.env")
}

check_machine() {
  if [[ $(uname -m) == x86_64 ]] && ! grep -qw avx /proc/cpuinfo; then die 'This processor lacks AVX, which MongoDB 7 needs. Pick another VPS type.'; fi
  (( $(awk '/MemTotal|SwapTotal/ {s += $2} END {print s}' /proc/meminfo) > 3500000 )) || die 'At least 4 GB of memory and swap together is needed.'
  (( $(df -Pk "$root" | awk 'NR == 2 {print $4}') > 12000000 )) || die 'At least 12 GB of free disk space is needed.'
  if [[ -z $1 && -z ${OLD_TAG:-} ]]; then
    for p in 80 443; do
      if [[ -n $(ss -H -lnt "sport = :$p") ]]; then
        die "Port $p is already in use. Stop that service, or keep it as your HTTPS proxy: add --port 3020 and forward the domain to 127.0.0.1:3020."
      fi
    done
  fi
}

need_docker() {
  local missing=()
  for tool in git curl openssl; do command -v "$tool" >/dev/null || missing+=("$tool"); done
  if (( ${#missing[@]} )); then apt-get update -qq; apt-get install -y -qq "${missing[@]}"; fi
  if ! command -v docker >/dev/null; then
    say 'Installing Docker'
    curl -fsSL https://get.docker.com -o "$root/get-docker.sh"
    sh "$root/get-docker.sh"
  fi
  docker info >/dev/null 2>&1 || systemctl enable --now docker
  docker compose version >/dev/null 2>&1 || apt-get install -y -qq docker-compose-plugin || apt-get install -y -qq docker-compose-v2 || die 'Install the Docker Compose plugin, then run this again.'
}

ask() { # name, question, pattern, hidden, optional
  local value
  while true; do
    if [[ $4 == yes ]]; then read -rsp "$2: " value </dev/tty; echo >/dev/tty; else read -rp "$2: " value </dev/tty; fi
    value=${value//[[:space:]]/}
    if [[ $value =~ $3 || ( -z $value && $5 == yes ) ]]; then printf -v "$1" %s "$value"; return; fi
    echo 'That does not look right. Try again.' >/dev/tty
  done
}

collect_settings() {
  local file=$config/app.env publishable secret owner freestyle encryption status
  [[ $1 == yes || ! -f $file ]] || return 0
  [[ -r /dev/tty ]] || die 'The first install asks for your keys, so run it in a terminal.'
  say 'Keys (stored only on this server; typing is hidden for secrets)'
  echo 'Create an application at https://dashboard.clerk.com with email, password and Google sign-in, then open its API keys.'
  while true; do
    ask publishable 'Clerk publishable key' '^pk_(live|test)_[A-Za-z0-9+/=_-]+$' no no
    ask secret 'Clerk secret key' '^sk_(live|test)_[A-Za-z0-9]+$' yes no
    [[ ${publishable:3:4} == "${secret:3:4}" ]] || { echo 'One key is live and the other is test. Use a matching pair.'; continue; }
    status=$(printf 'header = "Authorization: Bearer %s"\n' "$secret" | curl -s -o /dev/null -w '%{http_code}' -K - https://api.clerk.com/v1/jwks || true)
    [[ $status == 200 ]] && break
    echo "Clerk did not accept the secret key (HTTP $status)."
  done
  if [[ $publishable == pk_test_* ]]; then echo 'These are development keys: fine for trying out, but use live keys before inviting customers.'; fi
  ask owner 'Your email address (this account becomes the owner)' '^[^@]+@[^@]+\.[^@]+$' no no
  ask freestyle 'Freestyle API key for customer projects (Enter to skip)' '^[A-Za-z0-9_.:-]{8,}$' yes yes
  encryption=$(sed -n 's/^APP_ENCRYPTION_KEY=//p' "$file" 2>/dev/null || true)
  encryption=${encryption:-$(openssl rand -base64 32 | tr '+/' '-_')}
  (umask 077; printf '%s\n' "CLERK_PUBLISHABLE_KEY=$publishable" "CLERK_SECRET_KEY=$secret" "OWNER_EMAIL=$owner" "FREESTYLE_API_KEY=$freestyle" "APP_ENCRYPTION_KEY=$encryption" > "$file.new")
  mv -f "$file.new" "$file"
}

fetch_source() {
  local here=''
  [[ -n ${BASH_SOURCE[0]:-} && -f ${BASH_SOURCE[0]} ]] && here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  rm -rf "$root/source.new"
  if [[ -n $here && -f $here/deploy/compose.yml ]]; then
    install -d "$root/source.new"
    tar -C "$here" --exclude=node_modules --exclude=.git --exclude='.env' -cf - install.sh deploy backend frontend | tar -C "$root/source.new" -xf -
  else
    say "Downloading $repo"
    git clone -q --depth 1 --branch "$branch" "$repo" "$root/source.new"
  fi
  [[ -f $root/source.new/deploy/compose.yml ]] || die "$repo ($branch) does not contain this version of Rev9 Studio yet. Push it there first, or set REV9_REPO."
}

compose() { docker compose --env-file "$root/compose.env" -f "$1/deploy/compose.yml" "${@:2}"; }

build_and_start() {
  local tag password http https address
  tag=$(date -u +%Y%m%d%H%M%S)
  say 'Building (5 to 15 minutes the first time)'
  for part in web api; do DOCKER_BUILDKIT=1 docker build --target "$part" -t "rev9-studio-$part:$tag" -f "$root/source.new/deploy/Dockerfile" "$root/source.new"; done
  password=$(sed -n 's/^MONGO_PASSWORD=//p' "$root/compose.env" 2>/dev/null || true)
  password=${password:-$(openssl rand -hex 24)}
  if [[ -n $2 ]]; then address=:80; http=127.0.0.1:$2; https=127.0.0.1:$(( $2 + 1 )); else address=$1; http=80; https=443; fi
  if [[ -f $root/compose.env ]]; then cp -p "$root/compose.env" "$root/compose.env.old"; fi
  (umask 077; printf '%s\n' "TAG=$tag" "DOMAIN=$1" "PORT=$2" "SITE_ADDRESS=$address" "HTTP_BIND=$http" "HTTPS_BIND=$https" "MONGO_PASSWORD=$password" > "$root/compose.env")
  say 'Starting'
  if ! compose "$root/source.new" up -d --wait --wait-timeout 240; then
    compose "$root/source.new" logs --tail 40 api || true
    if [[ -n ${OLD_TAG:-} && -d $root/source ]]; then
      say 'The new version did not start. Going back to the previous one.'
      mv -f "$root/compose.env.old" "$root/compose.env"
      compose "$root/source" up -d --wait --wait-timeout 240 || true
    fi
    die 'Rev9 Studio did not start. The messages above say why.'
  fi
  rm -rf "$root/source"
  mv "$root/source.new" "$root/source"
  for part in web api; do
    docker images "rev9-studio-$part" --format '{{.Repository}}:{{.Tag}}' | grep -vE ":($tag|${OLD_TAG:-$tag})$" | xargs -r docker rmi >/dev/null 2>&1 || true
  done
}

check_site() {
  local url="https://$1/api/health" to=(--resolve "$1:443:127.0.0.1")
  if [[ -n $2 ]]; then url="http://127.0.0.1:$2/api/health"; to=(); fi
  for _ in {1..30}; do
    if curl -fsS -m 5 "${to[@]}" "$url" >/dev/null 2>&1; then
      say "Rev9 Studio is running at https://$1"
      if [[ -n $2 ]]; then echo "Forward https://$1 to 127.0.0.1:$2 in your proxy, with streaming on."; fi
      echo "Sign up with your owner email. Keep a private copy of $config/app.env: without its encryption key, saved AI keys cannot be read."
      return
    fi
    sleep 3
  done
  echo "Rev9 Studio is running, but https://$1 has no certificate yet. Point the domain's DNS at this server and allow ports 80 and 443; the certificate then arrives by itself."
  echo "Check with: docker compose -p rev9-studio logs web"
}

main "$@"
