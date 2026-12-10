#!/bin/bash
# Release builds replace this token with their immutable tag.
set -eu
main() {
    local version='@TAG@' base archive expected actual machine
    [[ $(uname -s) == Darwin ]] || { echo '需要 macOS。' >&2; return 1; }
    case $(uname -m) in arm64) machine=arm64 ;; x86_64) machine=x64 ;; *) echo '不支持的 Mac 架构。' >&2; return 1 ;; esac
    archive="agy-footer-macos-$machine.tar.gz"
    base="https://github.com/dawn0608/agent-plugins/releases/download/antigravity-footer-$version"
    tmp=$(mktemp -d)
    trap 'rm -rf -- "$tmp"' EXIT
    if [[ ${1:-} == --offline ]]; then
        cp -- "${2:?指定离线包目录}/$archive" "${2}/$archive.sha256" "$tmp/"
    else
        curl -fsSL --retry 3 "$base/$archive" -o "$tmp/$archive"
        curl -fsSL --retry 3 "$base/$archive.sha256" -o "$tmp/$archive.sha256"
    fi
    read -r expected _ < "$tmp/$archive.sha256"
    actual=$(shasum -a 256 "$tmp/$archive")
    [[ ${actual%% *} == "$expected" ]] || { echo '安装包 SHA-256 校验失败。' >&2; return 1; }
    mkdir "$tmp/pkg"
    tar -xzf "$tmp/$archive" -C "$tmp/pkg"
    [[ $(cat "$tmp/pkg/VERSION") == "$version" ]] || { echo '安装包版本不匹配。' >&2; return 1; }
    "$tmp/pkg/agy-render" --install "$tmp/pkg"
    rm -rf -- "$tmp"
    trap - EXIT
}
main "$@"
