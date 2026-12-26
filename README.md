# ![Alpine Ty](docs/images/alpine-ty.svg)

**Run one command on several servers. Compare the output side by side.**

Alpine Ty is an open-source SSH and SFTP client for macOS, Windows and Linux. Work in up to eight panes, edit remote files and store passwords and SSH keys in an encrypted local vault.

**[Download 0.8.1 for macOS][mac]** · [Homebrew](#install) · [Linux preview](docs/Linux.md) · [Release notes][release] · [Deutsch][de]<br>
The Windows x64 installer is pending [Authenticode signing](docs/CodeSigning.md).

![Alpine Ty showing hostname in two SSH panes. The first server returns build-01 and the second returns build-02.](docs/images/two-terminals.png)

## One command, two servers

1. Enter `user@host` in **Quick connect** and verify the host fingerprint. Return to **Overview** to connect to the second server.
2. Choose **Split view → Side by side**, select both tabs and click **Apply**.
3. Press **⌘⇧M** on macOS or **Ctrl+Shift+M** on Windows or Linux. Select both terminals, type `hostname` and enable **Press Enter after sending**.
4. Choose **Review input**. Check both destinations, then **Send to 2 terminals**. Here the two shells return `build-01` and `build-02`.

For a sequence you run often, [record a macro][macros] with parameters, delays and checks for text in the output. Run it on one terminal or [up to eight at once](docs/Macros.md#run-on-several-terminals).

## Install

**macOS 13 or later** · Open the [universal DMG][mac] and drag **Alpine Ty** to **Applications**. The app runs on Apple Silicon and Intel. Both the app and disk image are signed with Developer ID and notarized by Apple.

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

<details>
<summary>Verify the macOS download</summary>

Save the [SHA-256 file][mac-sha] next to the disk image. In the download folder, run

```sh
shasum -a 256 -c Alpty-0.8.1-macos-universal.dmg.sha256
```

Open the image only if the check returns `OK`.

</details>

**Linux** · [Download the Linux preview](https://github.com/hackit90/alpty/releases/tag/v0.8.1-linux.1) for x86-64 or ARM64. The [Linux guide](docs/Linux.md) covers installation, signatures and building from source.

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

## New in 0.8.1

- [Transfer selected passwords and SSH keys](docs/Guide.md#transfer-vault-entries) in an encrypted file with its own password. You can also import individual entries from a [vault backup](docs/Guide.md#vault-backups) without overwriting existing entries.
- [Review session imports](docs/Migration.md#alpine-ty-session-backups) before saving. Select profiles with jump hosts, local shells or name conflicts individually.
- Changing the host, port or username clears the credentials in the connection dialog.
- If a connection changes while [sending to multiple terminals](docs/Guide.md#working-across-terminals), Alpine Ty stops and shows which terminals may already have received input.
- The [SFTP queue](docs/Guide.md#working-with-remote-files) counts successful, failed and cancelled transfers separately.

[English guide](docs/Guide.md) · [Deutsches Handbuch](docs/Anleitung.md) · [Local Git repositories](docs/Guide.md#local-git-repositories)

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

[Native macOS SSH and SFTP test](docs/NativeSSH.md) · [Build installers](docs/Packaging.md) · [Development plan](MASTERPLAN.md)

## License

Alpine Ty is [MIT licensed](LICENSE). Dependencies retain their own licenses. See the [frontend notices](apps/desktop/ui/public/THIRD-PARTY-UI.txt) and [Rust notices](apps/desktop/src-tauri/THIRD-PARTY-RUST.txt).

[release]: https://github.com/hackit90/alpty/releases/tag/v0.8.1
[mac]: https://github.com/hackit90/alpty/releases/download/v0.8.1/Alpty-0.8.1-macos-universal.dmg
[mac-sha]: https://github.com/hackit90/alpty/releases/download/v0.8.1/Alpty-0.8.1-macos-universal.dmg.sha256
[de]: docs/Anleitung.md
[macros]: docs/Macros.md
[migration]: docs/Migration.md
[macro-import]: docs/Migration.md#bringing-over-macros
[editor]: docs/Migration.md#editing-remote-files
[jumps]: docs/Guide.md#ssh-jump-hosts
[connections]: docs/Guide.md#connections-and-local-storage
[desktops]: docs/Guide.md#remote-desktops
[keys]: docs/Guide.md#keyboard-shortcuts
[colors]: docs/Guide.md#color-schemes
