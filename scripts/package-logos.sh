#!/bin/bash
# Export every optional header mark without touching the installed app icon.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
version=$(node -p 'require("./apps/desktop/package.json").version')
name="Alpine-Ty-$version-logos.zip"
mkdir -p release
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
tauri="$root/apps/desktop/node_modules/.bin/tauri"
# Omit extra ZIP fields containing the build user and group IDs.
for src in "$root"/apps/desktop/ui/public/marks/*.svg; do
  mark=$(basename "$src" .svg)
  dest="$stage/$mark"
  mkdir "$dest"
  cp "$src" "$dest/$mark.svg"
  "$tauri" icon "$src" -o "$dest"
  "$tauri" icon "$src" -o "$dest" -p 1024
  mv "$dest/1024x1024.png" "$dest/$mark.png"
  (cd "$stage" && zip -Xq "$name" "$mark/$mark.svg" "$mark/$mark.png" "$mark/icon.ico" "$mark/icon.icns")
done
zip -Xqj "$stage/$name" docs/images/marks.png
unzip -tq "$stage/$name"
mv "$stage/$name" "release/$name"
cd release
shasum -a 256 "$name" > "$name.sha256"
shasum -a 256 -c "$name.sha256"
