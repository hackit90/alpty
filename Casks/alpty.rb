cask "alpty" do
  version "0.8.1"
  sha256 "c7824b1a0003456a4e5ac12033d046f383d8b5350817c82325349793f94da3b5"

  url "https://github.com/hackit90/alpty/releases/download/v#{version}/Alpty-#{version}-macos-universal.dmg"
  name "Alpine Ty"
  desc "Terminal and remote desktop client with SSH, SFTP, RDP, VNC and X11"
  homepage "https://github.com/hackit90/alpty"

  depends_on macos: :ventura

  app "Alpine Ty.app"
end
