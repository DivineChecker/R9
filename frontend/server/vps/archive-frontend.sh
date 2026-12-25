#!/usr/bin/env bash
# Export the committed frontend as the root of a standalone release.
set -euo pipefail
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
revision=$(git -C "$repo" rev-parse --verify "${1:-HEAD}^{commit}")
git -C "$repo" cat-file -e "$revision:frontend/package.json"
# git archive is cwd-sensitive, even when a tree is selected by revision:path.
# Starting at the repository root prevents an empty archive from frontend/.
exec git -C "$repo" archive "$revision:frontend"
