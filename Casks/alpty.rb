cask "alpty" do
  version "0.2.2"
  sha256 "197233b887c09490f2046db9ff9f182557f2e4e98a263f7123e6eb04a2cfe014"

  url "https://github.com/hackit90/alpty/releases/download/v#{version}/Alpty-#{version}-macos-universal.dmg"
  name "Alpty"
  desc "Terminal and SSH session manager with SFTP, split panes and local forwarding"
  homepage "https://github.com/hackit90/alpty"

  depends_on macos: :ventura

  app "Alpty.app"
end
