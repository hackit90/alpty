cask "alpty" do
  version "0.2.1"
  sha256 "8f46ea883600eb6038e12c1e73c6b7b64301e12b0461d763b2286d68df7d286f"

  url "https://github.com/hackit90/alpty/releases/download/v#{version}/Alpty-#{version}-macos-universal.dmg"
  name "Alpty"
  desc "Terminal and SSH session manager with SFTP, split panes and local forwarding"
  homepage "https://github.com/hackit90/alpty"

  depends_on macos: :ventura

  app "Alpty.app"
end
