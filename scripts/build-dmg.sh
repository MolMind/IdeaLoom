#!/bin/bash
# Pass an existing .app to repackage a verified build without recompiling it.
set -euo pipefail
cd "$(dirname "$0")/.."
dest=${IDEALOOM_NATIVE_DEST:-native/release}
if [[ $# -eq 0 ]]; then
  npm run build:native
fi
app=${1:-"$dest/IdeaLoom.app"}
[[ "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" == cn.molmind.idealoom.desktop ]]
codesign --verify --deep --strict "$app"
archs=" $(lipo -archs "$app/Contents/MacOS/IdeaLoom") "
[[ "$archs" == *" arm64 "* && "$archs" == *" x86_64 "* ]]
mkdir -p "$dest"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
file=IdeaLoom-macOS-preview.dmg

# Use an isolated, pinned toolchain for distribution only.
python3 -m venv "$stage/env"
"$stage/env/bin/python" -m pip --disable-pip-version-check install -q --only-binary=:all: \
  --require-hashes -r scripts/dmg-requirements.txt
swift scripts/dmg-background.swift "$stage"
"$stage/env/bin/dmgbuild" --no-hidpi -s scripts/dmg-settings.py \
  -D "app=$app" -D "background=$stage/art.tiff" IdeaLoom "$stage/$file"
if [[ "${IDEALOOM_SIGN_IDENTITY:--}" != - ]]; then
  codesign --sign "$IDEALOOM_SIGN_IDENTITY" --timestamp "$stage/$file"
fi
hdiutil verify -quiet "$stage/$file"
mkdir "$stage/check"
hdiutil attach -readonly -nobrowse -quiet -mountpoint "$stage/check" "$stage/$file"
trap 'hdiutil detach -quiet "$stage/check" && rm -rf "$stage"' EXIT
codesign --verify --deep --strict "$stage/check/IdeaLoom.app"
cmp "$app/Contents/MacOS/IdeaLoom" "$stage/check/IdeaLoom.app/Contents/MacOS/IdeaLoom"
[[ "$(readlink "$stage/check/Applications")" == /Applications ]]
test -s "$stage/check/.DS_Store"
cmp "$stage/art.tiff" "$stage/check/.background.tiff"
hdiutil detach -quiet "$stage/check"
trap 'rm -rf "$stage"' EXIT
mv "$stage/$file" "$dest/$file"
(cd "$dest" && shasum -a 256 "$file" > "$file.sha256")
echo "$dest/$file"
