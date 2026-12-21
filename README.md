# ![Alpine Ty](docs/images/alpine-ty.svg)

**Run one command on several servers. Compare the output side by side.**

Alpine Ty is an open-source SSH and SFTP client for macOS and Windows. Work in up to eight panes, edit remote files and store passwords and SSH keys in an encrypted local vault.

**Download** · **[macOS][mac]** · **[Windows][win]**<br>
[Deutsch][de] · [Import sessions](#moving-from-putty-or-mobaxterm)

[v0.7.0][release] · The Mac app is ad hoc signed and unnotarized. The Windows installer is unsigned. [Checksums](#install)

![Alpine Ty showing hostname in two SSH panes. The first server returns build-01 and the second returns build-02.](docs/images/two-terminals.png)

## One command, two servers

1. Enter `user@host` in **Quick connect** and verify the host fingerprint. Return to **Overview** to connect to the second server.
2. Choose **Split view → Side by side**, select both tabs and click **Apply**.
3. Press **⌘⇧M** on macOS or **Ctrl+Shift+M** on Windows. Select both terminals, type `hostname` and enable **Press Enter after sending**.
4. Choose **Review input**. Check both destinations, then **Send to 2 terminals**. Here the two shells return `build-01` and `build-02`.

For a sequence you run often, [record a macro][macros] with parameters, delays and checks for text in the output. Version 0.7.0 runs a macro on one terminal at a time.

## Install

[Release notes and all downloads][release]

- **macOS 13 or later** · [Universal DMG][mac] for Apple Silicon and Intel · [SHA-256][mac-sha]. Open the disk image and drag **Alpine Ty** to **Applications**. Gatekeeper may block the app.
- **Windows x64** · [Setup EXE][win] · [SHA-256][win-sha]. Run the installer. Windows may show an unknown publisher warning. Alpine Ty uses Microsoft Edge WebView2.

<details>
<summary>Verify a download before opening it</summary>

Run the command for your platform in the download folder. Compare the entire hash with the corresponding SHA-256 link above. If they differ, discard the download.

**macOS**

```sh
shasum -a 256 Alpty-0.7.0-macos-universal.dmg
```

**Windows PowerShell**

```powershell
Get-FileHash .\Alpty-0.7.0-windows-x64-setup.exe -Algorithm SHA256
```

</details>

<details>
<summary>Install or upgrade with Homebrew</summary>

```sh
brew tap hackit90/alpty https://github.com/hackit90/alpty.git
if brew command trust >/dev/null 2>&1
then
  brew trust --cask hackit90/alpty/alpty
fi
brew install --cask hackit90/alpty/alpty
```

To upgrade, run `brew update` and `brew upgrade --cask hackit90/alpty/alpty`.

</details>

Alpty became **Alpine Ty** in 0.4.0. [Keep your sessions and vault when upgrading from Alpty](docs/Packaging.md#upgrading-from-alpty).

## Moving from PuTTY or MobaXterm

Open a copy of your export in **Import**. Review the warnings before saving. Session imports omit passwords and saved commands.

- **PuTTY** · Import SSH, Telnet and serial profiles from a `.reg` export. Add `.ppk` keys separately in **Vault** and check any proxy settings before connecting.
- **MobaXterm** · [Import bookmarks][migration] from `.mxtsessions`, `.moba` or `.ini`. Recreate jump hosts before connecting. [Import supported macro steps][macro-import] separately.
- **OpenSSH** · Import explicit `Host` entries from your SSH config. Check the destination, username and port in the preview.

## From a build log to a download

Open **SFTP files** in the SSH tab. Select the archive and its checksum file to download both while you watch the build log. Use **Choose local folder** for a second file pane. You can also [edit text files][editor] on the server.

![A build log next to the SFTP browser. The transfer queue shows artifacts.zip downloading and checksums.txt waiting.](docs/images/workspace.png)

[SSH jump hosts][jumps] · [Tunnels and X11][connections] · [RDP and VNC][desktops] · [Keyboard shortcuts][keys] · [Color schemes][colors]

## Unreleased changes

[Build `main` from source](#build-from-source) to try these additions to 0.7.0.

- [Run a macro on two to eight terminals](docs/Macros.md#run-on-several-terminals). When a step waits for output, every shell must match before the next step runs.
- [Back up your vault](docs/Guide.md#vault-backups) and verify the encrypted copy before you need it.
- [Inspect a local Git repository](docs/Guide.md#local-git-repositories). See staged and unstaged changes, compare branches with their upstream and copy commit IDs.
- [Open a folder of sessions](docs/Guide.md#working-across-terminals) side by side. Inspect the connection log or cancel an SSH retry.
- [Navigate SFTP by keyboard](docs/Guide.md#working-with-remote-files) with the arrow keys, **Home**, **End** and **Backspace**.

[English guide](docs/Guide.md) · [Deutsches Handbuch](docs/Anleitung.md) · [Roadmap](MASTERPLAN.md)

## Build from source

Install Node.js 24, stable Rust and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform.

```sh
git clone https://github.com/hackit90/alpty.git
cd alpty/apps/desktop
npm ci
npm run tauri dev
```

<details>
<summary>Run the test suite</summary>

In `apps/desktop`, after `npm ci`, run the following commands.

```sh
npm test
npm run build
npx playwright install chromium
npm run test:ui
cd src-tauri
cargo test --locked
cargo clippy --all-targets --locked -- -D warnings
```

The React interface lives in `apps/desktop/ui` and the Tauri backend in `apps/desktop/src-tauri`. Browser tests simulate Tauri IPC. Native tests use isolated fixtures, including a loopback SSH server and a virtual serial device. Running Vite alone provides no native terminal or filesystem access.

</details>

[Native macOS SSH and SFTP test](docs/NativeSSH.md) · [Build installers](docs/Packaging.md)

## License

Alpine Ty is [MIT licensed](LICENSE). Dependencies retain their own licenses. See the [frontend notices](apps/desktop/ui/public/THIRD-PARTY-UI.txt) and [Rust notices](apps/desktop/src-tauri/THIRD-PARTY-RUST.txt).

[release]: https://github.com/hackit90/alpty/releases/tag/v0.7.0
[mac]: https://github.com/hackit90/alpty/releases/download/v0.7.0/Alpty-0.7.0-macos-universal.dmg
[mac-sha]: https://github.com/hackit90/alpty/releases/download/v0.7.0/Alpty-0.7.0-macos-universal.dmg.sha256
[win]: https://github.com/hackit90/alpty/releases/download/v0.7.0/Alpty-0.7.0-windows-x64-setup.exe
[win-sha]: https://github.com/hackit90/alpty/releases/download/v0.7.0/Alpty-0.7.0-windows-x64-setup.exe.sha256
[de]: https://github.com/hackit90/alpty/blob/v0.7.0/docs/Anleitung.md
[macros]: https://github.com/hackit90/alpty/blob/v0.7.0/docs/Macros.md
[migration]: docs/Migration.md
[macro-import]: docs/Migration.md#bringing-over-macros
[editor]: docs/Migration.md#editing-remote-files
[jumps]: docs/Guide.md#ssh-jump-hosts
[connections]: docs/Guide.md#connections-and-local-storage
[desktops]: docs/Guide.md#remote-desktops
[keys]: https://github.com/hackit90/alpty/blob/v0.7.0/README.md#keyboard-shortcuts
[colors]: docs/Guide.md#color-schemes
