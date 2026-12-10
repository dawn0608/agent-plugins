#!/bin/sh
set -eu
base="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/dawn-plugins/notify"
if [ -r "$base/active" ]; then
    IFS= read -r version < "$base/active"
    case "$version" in ''|*[!0-9.]*) exit 0;; esac
    for binary in "$base/$version/claude-notify" "$base/$version/claude-notify.exe"; do
        if [ -x "$binary" ]; then exec "$binary" "$@"; fi
    done
fi
if mkdir -p "$base" && mkdir "$base/.missing" 2>/dev/null; then
    echo '请运行 claude/install.sh 或 claude/install.ps1 安装通知程序。' >&2
fi
exit 0
