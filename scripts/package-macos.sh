#!/bin/bash
# Build and notarize a universal release disk image on macOS.
set -euo pipefail
# The disk image may be installed in /Applications for all local users.
umask 022
: "${APPLE_SIGNING_IDENTITY:?Set the Developer ID Application identity}"
if [[ -n "${NOTARY_PROFILE:-}" ]]; then
  auth=(--keychain-profile "$NOTARY_PROFILE")
else
  auth=(--key "${APPLE_API_KEY:?Set the path to the App Store Connect key}" \
    --key-id "${APPLE_API_KEY_ID:?Missing key ID}" --issuer "${APPLE_API_ISSUER:?Missing issuer}")
fi
cd "$(dirname "$0")/.."
root=$PWD
cd apps/desktop
version=$(node -p 'require("./src-tauri/tauri.conf.json").version')
product=$(node -p 'require("./src-tauri/tauri.conf.json").productName')
name="Alpty-$version-macos-universal.dmg"
if [[ -e "$root/release/$name" || -e "$root/release/$name.sha256" ]]; then
  echo "Release file already exists for $version." >&2
  exit 1
fi
[ "$version" = "$(node -p 'require("./package.json").version')" ]
[ "$(wc -c < src-tauri/THIRD-PARTY-RUST.txt)" -gt 10000 ] || { echo "Missing Rust license notices." >&2; exit 1; }
# Strip machine-specific source paths from panic messages.
export RUSTFLAGS="--remap-path-prefix=$HOME=/build --remap-path-prefix=$PWD=/build/project --remap-path-prefix=/private/var/folders=/tmp"
export CFLAGS="-ffile-prefix-map=$HOME=/build"
export CXXFLAGS="-ffile-prefix-map=$HOME=/build"
case "${1:-}" in
  "") npm run tauri -- build --target universal-apple-darwin --bundles app --no-sign -- --locked ;;
  --bundle-only)
    # Package existing per-architecture production builds of the same commit.
    out=src-tauri/target/universal-apple-darwin/release
    mkdir -p "$out"
    lipo -create src-tauri/target/{aarch64,x86_64}-apple-darwin/release/alpty -output "$out/alpty"
    npm run tauri -- bundle --target universal-apple-darwin --bundles app --no-sign
    ;;
  *) exit 2 ;;
esac
app="src-tauri/target/universal-apple-darwin/release/bundle/macos/$product.app"
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")" = "$version" ]
binary="$app/Contents/MacOS/alpty"
arches=" $(lipo -archs "$binary") "
[[ "$arches" == *" arm64 "* && "$arches" == *" x86_64 "* ]]
for file in LICENSE.txt THIRD-PARTY-UI.txt THIRD-PARTY-RUST.txt; do
  test -s "$app/Contents/Resources/$file"
done
cmp src-tauri/THIRD-PARTY-RUST.txt "$app/Contents/Resources/THIRD-PARTY-RUST.txt"
if LC_ALL=C grep -aFq "$HOME/" "$binary"; then
  echo "Found an absolute home directory in the executable." >&2
  exit 1
fi
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
notarize() {
  xcrun notarytool submit "$1" "${auth[@]}" --wait --output-format json > "$stage/result.json"
  status=$(plutil -extract status raw "$stage/result.json")
  echo "$(basename "$1"): $status"
  [[ "$status" = Accepted ]] || return 1
  xcrun stapler staple "$2"
  xcrun stapler validate "$2"
  codesign --verify --strict --verbose "$2"
}
mkdir "$stage/image"
signed="$stage/image/$product.app"
ditto --noextattr --noqtn "$app" "$signed"
chmod -R u+rwX,go+rX,go-w "$signed"
codesign --force --options runtime --timestamp --sign "$APPLE_SIGNING_IDENTITY" "$signed"
codesign --verify --deep --strict -R='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$signed"
ditto -c -k --keepParent "$signed" "$stage/$product.zip"
notarize "$stage/$product.zip" "$signed"
if [[ -n "$(find "$signed" \( -type d ! -perm -0555 -o -type f ! -perm -0444 \) -print -quit)" ]] ||
   [[ ! -x "$signed/Contents/MacOS/alpty" ]] ||
   [[ -z "$(find "$signed/Contents/MacOS/alpty" -perm -0555 -print)" ]]; then
  echo "Bundle is not accessible to all local users." >&2
  exit 1
fi
spctl --assess --type execute "$signed"
ln -s /Applications "$stage/image/Applications"
dmg="$stage/$name"
hdiutil create -volname "$product $version" -srcfolder "$stage/image" -format UDZO -fs HFS+ "$dmg"
codesign --timestamp --sign "$APPLE_SIGNING_IDENTITY" "$dmg"
notarize "$dmg" "$dmg"
spctl --assess --type open --context context:primary-signature "$dmg"
hdiutil verify "$dmg"
mkdir -p "$root/release"
cd "$root/release"
mv "$dmg" "$name"
shasum -a 256 "$name" > "$name.sha256"
cat "$name.sha256"
