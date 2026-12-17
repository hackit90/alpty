cask "alpty" do
  version "0.7.0"
  sha256 "8c2977e9425ce26b0eac720b005b77f506e1698f2bf0b0e33a146a2ac3543a6a"

  url "https://github.com/hackit90/alpty/releases/download/v#{version}/Alpty-#{version}-macos-universal.dmg"
  name "Alpine Ty"
  desc "Terminal and remote desktop client with SSH, SFTP, RDP, VNC and X11"
  homepage "https://github.com/hackit90/alpty"

  depends_on macos: :ventura

  app "Alpine Ty.app"
end
