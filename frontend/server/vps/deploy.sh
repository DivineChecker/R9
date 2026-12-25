#!/usr/bin/env bash
# Standalone Ubuntu VPS. Run as root from a trusted Git checkout.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
die() { echo "$*" >&2; exit 1; }
root=/opt/rev9
config=/etc/rev9
origin=''
ip=''
was_ip=''
cf=''
was_cf=''
was_origin=''
android=no
while (( $# )); do
  if [[ $1 != --android && ( $ip || $origin || $cf ) ]]; then die 'Select one deployment mode.'; fi
  case "$1" in
    --android) android=yes ;;
    --cf)
      cf=quick
      if (( $# > 1 )) && [[ $2 != --* ]]; then
        shift
        cf=named
        origin=$(bash server/vps/cloudflare.sh hostname "$1")
      fi
      ;;
    --ip)
      ip=auto
      if (( $# > 1 )) && [[ $2 != --* ]]; then shift; ip=$1; fi
      ;;
    --origin) shift; origin=${1:?Expected an HTTPS origin} ;;
    --tunnel) origin=http://localhost:3019 ;;
    *) die "Usage: bash server/vps/deploy.sh [--android] [--cf [HOSTNAME] | --ip [IPV4] | --origin https://studio.example.com | --tunnel]" ;;
  esac
  shift
done
[[ $EUID == 0 ]] || die 'Run this installer as root.'
if [[ -f $root/current/vps.env ]]; then
  was_cf=$(sed -n 's/^REV9_CF_MODE=//p' "$root/current/vps.env")
  was_origin=$(sed -n 's/^REV9_TERMINAL_ORIGIN=//p' "$root/current/vps.env")
  was_ip=$(sed -n 's/^REV9_MANAGED_IP=//p' "$root/current/vps.env")
fi
if [[ ! $origin && ! $ip && ! $cf ]]; then
  ip=$was_ip
  cf=$was_cf
  origin=$was_origin
fi
# Fail closed until cloudflared publishes the exact hostname.
if [[ $cf == quick ]]; then origin=https://pending.invalid; fi
origin=${origin:-http://localhost:3019}
[[ $origin == http://localhost:3019 || $origin =~ ^https://[a-z0-9.-]+(:[1-9][0-9]{0,4})?$ ]] || die 'Use --tunnel or a lowercase HTTPS origin without a path.'
[[ -d /run/systemd/system ]] || die 'This installer needs systemd on the VPS.'
[[ ! -e $root/current || -L $root/current ]] || die 'Existing /opt/rev9/current is not a Rev9 release link.'
if [[ ! -f $config/owner-key ]]; then
  ! id rev9 >/dev/null 2>&1 || die 'The account rev9 already exists. Check it before installing.'
  ! systemctl cat rev9.service >/dev/null 2>&1 || die 'An existing rev9.service is already installed.'
  if ss -H -lnt 'sport = :3019' | grep -q .; then die 'Port 3019 is already in use.'; fi
fi

packages=()
command -v docker >/dev/null || packages+=(docker.io)
command -v python3 >/dev/null || packages+=(python3)
command -v curl >/dev/null || packages+=(curl)
command -v openssl >/dev/null || packages+=(openssl)
command -v ssh >/dev/null || packages+=(openssh-client)
if (( ${#packages[@]} )); then
  apt-get update
  apt-get install -y "${packages[@]}"
  command -v docker >/dev/null || apt-get install -y docker-cli
fi
if [[ $ip ]]; then
  ip=$(bash server/vps/ip-https.sh address "$ip")
  origin="https://$ip"
  echo "Configuring direct access at $origin. Allow inbound TCP 80 and 443."
fi
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT
docker info >/dev/null 2>&1 || systemctl enable --now docker
docker info >/dev/null
getent group docker >/dev/null || die 'Expected a local Docker installation with a docker group.'
install -d -m 0700 "$config"
install -d -m 0755 "$root"
if [[ ! -e $config/owner-key ]]; then
  (umask 077; openssl rand -hex 32 > "$config/owner-key")
fi
key=$(<"$config/owner-key")
[[ $key =~ ^[0-9a-f]{64}$ ]] || die 'Check /etc/rev9/owner-key. Expected 64 hex digits.'
hash=$(printf %s "$key" | sha256sum | cut -d' ' -f1)
unset key
id rev9 >/dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/rev9 --shell /usr/sbin/nologin rev9
install -d -m 0700 -o rev9 -g rev9 /var/lib/rev9
if [[ $cf ]]; then bash server/vps/cloudflare.sh prepare "$cf" "$origin" "$was_origin"; fi
if [[ $ip ]]; then bash server/vps/ip-https.sh prepare "$ip"; fi
docker build -t rev9-workspace:2026-12 server/terminal

# Build only committed sources, in an isolated container without the Docker socket.
# Ship the same Node binary to the host so systemd needs no global npm or nvm.
repo=$(git rev-parse --show-toplevel)
revision=$(git -C "$repo" rev-parse --verify HEAD)
release=$(mktemp -d "$root/release.XXXXXXXX")
chown rev9:rev9 "$release"
git -C "$repo" show "$revision:deploy/frontend.lock.txt" > "$release/yarn.lock"
chown rev9:rev9 "$release/yarn.lock"
bash server/vps/archive-frontend.sh "$revision" | docker run --rm -i --user "$(id -u rev9):$(id -g rev9)" \
  -e HOME=/tmp --mount "type=bind,source=$release,target=/build" -w /build \
  rev9-workspace:2026-12 sh -ec '
    tar -xf -
    test -s package.json && test -s yarn.lock || { echo "Frontend archive is missing package.json or yarn.lock." >&2; exit 1; }
    yarn install --frozen-lockfile --non-interactive --network-timeout 600000
    yarn build:classic
    cp /usr/local/bin/node ./node
  '
chown -R root:root "$release"
chmod 0755 "$release"
test -s "$release/dist/client/index.html"
runuser -u rev9 -- "$release/node" --version
runuser -u rev9 -G docker -- docker info >/dev/null || die 'The service user cannot reach the local Docker daemon.'
(umask 077; printf 'REV9_TERMINAL_ORIGIN=%s\nREV9_OWNER_KEY_HASH=%s\nREV9_MANAGED_IP=%s\nREV9_CF_MODE=%s\n' "$origin" "$hash" "$ip" "$cf" > "$release/vps.env")
previous=$(readlink -f "$root/current" || true)
install -m 0644 server/vps/rev9.service /etc/systemd/system/rev9.service
systemctl daemon-reload
systemctl enable rev9.service
activate() {
  local target
  target=$(sed -n 's/^REV9_TERMINAL_ORIGIN=//p' "$1/vps.env")
  if [[ $target == https://pending.invalid && -s /run/rev9-cloudflare/quick.env ]]; then
    target=$(sed -n 's/^REV9_QUICK_ORIGIN=//p' /run/rev9-cloudflare/quick.env)
  fi
  ln -s "$1" "$root/.next-$$"
  mv -Tf "$root/.next-$$" "$root/current"
  systemctl restart rev9.service || return 1
  for _ in {1..20}; do
    if curl -fsS --max-time 2 -H "Host: ${target#*://}" http://127.0.0.1:3019/ 2>/dev/null | grep -q '/auth/login'; then return 0; fi
    sleep 1
  done
  return 1
}
if ! activate "$release"; then
  journalctl -u rev9.service -n 20 --no-pager || true
  if [[ $previous == "$root"/release.* && -d $previous ]]; then
    echo 'Restoring the previous release.'
    activate "$previous" || die 'Check journalctl -u rev9.service.'
  fi
  die 'Studio did not pass the login check.'
fi
if [[ $was_cf && ! $cf ]]; then bash server/vps/cloudflare.sh stop; fi
if [[ $ip ]]; then
  bash server/vps/ip-https.sh start "$ip"
elif [[ $was_ip ]]; then
  bash server/vps/ip-https.sh stop
fi
if [[ $cf ]]; then
  bash server/vps/cloudflare.sh start "$cf" "$was_cf" "$origin" "$was_origin"
  origin=$(bash server/vps/cloudflare.sh url)
fi
echo "Studio is ready at $origin. Read the login key privately with: cat /etc/rev9/owner-key"
if [[ $origin == http://localhost:3019 ]]; then
  echo 'On your computer run: ssh -N -L 127.0.0.1:3019:127.0.0.1:3019 root@YOUR_VPS_IP'
elif [[ ! $ip && ! $cf ]]; then
  echo 'Forward this HTTPS origin to 127.0.0.1:3019, preserving Host and WebSocket upgrades.'
fi
if [[ $android == yes ]]; then
  [[ $(uname -m) == x86_64 ]] || die 'Studio is running. Android requires x86-64.'
  echo 'Studio is running. Building the optional Android image.'
  docker build -t rev9-android:2026-12 -f server/terminal/Dockerfile.android server/terminal || die 'Android image failed. Studio is still running.'
fi
