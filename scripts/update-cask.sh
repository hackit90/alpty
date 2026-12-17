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
  name "Alpty"
  desc "Terminal and SSH session manager with SFTP, split panes and local forwarding"
  homepage "https://github.com/hackit90/alpty"

  depends_on macos: :ventura

  app "Alpty.app"
end
RUBY
ruby -c Casks/alpty.rb
