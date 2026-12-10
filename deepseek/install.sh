#!/bin/bash
set -eu
main() {
    local ref=main offline='' here='' block=deepseek prev='' arg runtime
    local file=${BASH_SOURCE[0]:-}
    for arg in "$@"; do
        case "$prev" in --ref) ref=$arg;; --offline) offline=$arg;; esac
        prev=$arg
    done
    case "$ref" in ''|-*|*[!a-zA-Z0-9._/-]*) echo 'Invalid Git ref' >&2; return 2;; esac
    if [[ -n "$offline" && -f "$offline/$block/manage.mjs" ]]; then
        here=$(cd -- "$offline/$block" && pwd -P)
    elif [[ -n "$file" && -f "$file" && $ref == main ]]; then
        here=$(cd -- "$(dirname -- "$file")" && pwd -P)
        [[ -f "$here/manage.mjs" ]] || here=''
    fi
    tmp=$(mktemp -d)
    trap 'rm -rf -- "$tmp"' EXIT
    if [[ -z "$here" ]]; then
        [[ -z "$offline" ]] || { echo 'Offline kit needs the source block.' >&2; exit 1; }
        git clone -q --filter=blob:none --sparse --depth 1 --branch "$ref" https://github.com/dawn0608/agent-plugins.git "$tmp/repo"
        git -C "$tmp/repo" sparse-checkout set "$block"
        here="$tmp/repo/$block"
    fi
    if command -v node >/dev/null; then
        node "$here/manage.mjs" "$@"
    elif command -v bun >/dev/null; then
        bun "$here/manage.mjs" "$@"
    else
        runtime='/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'
        if [[ -x "$runtime" ]]; then ELECTRON_RUN_AS_NODE=1 "$runtime" "$here/manage.mjs" "$@"; else echo '未检测到 DSH 或 Node。'; fi
    fi
    rm -rf -- "$tmp"
    trap - EXIT
}
main "$@"
