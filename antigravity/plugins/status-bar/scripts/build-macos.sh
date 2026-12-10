#!/bin/bash
set -eu
output=$1
plugin_root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
archive="$tmp/libvterm.tar.gz"
curl -fsSL --retry 3 https://www.leonerd.org.uk/code/libvterm/libvterm-0.3.3.tar.gz -o "$archive"
digest=$(shasum -a 256 "$archive")
[[ ${digest%% *} == 09156f43dd2128bd347cbeebe50d9a571d32c64e0cf18d211197946aff7226e0 ]]
tar -xzf "$archive" -C "$tmp"
src="$tmp/libvterm-0.3.3"
for source in "$src"/src/*.c; do
    name=${source##*/}
    clang -std=c99 -O2 -mmacosx-version-min=13.0 -I"$src/include" -c "$source" -o "$tmp/${name%.c}.o"
done
clang++ -std=c++17 -O2 -mmacosx-version-min=13.0 -I"$src/include" "$plugin_root/macos/copy-notice.cpp" "$tmp"/*.o -o "$output"
