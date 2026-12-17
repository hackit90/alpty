cask "alpty" do
  version "0.4.0"
  sha256 "1277e54428d6f8dd6194663b4f99cf558a8d1df18198052c1711afea2619b6f0"

  url "https://github.com/hackit90/alpty/releases/download/v#{version}/Alpty-#{version}-macos-universal.dmg"
  name "Alpine Ty"
  desc "Terminal and remote desktop client with SSH, SFTP, RDP, VNC and X11"
  homepage "https://github.com/hackit90/alpty"

  depends_on macos: :ventura

  app "Alpine Ty.app"
end
