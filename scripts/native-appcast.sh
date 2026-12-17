#!/bin/bash
# Generate a clean, local release directory. Never publish or overwrite a feed.
set -euo pipefail
app=${1:?Pass the signed, stapled IdeaLoom.app}
out=${2:?Pass an unused output directory}
[[ ! -e "$out" ]] || { echo "Output already exists" >&2; exit 1; }
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
plist="$app/Contents/Info.plist"
value() { /usr/bin/plutil -extract "$1" raw "$plist"; }
feed=$(value SUFeedURL)
public=$(value SUPublicEDKey)
build=$(value CFBundleVersion)
[[ "$build" =~ ^[0-9]+$ && "$feed" == https://*/appcast.xml ]]
[[ "$(value CFBundleIdentifier)" == cn.molmind.idealoom.desktop ]]
codesign --verify --deep --strict "$app"
if [[ "$feed" != https://*.invalid/* ]]; then
  codesign -dv --verbose=4 "$app" 2>&1 | grep '^Authority=Developer ID Application:'
  xcrun stapler validate "$app"
fi
bash "$(dirname "$0")/sparkle-sdk.sh" "$stage/sdk"
mkdir "$stage/feed"
file="IdeaLoom-$build.zip"
ditto -c -k --keepParent "$app" "$stage/feed/$file"
args=(--account "IdeaLoom")
if [[ -n "${IDEALOOM_UPDATE_KEY_FILE:-}" ]]; then args=(--ed-key-file "$IDEALOOM_UPDATE_KEY_FILE"); fi
"$stage/sdk/bin/generate_appcast" "${args[@]}" --download-url-prefix "${feed%appcast.xml}" --maximum-deltas 0 "$stage/feed"
# Validate generated signatures against the public key inside the app itself.
node --input-type=module - "$stage/feed" "$file" "$public" "${feed%appcast.xml}" <<'JS'
import {readFileSync} from 'node:fs';
import {createPublicKey, verify} from 'node:crypto';
const [dir,file,key,prefix]=process.argv.slice(2);
const xml=readFileSync(dir+'/appcast.xml','utf8');
const bytes=readFileSync(dir+'/'+file);
const signature=Buffer.from(xml.match(/sparkle:edSignature="([^"]+)"/)?.[1]??'','base64');
const pub=createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:Buffer.from(key,'base64').toString('base64url')},format:'jwk'});
if(!xml.includes('url="'+prefix+file+'"') || !xml.includes('length="'+bytes.length+'"') ||
    !verify(null,bytes,pub,signature)) throw Error('Appcast signature or URL mismatch');
JS
mv "$stage/feed" "$out"
