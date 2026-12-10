#!/bin/bash
set -eu
main() {
    local ref=main offline='' here='' block=claude prev='' arg runtime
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
        git -C "$tmp/repo" sparse-checkout set "$block" .claude-plugin
        here="$tmp/repo/$block"
    fi
    if command -v node >/dev/null; then
        node "$here/manage.mjs" "$@"
    elif command -v bun >/dev/null; then
        bun "$here/manage.mjs" "$@"
    else
        if ! command -v claude >/dev/null; then echo 'claude missing: skipped.'; return; fi
        case "$(uname -m)" in arm64) arch=arm64;; x86_64) arch=x64;; *) exit 1;; esac
        local name="claude-notify-macos-$arch.tar.gz"
        for asset in "$name" "$name.sha256"; do
            if [[ -n "$offline" ]]; then cp -- "$offline/$asset" "$tmp/$asset"
            else curl -fsSL --retry 3 "https://github.com/dawn0608/agent-plugins/releases/download/claude-notify-v0.1.1/$asset" -o "$tmp/$asset"; fi
        done
        (cd "$tmp" && shasum -a 256 -c "$name.sha256" && tar -xzf "$name")
        BUN_BE_BUN=1 "$tmp/claude-notify" "$here/manage.mjs" "$@"
    fi
    rm -rf -- "$tmp"
    trap - EXIT
}
main "$@"
