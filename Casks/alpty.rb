cask "alpty" do
  version "0.8.0"
  sha256 "29d638f5d2db585c6581af06fdaac7cb71850575f50f9fa8207b3c986c978b21"

  url "https://github.com/hackit90/alpty/releases/download/v#{version}/Alpty-#{version}-macos-universal.dmg"
  name "Alpine Ty"
  desc "Terminal and remote desktop client with SSH, SFTP, RDP, VNC and X11"
  homepage "https://github.com/hackit90/alpty"

  depends_on macos: :ventura

  app "Alpine Ty.app"
end
