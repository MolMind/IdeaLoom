#!/bin/bash
# Only the release builder needs the SDK. Verify the release asset before
# unpacking it, even when the archive comes from the local build cache.
set -euo pipefail
version=2.11.0
digest=34940e60a4f8a0b1c3bcbb8a6ecc15a0708b55d0b667e9a3bfc732df354bb89e
cache=${IDEALOOM_SPARKLE_CACHE:-"$HOME/Library/Caches/IdeaLoom"}
mkdir -p "$cache" "$1"
file="$cache/Sparkle-$version.tar.xz"
check() { printf '%s  %s\n' "$digest" "$1" | shasum -a 256 -c - >/dev/null; }
if [[ ! -f "$file" ]]; then
  temp=$(mktemp "$cache/download.XXXXXXXX")
  trap 'rm -f "$temp"' EXIT
  curl -fLsS --proto '=https' --proto-redir '=https' --retry 2 \
    "https://github.com/sparkle-project/Sparkle/releases/download/$version/Sparkle-$version.tar.xz" -o "$temp"
  check "$temp"
  mv "$temp" "$file"
fi
check "$file"
tar xf "$file" -C "$1"
