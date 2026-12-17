#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
IDEALOOM_SIGN_IDENTITY=${IDEALOOM_SIGN_IDENTITY:--}
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
app="$stage/IdeaLoom.app"
dest=${IDEALOOM_NATIVE_DEST:-native/release}
flags=()
feed=${IDEALOOM_UPDATE_FEED:-}
key=${IDEALOOM_UPDATE_PUBLIC_KEY:-}
if [[ -n "$feed$key" ]]; then
  node --input-type=module - "$feed" "$key" "$IDEALOOM_SIGN_IDENTITY" <<'JS'
const [url,key,identity]=process.argv.slice(2);
const feed=new URL(url);
if(feed.protocol!=='https:' || feed.username || feed.password || feed.hash || feed.search ||
   !feed.pathname.endsWith('/appcast.xml') || Buffer.from(key,'base64').length!==32 ||
   Buffer.from(key,'base64').toString('base64')!==key) throw Error('Invalid Sparkle URL or public key');
if(identity==='-' && !(feed.hostname.endsWith('.invalid') && process.env.IDEALOOM_NATIVE_DEST))
  throw Error('Use a Developer ID signature for live updates');
JS
  bash scripts/sparkle-sdk.sh "$stage/sdk"
  flags=(-F "$stage/sdk" -framework Sparkle -Xlinker -rpath -Xlinker @executable_path/../Frameworks)
fi
mkdir -p "$app/Contents/"{MacOS,Helpers,Resources} "$dest"
# Rebuild the helper when switching between standalone and bundled Web builds.
npm run build:connect
ditto -x -k connect/release/idealoom-connect-mac.zip "$stage/connect"
helper="$app/Contents/Helpers/Adapter.app"
mv "$stage/connect/IdeaLoom Connect.app" "$helper"
plutil -remove CFBundleURLTypes "$helper/Contents/Info.plist"
plutil -replace CFBundleIdentifier -string cn.molmind.idealoom.desktop.adapter "$helper/Contents/Info.plist"
swift scripts/native-icons.swift "$app/Contents/Resources"
iconutil -c icns "$stage/AppIcon.iconset" -o "$app/Contents/Resources/AppIcon.icns"
node --input-type=module -e "import {readingVocabulary} from './resources/canvas-reading-layout.js';process.stdout.write(JSON.stringify(readingVocabulary()))" > "$app/Contents/Resources/reading-vocabulary.json"
node scripts/native-adapters.mjs "$helper/Contents/Resources" "$app/Contents/Resources/plugin-versions.json"
cp scripts/package-files.mjs native/legacy-deepseek.json native/topic-actions.mjs native/maintenance.mjs native/plugin-versions.mjs "$app/Contents/Resources/"
node --input-type=module > "$app/Contents/Resources/setup-prompts.json" <<'JS'
import {setLanguage} from './resources/i18n.js';
import {harnessGuides, harnessQuickStartURL, genericConnectionPrompt} from './resources/connection-prompts.js';
import {connectionGuidePrompt} from './resources/harness-connect-flow.js';
const prompts = {};
for (const lang of ['zh', 'en']) {
  setLanguage(lang, {persist:false});
  const url = harnessQuickStartURL('https://molmind.cn/ideaLoom/');
  prompts[lang] = genericConnectionPrompt(url);
  for (const host of harnessGuides) {
    prompts[lang + host.id] = connectionGuidePrompt(host, url);
  }
}
process.stdout.write(JSON.stringify(prompts));
JS
node --input-type=module -e "import {en} from './resources/locale-en.js';process.stdout.write(JSON.stringify(en))" > "$app/Contents/Resources/English.json"
cp native/Info.plist "$app/Contents/"
mkdir -p "$app/Contents/Library/LaunchAgents"
cp native/cn.molmind.idealoom.maintenance.plist "$app/Contents/Library/LaunchAgents/"
if [[ -n "$feed" ]]; then
  plist="$app/Contents/Info.plist"
  plutil -insert SUFeedURL -string "$feed" "$plist"
  plutil -insert SUPublicEDKey -string "$key" "$plist"
  plutil -insert SUEnableAutomaticChecks -bool YES "$plist"
  plutil -insert SUAutomaticallyUpdate -bool YES "$plist"
  mkdir -p "$app/Contents/Frameworks"
  cp "$stage/sdk/LICENSE" "$app/Contents/Resources/Sparkle-LICENSE"
  framework="$app/Contents/Frameworks/Sparkle.framework"
  ditto "$stage/sdk/Sparkle.framework" "$framework"
  base="$framework/Versions/B"
  for part in "$base"/XPCServices/*.xpc "$base/Autoupdate" "$base/Updater.app" "$framework"; do
    codesign --force --options runtime --sign "$IDEALOOM_SIGN_IDENTITY" --preserve-metadata=entitlements "$part"
  done
fi
for arch in arm64 x86_64; do
  swiftc -swift-version 5 -target "$arch-apple-macos13.0" -O -whole-module-optimization native/*.swift ${flags[@]+"${flags[@]}"} -o "$stage/$arch"
done
lipo -create "$stage/arm64" "$stage/x86_64" -output "$app/Contents/MacOS/IdeaLoom"
for bundle in "$helper" "$app"; do
  if [[ "$IDEALOOM_SIGN_IDENTITY" == - && -n "$feed" && "$bundle" == "$app" ]]; then
    # Local .invalid feed fixtures have no Team ID for framework validation.
    codesign --force --sign - "$bundle"
  else
    codesign --force --sign "$IDEALOOM_SIGN_IDENTITY" --options runtime "$bundle"
  fi
done
codesign --verify --deep --strict "$app"
ditto -c -k --keepParent "$app" "$stage/IdeaLoom-macOS-preview.zip"
rm -rf "$dest/IdeaLoom.app"
mv "$app" "$dest/"
mv "$stage/IdeaLoom-macOS-preview.zip" "$dest/"
echo "$dest/IdeaLoom.app"
