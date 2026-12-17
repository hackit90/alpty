cask "alpty" do
  version "0.2.0"
  sha256 "315dfe90edad5d74680cbffd91a85c8c6ed969fbae15087a44cfaae23fa0b3d9"

  url "https://github.com/hackit90/alpty/releases/download/v#{version}/Alpty-#{version}-macos-universal.dmg"
  name "Alpty"
  desc "Terminal and SSH session manager with SFTP, split panes and local forwarding"
  homepage "https://github.com/hackit90/alpty"

  depends_on macos: :ventura

  app "Alpty.app"
end
