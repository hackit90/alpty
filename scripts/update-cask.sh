#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p 'require("./apps/desktop/src-tauri/tauri.conf.json").version')
archive="Alpty-$version-macos-universal.dmg"
(cd release && shasum -a 256 -c "$archive.sha256")
digest=$(shasum -a 256 "release/$archive" | cut -d' ' -f1)
mkdir -p Casks
cat > Casks/alpty.rb <<RUBY
cask "alpty" do
  version "$version"
  sha256 "$digest"

  url "https://github.com/hackit90/alpty/releases/download/v#{version}/Alpty-#{version}-macos-universal.dmg"
  name "Alpine Ty"
  desc "Terminal and remote desktop client with SSH, SFTP, RDP, VNC and X11"
  homepage "https://github.com/hackit90/alpty"

  depends_on macos: :ventura

  app "Alpine Ty.app"
end
RUBY
ruby -c Casks/alpty.rb
