#!/bin/bash
set -eu
output=$1
plugin_root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
expected_sha=09156f43dd2128bd347cbeebe50d9a571d32c64e0cf18d211197946aff7226e0
cache_dir=${AGY_LIBVTERM_CACHE:-${TMPDIR:-/tmp}/agy-libvterm-cache}
cached_archive="$cache_dir/libvterm-0.3.3.tar.gz"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

verify_sha() {
    local digest
    digest=$(shasum -a 256 "$1")
    [[ ${digest%% *} == "$expected_sha" ]]
}

archive="$tmp/libvterm.tar.gz"
if [[ -f "$cached_archive" ]] && verify_sha "$cached_archive"; then
    archive="$cached_archive"
else
    curl -fsSL --retry 3 --connect-timeout 15 --max-time 60 \
        https://www.leonerd.org.uk/code/libvterm/libvterm-0.3.3.tar.gz -o "$archive"
    if ! verify_sha "$archive"; then
        actual=$(shasum -a 256 "$archive")
        printf 'libvterm-0.3.3.tar.gz SHA-256 mismatch: expected %s, got %s\n' \
            "$expected_sha" "${actual%% *}" >&2
        exit 1
    fi
    if mkdir -p "$cache_dir" 2>/dev/null; then
        staged="$cache_dir/libvterm-0.3.3.tar.gz.$$"
        if cp "$archive" "$staged" 2>/dev/null; then
            mv -f "$staged" "$cached_archive" 2>/dev/null || rm -f "$staged"
        fi
    fi
fi

tar -xzf "$archive" -C "$tmp"
src="$tmp/libvterm-0.3.3"
for source in "$src"/src/*.c; do
    name=${source##*/}
    clang -std=c99 -O2 -mmacosx-version-min=13.0 -I"$src/include" -c "$source" -o "$tmp/${name%.c}.o"
done
clang++ -std=c++17 -O2 -mmacosx-version-min=13.0 -I"$src/include" "$plugin_root/macos/copy-notice.cpp" "$tmp"/*.o -o "$output"
