cask "alpty" do
  version "0.6.0"
  sha256 "4ccd8ae20ad52e87134d96b958238168f4ec6b70df6cfdd98ca5b27b22cb5040"

  url "https://github.com/hackit90/alpty/releases/download/v#{version}/Alpty-#{version}-macos-universal.dmg"
  name "Alpine Ty"
  desc "Terminal and remote desktop client with SSH, SFTP, RDP, VNC and X11"
  homepage "https://github.com/hackit90/alpty"

  depends_on macos: :ventura

  app "Alpine Ty.app"
end
