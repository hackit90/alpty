#!/bin/bash
# Build a universal release disk image on macOS. No credentials required.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
cd apps/desktop
version=$(node -p 'require("./src-tauri/tauri.conf.json").version')
product=$(node -p 'require("./src-tauri/tauri.conf.json").productName')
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
codesign --force --sign - "$app"
codesign --verify --strict "$app"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
ditto --noextattr --noqtn "$app" "$stage/$product.app"
ln -s /Applications "$stage/Applications"
mkdir -p "$root/release"
cd "$root/release"
name="Alpty-$version-macos-universal.dmg"
hdiutil create -volname "$product $version" -srcfolder "$stage" -format UDZO -fs HFS+ "$name"
hdiutil verify "$name"
shasum -a 256 "$name" > "$name.sha256"
cat "$name.sha256"
