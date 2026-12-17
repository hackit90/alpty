cask "alpty" do
  version "0.5.0"
  sha256 "43fa7f0c390553fe8c212a9584e9e4ba27769adc93dd5da054722520183f88d8"

  url "https://github.com/hackit90/alpty/releases/download/v#{version}/Alpty-#{version}-macos-universal.dmg"
  name "Alpine Ty"
  desc "Terminal and remote desktop client with SSH, SFTP, RDP, VNC and X11"
  homepage "https://github.com/hackit90/alpty"

  depends_on macos: :ventura

  app "Alpine Ty.app"
end
