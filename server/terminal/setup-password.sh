#!/bin/sh
# Run from a private SSH session on the Weeny server to provision the owner passphrase.
set -eu
data="${1:-/data/rev9-studio-terminal}"
[ -d "$data" ] || { printf '%s\n' 'Deploy the Rev9 app first so Weeny creates its data directory.' >&2; exit 1; }
umask 077
if [ ! -s "$data/terminal-password" ]; then
  (set -C; openssl rand -hex 32 > "$data/terminal-password")
fi
chmod 600 "$data/terminal-password"
printf '%s\n' 'Passphrase file ready. Read it only in your private SSH session.'
