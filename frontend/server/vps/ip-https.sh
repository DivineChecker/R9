#!/usr/bin/env bash
# Manage only the Rev9 HTTPS listener and its own Certbot account.
set -euo pipefail
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT
base=/etc/rev9/ip-https
certbot=certbot/certbot:latest
nginx=nginx:stable-alpine
name=rev9-ip-https
fail() { echo "$*" >&2; exit 1; }

address() {
  python3 - "$1" <<'PY'
import ipaddress, json, subprocess, sys

def public(value):
    ip = ipaddress.IPv4Address(value)
    return ip.is_global and not ip.is_multicast and not ip.is_reserved

try:
    selected = sys.argv[1]
    if selected == 'auto':
        links = json.loads(subprocess.check_output(['ip', '-j', '-4', 'addr', 'show', 'up']))
        addresses = {a['local'] for link in links for a in link.get('addr_info', []) if public(a['local'])}
        if len(addresses) != 1:
            sys.exit('Specify the public address explicitly with --ip YOUR_VPS_IPV4.')
        selected = addresses.pop()
    if not public(selected):
        raise ValueError
    print(selected)
except ValueError:
    sys.exit('Use a public IPv4 address for --ip.')
PY
}

client() {
  docker run --rm --network host --mount "type=bind,source=$base/certs,target=/etc/letsencrypt" "$certbot" "$@"
}

owned() {
  [[ $(docker inspect --format '{{index .Config.Labels "rev9.role"}}' "$name" 2>/dev/null || true) == ip-https ]]
}

case ${1:-} in
  address) address "${2:-auto}" ;;
  prepare)
    ip=$(address "$2")
    if docker container inspect "$name" >/dev/null 2>&1 && ! owned; then
      fail "A different container already uses $name."
    fi
    if [[ -n $(ss -H -lnt 'sport = :80') ]]; then
      fail 'TCP 80 is in use. Keep the existing server running and configure its HTTPS proxy with --origin instead.'
    fi
    if ! owned && [[ -n $(ss -H -lnt 'sport = :443') ]]; then
      fail 'TCP 443 is in use. Use the existing HTTPS proxy with --origin instead.'
    fi
    install -d -m 0700 "$base" "$base/certs"
    docker image inspect "$nginx" >/dev/null 2>&1 || docker pull "$nginx"
    docker image inspect "$certbot" >/dev/null 2>&1 || docker pull "$certbot"
    if [[ ! -d $base/certs/accounts ]]; then
      echo "Let's Encrypt will publish the VPS IP in certificate transparency logs."
      read -rp "Accept the Let's Encrypt subscriber agreement (https://letsencrypt.org/repository/)? [y/N] " answer
      [[ $answer == y || $answer == Y ]] || fail 'Certificate setup canceled.'
    fi
    client certonly --standalone --non-interactive --agree-tos --register-unsafely-without-email \
      --preferred-profile shortlived --ip-address "$ip" --cert-name "rev9-$ip" --keep-until-expiring
    test -s "$base/certs/live/rev9-$ip/fullchain.pem"
    sed "s/@IP@/$ip/g" "$(dirname "$0")/ip-nginx.conf" > "$base/pending.conf"
    docker run --rm --network none -v "$base/certs:/etc/letsencrypt:ro" \
      -v "$base/pending.conf:/etc/nginx/nginx.conf:ro" "$nginx" nginx -t
    ;;
  start)
    ip=$(address "$2")
    if ! owned || ! cmp -s "$base/pending.conf" "$base/nginx.conf"; then
      if owned; then docker rm -f "$name" >/dev/null; fi
      mv "$base/pending.conf" "$base/nginx.conf"
      docker run -d --name "$name" --label rev9.role=ip-https --restart unless-stopped \
        --network host -v "$base/certs:/etc/letsencrypt:ro" \
        -v "$base/nginx.conf:/etc/nginx/nginx.conf:ro" "$nginx"
    else
      docker start "$name" >/dev/null
      docker exec "$name" nginx -s reload
    fi
    printf '%s\n' "$ip" > "$base/address"
    install -m 0644 "$(dirname "$0")"/rev9-cert.{service,timer} /etc/systemd/system/
    systemctl daemon-reload
    systemctl enable --now rev9-cert.timer
    for _ in {1..15}; do
      if curl -fsS --noproxy '*' --max-time 3 --connect-to "$ip:443:127.0.0.1:443" "https://$ip/" 2>/dev/null | grep -q '/auth/login'; then
        echo "Verified HTTPS login at https://$ip/"
        exit 0
      fi
      sleep 1
    done
    docker logs --tail 15 "$name"
    fail 'HTTPS login check failed. Check the IP, certificate and proxy before signing in.'
    ;;
  renew)
    ip=$(address "$(<"$base/address")")
    client renew --cert-name "rev9-$ip" --non-interactive
    owned && docker exec "$name" nginx -s reload
    ;;
  stop)
    if [[ -f /etc/systemd/system/rev9-cert.timer ]]; then systemctl disable --now rev9-cert.timer; fi
    if owned; then docker rm -f "$name" >/dev/null; fi
    ;;
  *) fail 'Use deploy.sh --ip to set up direct HTTPS.' ;;
esac
