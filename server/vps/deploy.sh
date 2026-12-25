#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
echo 'Updating the classic owner-key edition. For hosted Rev9 Studio, use bash install.sh --cf.'
exec bash frontend/server/vps/deploy.sh "$@"
