#!/bin/bash
set -eu
root="$HOME/.gemini/antigravity-cli/footer-status"
[[ -r "$root/active-renderer" ]] || { echo '请先安装 agy-footer v1.1.0 或更新版本。' >&2; exit 1; }
IFS= read -r renderer < "$root/active-renderer"
if [[ ${1:-} == --unlink ]]; then exec "$renderer" --unlink; fi
repo=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
exec "$renderer" --link "$repo"
