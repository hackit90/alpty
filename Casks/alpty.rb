cask "alpty" do
  version "0.3.0"
  sha256 "33a6b38e62c8569c7efc6ebd85af6f90679515f38932ffb6b71ae0d52e9793e5"

  url "https://github.com/hackit90/alpty/releases/download/v#{version}/Alpty-#{version}-macos-universal.dmg"
  name "Alpty"
  desc "Terminal and remote desktop client with SSH, SFTP, RDP, VNC and X11"
  homepage "https://github.com/hackit90/alpty"

  depends_on macos: :ventura

  app "Alpty.app"
end
