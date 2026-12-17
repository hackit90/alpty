# <img src="apps/desktop/src-tauri/icons/128x128.png" width="48" alt=""> Alpine Ty

Alpine Ty is an open-source alternative to PuTTY and MobaXterm for macOS and Windows. Open a shell, browse files over SFTP, arrange up to eight terminals side by side or connect to a remote desktop in a tab. Alpine Ty stores profiles and vault entries locally. No account or cloud service is required.

**[Download the latest release](https://github.com/hackit90/alpty/releases/latest)** · [Deutsche Anleitung](docs/Anleitung.md) · [Build and test](#build-from-source) · [MIT license](LICENSE)

![Alpine Ty with sample SSH and SFTP profiles and the quick connect field](docs/images/alpty.png)

Alpine Ty opens in English. Select **Deutsch** in the top bar or under **Settings → Language**. Your choice is saved on this device. The screenshot uses example hosts.

[Moving from MobaXterm](docs/Migration.md) · [Preview the color schemes](docs/images/themes.png) · [Header logos](#header-logos)

**New in 0.5.0** · Drop files into the SFTP pane, follow the shell's working directory and edit remote text files. Terminal tabs flag new output. Review multiline pastes and check the destinations for each broadcast.

## Install

Alpty became **Alpine Ty** in 0.4.0. The repository, Homebrew token, executable and release file prefix stay the same. The app uses the existing settings, vault and session profiles.

If you installed with Homebrew, run `brew update` and `brew upgrade --cask hackit90/alpty/alpty`. For manual Mac upgrades, quit the old app and replace `Alpty.app` with `Alpine Ty.app`. On Windows, uninstall Alpty once before running the new installer. Leave **Delete the application data** unchecked.

### macOS

On Apple Silicon and Intel Macs running macOS 13 or later, add the project's [Homebrew tap](https://docs.brew.sh/Taps) and install the cask.

```sh
brew tap hackit90/alpty https://github.com/hackit90/alpty.git
if brew command trust >/dev/null 2>&1
then
  brew trust --cask hackit90/alpty/alpty
fi
brew install --cask hackit90/alpty/alpty
```

Alternatively, open the universal DMG from [Releases](https://github.com/hackit90/alpty/releases) and drag **Alpine Ty** to **Applications**. The app is ad-hoc signed and has not been notarized by Apple. Gatekeeper may block it. You can also build from source below.

### Windows

Download the **windows-x64-setup.exe** file from [Releases](https://github.com/hackit90/alpty/releases) and run the installer. The app uses Microsoft Edge WebView2. The installer does not have an Authenticode signature, so Windows may show an unknown publisher warning. Verify the download against its matching `.sha256` file.

## Connecting

Press **⌘L** on macOS or **Ctrl+L** outside the terminal on Windows to focus **Quick connect**. Choose SSH, enter `alice@host.example.org:2222` and press Enter. Select password, private key, SSH agent, keyboard-interactive authentication or a vault entry. Confirm a new host fingerprint against a trusted source. Alpine Ty blocks changed keys.

The home view shows up to eight entries. Click **Name**, **Protocol** or **Folder** to sort them. **Show all** opens the full list.

![An SSH session with file transfers, keyword highlights, the Ascent logo and Linux status. The example uses sample data.](docs/images/workspace.png)

## Working with remote files

Click the **SFTP files** folder icon in an SSH tab or start a separate SFTP session. Use **Filter files** to narrow the current listing.

- **Upload** lets you pick several local files. You can also drop files into the SFTP pane and confirm the host, folder and filenames.
- To download one file, click its name. For several, check the files, choose **Download selected** and pick a local folder.
- **Transfers** shows progress and errors for each file. Cancel individual files or the whole queue. A name collision leaves the existing file intact and the queue continues. Downloads need a local filesystem that supports hard links. Folder transfers and automatic resume are unavailable.
- If your shell reports its working directory via OSC 7, the terminal icon jumps there once. Enable **Follow terminal folder** to keep the listing in sync. Browsing to another folder turns following off.

Choose **Edit file** for regular UTF-8 text files up to 1 MiB. Use **⌘F** or **Ctrl+F** to find text. **Save** asks before replacing the original. **Save a copy** opens the new file in the same folder and leaves the original intact. If disconnected, use **Copy text** before closing the editor.

Replacement needs server support for atomic rename. It creates a new inode and can lose access control lists (ACLs) and extended attributes. A concurrent edit after the last check can be lost. See [editor limits](docs/Migration.md#editing-remote-files) before changing shared files.

## Working across terminals

- **Duplicate active tab** starts a fresh session from the current profile. A **New output** indicator on a hidden terminal clears when you view it.
- **Review paste** appears for pasted text and snippets containing line breaks, tabs or hidden control characters. Check the target and the marked characters. A trailing newline can execute a command. A shortened preview still sends the entire text.
- **Send to multiple terminals** sends one message to the terminals you select. Choose whether to append Enter, then select **Review input**. Check the addresses and text before confirming. If a send fails partway through, check which terminals received it before retrying.
- Under **Settings → Terminal highlights**, enable **Highlight keywords**. Enter comma-separated words or phrases for errors, warnings and successes. Matching ignores case and applies to the visible normal terminal screen.
- **Linux status** shows load averages, used and total RAM, and uptime in SSH and X11 tabs. The switch is off by default. While the pane is visible, it reads three files under `/proc` over SFTP every 15 seconds. The server must expose these files to your account.

## Keyboard shortcuts

Open the keyboard icon or press **⌘⇧H** on macOS or **Ctrl+Shift+H** on Windows. Search by command or chord, such as `Cmd+Shift+J`. In the command palette, use ↑ and ↓ to select an action and Enter to run it.

| Action | macOS | Windows |
| --- | --- | --- |
| Sessions and commands | ⌘K | Ctrl+K |
| Quick connect | ⌘L | Ctrl+L |
| New session | ⌘N | Ctrl+N |
| New SSH session | ⌘⇧J | Ctrl+Shift+J |
| Local terminal | ⌘T | Ctrl+T |
| Next or previous tab | ⌃Tab / ⌃⇧Tab | Ctrl+Tab / Ctrl+Shift+Tab |
| Switch to a numbered tab | ⌘1–9 | Ctrl+1–9 |
| Rename tab | ⌘⇧R | Ctrl+Shift+R |
| Duplicate active tab | ⌘⇧U | Ctrl+Shift+U |
| Split with a local terminal | ⌘D | Ctrl+D |
| Arrange split view | ⌘⇧S | Ctrl+Shift+S |
| Find in terminal | ⌘F | Ctrl+F |
| Toggle SFTP browser | ⌘⇧E | Ctrl+Shift+E |
| Insert snippet | ⌘⇧O | Ctrl+Shift+O |
| Select terminals for broadcast | ⌘⇧M | Ctrl+Shift+M |
| Lock an open vault | ⌘⇧X | Ctrl+Shift+X |
| Toggle sidebar | ⌘B | Ctrl+B |
| Reset terminal font size | ⌘0 | Ctrl+0 |

When typing in a Windows shell, add **Shift** to unshifted Ctrl combinations except Ctrl+Tab. This preserves shell controls such as Ctrl+D. In remote desktops, the remote computer receives the keystrokes. Session menus support Shift+F10, arrow keys, Home, End and Escape. Shortcut matching uses the MIT-licensed [tinykeys](https://github.com/jamiebuilds/tinykeys) library.

![Searchable shortcut reference](docs/images/shortcuts.png)

## Color schemes

Use the palette menu in the top bar to change colors while a terminal or recording is open. The change takes effect immediately and Alpine Ty remembers it. **Settings → Color scheme** shows previews of **Neon** (the default), **Graphite**, **Polar**, **Violet**, **Amber**, **Light** and **Paper**. **System** follows your OS appearance, using **Light** in light mode and **Graphite** in dark mode.

## Header logos

Choose **Settings → Header logo** to switch between **Original** and five new designs. The installed app icon stays the same. [Download all five logos for 0.5.0](https://github.com/hackit90/alpty/releases/download/v0.5.0/Alpine-Ty-0.5.0-logos.zip).

![The five header designs, from left to right Ascent, Glacier, Signal, Dusk and Traverse](docs/images/marks.png)

## Features in 0.5.0

- **Sessions** support folders, tags, favorites and an optional history. Import MobaXterm bookmarks, PuTTY registry exports and explicit OpenSSH host entries. Review the preview warnings. MobaXterm gateways require manual setup before connecting. JSON backups omit vault references, secrets and automatic reconnect settings.
- **SSH, SFTP and X11** support one SSH jump host. Choose a password, SSH agent or vault entry for the jump host and verify each host key separately.
- **SSH tunnels** support local forwarding, remote forwarding between loopback addresses and a local SOCKS5 proxy with password authentication (TCP only). Tunnels close with the connection. Recreate them after reconnecting.
- **X11** runs a sandboxed WebAssembly X server in each X11 tab. Enable X11 forwarding and install `xauth` on the SSH server. Alpine Ty opens no local X11 port and needs no XQuartz. Use only trusted apps because windows in a tab share a display.
- **Vault** stores passwords and keys using Argon2id and AES-256-GCM. Generate Ed25519 keys or import OpenSSH, PEM and PuTTY PPK files. Profiles, snippets and recordings are outside the encrypted vault.
- **Terminals** support explicit multi-session input, reusable snippets, output recording and local playback in asciicast v2 format. Recordings may contain sensitive output.
- **Other protocols** include serial and plaintext Telnet. Mosh requires installed tools on both computers. Some diagnostics also require system utilities.

### Remote desktops

RDP and VNC open in tabs by default. Choose **Open in an external client** to use an installed client instead.

- **RDP (IronRDP)** requires TLS and Network Level Authentication (NLA) with NTLM. Enter a username or `DOMAIN\user` and password. For an untrusted certificate, verify its SHA-256 fingerprint independently before choosing **Trust once**. The embedded client does not support RD Gateway, Kerberos-only servers, audio, clipboard or drive redirection.
- **VNC (noVNC)** connects to an RFB server. Classic VNC leaves the desktop unencrypted. Create a local forward under **SSH tunnels**, then choose **Use an active SSH tunnel** in VNC. Confirm each direct connection, including loopback. Saved profiles retain the address only. Choose the active forward again when reconnecting. Reconnect manually. Use **VNC clipboard** to send or copy text manually. The limit is 16 KiB per message and outgoing text must fit Latin-1. View-only sessions disable the clipboard. Alpine Ty never synchronizes your system clipboard automatically.

### Automatic reconnect

Enable **Reconnect automatically** to retry a dropped connection after delays of 2, 4 and 8 seconds. Authentication and host identity errors stop retries.

- SSH, SFTP and X11 require an SSH agent or unlocked vault at every hop, without an extra passphrase. Alpine Ty opens a new session without replaying commands.
- With this option enabled, embedded RDP keeps the password in process memory until the session ends. Retries require the exact same server certificate. Reconnect manually after a certificate renewal.

Test your workflow on a noncritical system first. See the [migration guide](docs/Migration.md) for more limitations and setup examples.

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
