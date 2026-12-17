# Alpty · Alpine TY

Alpty is an open-source alternative to PuTTY and MobaXterm for macOS and Windows. Open a shell, browse the server over SFTP and arrange up to eight terminals side by side. Profiles and credentials stay on your computer. No account or cloud service is required.

**[Download the latest release](https://github.com/hackit90/alpty/releases/latest)** · [Deutsche Anleitung](docs/Anleitung.md) · [Build and test](#build-from-source) · [MIT license](LICENSE)

![Alpty with sample SSH and SFTP profiles and the quick connect field](docs/images/alpty.png)

Alpty opens in English. Select **Deutsch** in the top bar or under **Settings → Language**. Your choice is saved on this device. The screenshot uses example hosts.

[Moving from MobaXterm](docs/Migration.md) · [Preview the color schemes](docs/images/themes.png)

## Install

### macOS

On Apple Silicon and Intel Macs running macOS 13 or later, add the project's [Homebrew tap](https://docs.brew.sh/Taps) and install the cask.

```sh
brew tap hackit90/alpty https://github.com/hackit90/alpty.git
if brew command trust >/dev/null 2>&1; then brew trust --cask hackit90/alpty/alpty; fi
brew install --cask hackit90/alpty/alpty
```

Alternatively, open the universal DMG from [Releases](https://github.com/hackit90/alpty/releases) and drag **Alpty** to **Applications**. The app is ad-hoc signed and has not been notarized by Apple. Gatekeeper may block it. You can also build from source below.

### Windows

Download the **windows-x64-setup.exe** file from [Releases](https://github.com/hackit90/alpty/releases) and run the installer. The app uses Microsoft Edge WebView2. The installer does not have an Authenticode signature, so Windows may show an unknown publisher warning. Verify the download against its matching `.sha256` file.

## Connecting

Press **⌘L** on macOS or **Ctrl+L** outside the terminal on Windows to focus **Quick connect**. Choose SSH, enter `alice@host.example.org:2222` and press Enter. Select password, private key, SSH agent, keyboard-interactive authentication or a vault entry. Confirm a new host fingerprint against a trusted source. Alpty blocks changed keys.

The home view shows up to eight entries. Click **Name**, **Protocol** or **Folder** to sort them. **Show all** opens the full list.

| Action | macOS |
| --- | --- |
| New session | ⌘N |
| Local shell | ⌘T |
| Split terminal | ⌘D |
| Find a profile or command | ⌘K |
| Search terminal output | ⌘F |
| Toggle sidebar | ⌘B |

## Color schemes

Use the palette menu in the top bar to change colors while a terminal or recording is open. The change takes effect immediately and Alpty remembers it. **Settings → Color scheme** shows previews of **Neon** (the default), **Graphite**, **Polar**, **Violet**, **Amber**, **Light** and **Paper**. **System** follows your OS appearance, using **Light** in light mode and **Graphite** in dark mode.

## Features

- **Sessions** support folders, tags, favorites and an optional history. Import MobaXterm bookmarks, PuTTY registry exports and explicit OpenSSH host entries. The preview flags recognized MobaXterm options that cannot be transferred. Review each warning before importing a profile. JSON exports omit vault references and secrets.
- **Files and tunnels** share the SSH transport. Browse, rename, upload and download over SFTP. Forward a local loopback port for the lifetime of the connection.
- **Vault** stores passwords and keys using Argon2id and AES-256-GCM. Generate Ed25519 keys or import OpenSSH, PEM and PuTTY PPK files. Profiles, snippets and recordings are outside the encrypted vault.
- **Terminals** support explicit multi-session input, reusable snippets, output recording and local playback in asciicast v2 format. Recordings may contain sensitive output.
- **Other protocols** include serial and plaintext Telnet. RDP and VNC open external clients. Mosh and X11 rely on installed tools. Some diagnostics also require system utilities.

Embedded RDP and VNC, automatic reconnect, jump hosts, remote forwarding and SOCKS forwarding are still open. This is an early release. Test with noncritical systems before using it for administration.

## Build from source

Install Node.js 24, Rust stable and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform.

```sh
cd apps/desktop
npm ci
npm run tauri dev
```

The active React frontend lives in `apps/desktop/ui`. Tauri provides the native backend from `apps/desktop/src-tauri`. Running only the Vite preview does not provide terminal or filesystem access.

```sh
npm test
npm run build
npx playwright install chromium
npm run test:ui
cd src-tauri
cargo test --locked
cargo clippy --all-targets --locked -- -D warnings
```

The browser tests simulate Tauri IPC. Native tests use isolated fixtures including a loopback SSH server and a virtual serial device. See [packaging](docs/Packaging.md) to build the installers.

## License

The project's own code is available under the [MIT license](LICENSE). Dependencies retain their respective licenses. The installers include [frontend notices](apps/desktop/ui/public/THIRD-PARTY-UI.txt) and [Rust dependency notices](apps/desktop/src-tauri/THIRD-PARTY-RUST.txt).
