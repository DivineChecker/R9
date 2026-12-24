#!/usr/bin/env bash
# A separate connector, independent of any existing cloudflared installation.
set +x
set -euo pipefail
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT
image=cloudflare/cloudflared:latest
token_file=/etc/rev9/cloudflare-token
runtime=/run/rev9-cloudflare
env_file=/opt/rev9/current/vps.env
unit=rev9-cloudflare.service
fail() { echo "$*" >&2; exit 1; }

hostname_pattern='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
quick_pattern='https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com([[:space:]|]|$)'
quick_url() {
  local line
  while IFS= read -r line; do
    if [[ $line =~ $quick_pattern ]]; then
      printf '%s\n' "${BASH_REMATCH[0]%%[[:space:]|]}"
      return 0
    fi
  done
  return 1
}
mode() { sed -n 's/^REV9_CF_MODE=//p' "$env_file"; }
url() {
  case $(mode) in
    quick) sed -n 's/^REV9_QUICK_ORIGIN=//p' "$runtime/quick.env" ;;
    named) sed -n 's/^REV9_TERMINAL_ORIGIN=//p' "$env_file" ;;
    *) fail 'This release does not manage a Cloudflare Tunnel.' ;;
  esac
}
case ${1:-} in
  hostname)
    host=${2#https://}
    [[ ${#host} -le 253 && $host =~ $hostname_pattern && $host != *.trycloudflare.com ]] || fail 'Use --cf alone or --cf studio.example.com for your named tunnel.'
    echo "https://$host"
    ;;
  parse) quick_url ;;
  url) url ;;
  prepare)
    docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"
    if [[ $2 == named && ( ! -s $token_file || $3 != "$4" ) ]]; then
      echo "Use a dedicated Cloudflare Tunnel with $3 routed to http://127.0.0.1:3019."
      read -rsp 'Tunnel token only (hidden): ' token
      echo
      [[ $token =~ ^[a-zA-Z0-9_+/=-]{40,4096}$ ]] || fail 'Expected the token only. Do not paste an install command.'
      (umask 077; printf '%s' "$token" > "$token_file.new")
      unset token
      chown 65532:65532 "$token_file.new"
      mv -f "$token_file.new" "$token_file"
    fi
    ;;
  run)
    args=(run --rm --network host --user 65532:65532 --read-only --cap-drop ALL --security-opt no-new-privileges)
    tunnel=(tunnel --no-autoupdate --metrics 127.0.0.1:0)
    case $(mode) in
      named)
        exec docker "${args[@]}" --mount "type=bind,source=$token_file,target=/run/rev9-token,readonly" \
          "$image" "${tunnel[@]}" run --token-file /run/rev9-token
        ;;
      quick)
        # Only trust the first exact trycloudflare hostname printed by this process.
        # Never infer the permitted login or WebSocket origin from incoming headers.
        docker "${args[@]}" "$image" "${tunnel[@]}" --url http://127.0.0.1:3019 2>&1 | {
          if ! origin=$(quick_url); then fail 'No Quick Tunnel URL received. Check outbound DNS, HTTPS and port 7844.'; fi
          printf 'REV9_QUICK_ORIGIN=%s\n' "$origin" > "$runtime/quick.tmp"
          mv "$runtime/quick.tmp" "$runtime/quick.env"
          echo "Rev9 Quick Tunnel $origin"
          systemctl --no-block try-restart rev9.service
          cat
        }
        ;;
      *) fail 'Unknown tunnel mode.' ;;
    esac
    ;;
  start)
    install -m 0644 "$(dirname "$0")/$unit" "/etc/systemd/system/$unit"
    systemctl daemon-reload
    systemctl enable "$unit"
    # Keep the random URL across ordinary app upgrades.
    if [[ $2 == "$3" && $4 == "$5" ]]; then systemctl start "$unit"
    else systemctl restart "$unit"; fi
    for _ in {1..45}; do
      if origin=$(url 2>/dev/null) && [[ $origin ]] &&
        curl -fsS --max-time 4 "$origin/" 2>/dev/null | grep -Fq 'action="/auth/login"'; then
        echo "Verified Studio login at $origin"
        exit 0
      fi
      sleep 1
    done
    fail 'Could not verify the public login. Check journalctl -u rev9-cloudflare -n 30, the hostname route, Cloudflare Access and outbound port 7844.'
    ;;
  stop)
    if [[ -f /etc/systemd/system/$unit ]]; then systemctl disable --now "$unit"; fi
    ;;
  *) fail 'Run deploy.sh --cf or cloudflare.sh url.' ;;
esac
