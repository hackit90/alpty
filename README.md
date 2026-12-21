# <img src="apps/desktop/src-tauri/icons/128x128.png" width="48" alt=""> Alpine Ty

Alpine Ty is an open-source alternative to PuTTY and MobaXterm for macOS and Windows. Open a shell, browse files over SFTP, arrange up to eight terminals side by side or connect to a remote desktop in a tab. Alpine Ty stores profiles and vault entries locally. No account or cloud service is required.

**[Download the latest release](https://github.com/hackit90/alpty/releases/latest)** · [Deutsche Anleitung](docs/Anleitung.md) · [Build and test](#build-from-source) · [MIT license](LICENSE)

![Alpine Ty with sample SSH and SFTP profiles and the quick connect field](docs/images/alpty.png)

Alpine Ty opens in English. Select **Deutsch** in the top bar or under **Settings → Language**. Your choice is saved on this device. The screenshot uses example hosts.

[Moving from MobaXterm](docs/Migration.md) · [Preview the color schemes](docs/images/themes.png) · [Header logos](#header-logos)

**New in 0.7.0** · [Two-pane SFTP](#working-with-remote-files), saved SSH tunnels, vault passwords for RDP, [parameterized macros](docs/Macros.md), offline tab restore and [custom terminal colors](#color-schemes). See the [delivery plan and remaining work](MASTERPLAN.md).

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

### SSH jump hosts

For SSH, SFTP or X11, enable **Use an SSH jump host**. Enter the first server you reach from this computer, then use **Add jump host** for each subsequent hop, up to five in total. The arrows change the order. Set a username and choose the SSH agent, a password or a vault entry for each hop. Verify the fingerprint of every server, including the destination.

Existing single-hop profiles still work. An Alpine Ty session backup preserves the route and excludes secrets and vault references. Check authentication at every hop after importing. Recreate routes manually for MobaXterm bookmarks.

## Working with remote files

With focus on a name, use **↑**, **↓**, **Home** and **End** in either file pane. **Enter** opens a folder or starts the file's transfer flow. **Backspace** returns to the parent folder within the allowed location.

Click **SFTP files** in an SSH tab or start an SFTP session. Use **Choose local folder** to open a second pane. Drag files or folders between panes and check the destination before confirming. Use **SHA-256** for an extra check before each file reaches its final name. Upload verification reads back the file over SFTP and roughly doubles transfer traffic.

![Two-pane SFTP view showing two selected example files, their owners, groups and permissions](docs/images/sftp.png)

Select several remote items to rename, delete or change permissions together. **F2** starts rename, **Alt+Enter** opens permissions and **Delete** requests deletion. Permission changes apply only to the selected entries. Removing owner read or directory search access can prevent subsequent changes from this client.

- **Upload** lets you pick several local files. You can also drop files into the SFTP pane and confirm the host, folder and filenames.
- **Upload folder** opens the native folder picker. **Download folder** copies a remote folder. To mix files and folders, check the items and use **Download selected**. Review the destination and names before confirming. Folder copies include hidden files and empty subfolders.
- **Transfers** shows progress per item. Cancel an item or the queue. Existing destinations are never merged or overwritten. Check for partial remote contents before retrying an interrupted upload. Automatic resume is unavailable.

The limits per folder are 10,000 entries, 64 levels and 1 TiB in total. Links and special files stop that folder. Individual file downloads require a filesystem with hard links. See [folder limits and recovery](docs/Migration.md#folder-transfers).

If your shell reports its working directory via OSC 7, the terminal icon jumps there once. Enable **Follow terminal folder** to keep the listing in sync. Browsing to another folder turns following off.

Choose **Edit file** for regular UTF-8 text files up to 1 MiB. Use **⌘F** or **Ctrl+F** to find text. **Save** asks before replacing the original. **Save a copy** opens the new file in the same folder and leaves the original intact. If disconnected, use **Copy text** before closing the editor.

Replacement needs server support for atomic rename. It creates a new inode and can lose access control lists (ACLs) and extended attributes. A concurrent edit after the last check can be lost. See [editor limits](docs/Migration.md#editing-remote-files) before changing shared files.

## Working across terminals

**From source** · In **Sessions**, choose **Open in split view** next to a folder. Pick two to eight profiles and select **Open offline**. Each pane waits for you to connect it. The current filter applies to subfolders too.

**Copy all output** in the tab menu or command palette copies the chosen terminal's current screen and scrollback after confirmation. Check for sensitive output before sharing it. **Connection log** in the SSH, SFTP or X11 pane shows up to 100 timed connection events without shell content. Use **Cancel connection** during login or **Reconnect now** during the retry countdown.

**Local development build** · Right-click a connected terminal and choose **Duplicate in split view** to open a second shell with the same profile. SSH prompts for a fresh connection. Use **Restart session** to reconnect a closed tab. Serial devices cannot be duplicated.

Under **Settings → Sessions and security**, turn on **Restore tabs and layout on startup** to keep the order, names, labels and layout of up to 128 local and saved-profile tabs. Restored tabs open offline. Select **Connect** on each tab when ready. Terminal output, running processes and unsaved connections are excluded.

Right-click a tab or press **Shift+F10** on its title to rename, duplicate, color, move or close it. **Arrange split view** offers grid, side-by-side and stacked layouts for up to eight panes.

- **Duplicate active tab** starts a fresh session from the current profile. A **New output** indicator on a hidden terminal clears when you view it.
- **Review paste** appears for pasted text and snippets containing line breaks, tabs or hidden control characters. Check the target and the marked characters. A trailing newline can execute a command. A shortened preview still sends the entire text.
- **Send to multiple terminals** accepts one printable line of up to 4 KiB. Choose **Visible**, **All** or individual terminals. **Keep targets for the next command** retains the selection after success and resets both the text and Enter. Review each command and its destinations. An interrupted write may have arrived. Only untouched terminals remain selected after a partial failure.
- Under **Settings → Terminal highlights**, enable **Highlight keywords**. Enter comma-separated words or phrases for errors, warnings and successes. Matching ignores case and applies to the visible normal terminal screen.
- **Linux status** shows load averages, used and total RAM, and uptime in SSH and X11 tabs. The switch is off by default. While the pane is visible, it reads three files under `/proc` over SFTP every 15 seconds. The server must expose these files to your account.

## Terminal macros

**Local development build** · [Run a macro on two to eight terminals](docs/Macros.md#run-on-several-terminals) with one set of parameters. Per-step output checks must succeed on each terminal before the group advances. Try the [POSIX and PowerShell examples](docs/examples/Group-check.macros.json) on shells of the same type.

[Download two sample macros](https://github.com/hackit90/alpty/releases/download/v0.7.0/Alpine-Ty-0.7.0-macros.json) · [Preview the macro library](docs/images/macros.png)

1. Open a terminal and choose **Macros → Record macro** with that terminal selected. Submit one command at a time in **Macro command**. Each submission sends Enter to the live terminal immediately. The draft captures only commands submitted from that field. Keep passwords and tokens out of it.
2. Choose **Stop recording**. Review the draft, adjust text, Enter and delays, then choose **Save macro**. The local library and exported JSON are outside the vault.
3. To load a file, choose **Import macros** or drop one file into **Macros**. Inspect each entry, then choose **Import selected**. Import never runs commands. Alpine Ty accepts its own JSON and a limited set of printable MobaXterm commands, Enter and delays from the `[Macros]` section of `.mxtmacros` or `.ini` files. [Formats and examples](docs/Macros.md)
4. Use **Insert snippet** in the editor to copy a single-line snippet into the macro. Use `%project%` to request a value at playback. The timer icon adds a literal output check after a step. A missing match stops playback after 30 seconds.
5. Choose your target terminal and **Run**. Check the address and steps. **Confirm each step** is on by default and skips delays. Timed playback follows delays and any explicit output checks. A text match can be a command echo. Press **Esc** to stop future steps. Switching away or disconnecting also stops playback. Commands already sent may still run.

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
| Duplicate in split view | ⌘⇧P | Ctrl+Shift+P |
| Restart a closed session | ⌘⇧Enter | Ctrl+Shift+Enter |
| Split with a local terminal | ⌘D | Ctrl+D |
| Arrange split view | ⌘⇧S | Ctrl+Shift+S |
| Find in terminal | ⌘F | Ctrl+F |
| Toggle SFTP browser | ⌘⇧E | Ctrl+Shift+E |
| Macros | ⌘⇧Y | Ctrl+Shift+Y |
| Record macro in the active terminal | ⌘⇧G | Ctrl+Shift+G |
| Insert snippet | ⌘⇧O | Ctrl+Shift+O |
| Select terminals for broadcast | ⌘⇧M | Ctrl+Shift+M |
| Lock an open vault | ⌘⇧X | Ctrl+Shift+X |
| Toggle sidebar | ⌘B | Ctrl+B |
| Reset terminal font size | ⌘0 | Ctrl+0 |

When typing in a Windows shell, add **Shift** to unshifted Ctrl combinations except Ctrl+Tab. This preserves shell controls such as Ctrl+D. In remote desktops, the remote computer receives the keystrokes. Session menus support Shift+F10, arrow keys, Home, End and Escape. Shortcut matching uses the MIT-licensed [tinykeys](https://github.com/jamiebuilds/tinykeys) library.

![Searchable shortcut reference](docs/images/shortcuts.png)

## Color schemes

Use the palette menu in the top bar to change colors while a terminal or recording is open. The change takes effect immediately and Alpine Ty remembers it. **System** is the default on a new installation and follows the OS with **Light** or **Graphite**. **Settings → Color scheme** previews eleven choices including **Neon**, **Fjord**, **Rose**, **Frost** and **High contrast**. Existing choices are preserved.

Use **Settings → Terminal → Customize colors** to edit the terminal palette or import Windows Terminal JSON or an RGB `.itermcolors` file up to 256 KiB. The override applies to live terminals and recording playback. Reset it to follow the app colors again. Adjust **Line spacing** independently.

## Header logos

**Ascent** is the app icon and default header logo. Choose **Settings → Header logo** to switch to **Original** or another design. A header change leaves the installed icon in place. [Download all five logos for 0.7.0](https://github.com/hackit90/alpty/releases/download/v0.7.0/Alpine-Ty-0.7.0-logos.zip).

![The five header designs, from left to right Ascent, Glacier, Signal, Dusk and Traverse](docs/images/marks.png)

## Features in 0.7.0

- **Sessions** support folders, tags, favorites and an optional history. Import MobaXterm bookmarks, PuTTY registry exports, [session XML](docs/Migration.md#session-xml) and explicit OpenSSH host entries. Review the preview warnings. MobaXterm gateways require manual setup before connecting. JSON backups omit vault references, secrets and automatic reconnect settings.
- **SSH tunnels** support local forwarding, remote forwarding between loopback addresses and a local SOCKS5 proxy with password authentication (TCP only). Use **Save tunnel** on an active connection to a saved profile. Local and remote forwards can reopen after automatic SSH reconnect in the same tab if the verified route still matches. New tabs start with listeners closed. SOCKS5 requires a fresh password. The traffic counters measure payload bytes since the listener opened.
- **X11** runs a sandboxed WebAssembly X server in each X11 tab. Enable X11 forwarding and install `xauth` on the SSH server. Alpine Ty opens no local X11 port and needs no XQuartz. Use only trusted apps because windows in a tab share a display.
- **Vault** stores passwords and keys using Argon2id and AES-256-GCM. Generate Ed25519, ECDSA P-256/P-384/P-521 or RSA 3072/4096 keys, or import OpenSSH, PEM and PuTTY PPK files. The native backend enforces idle lock. **Vault → Change password** re-encrypts the collection after checking the current password. Profiles, snippets, macros and recordings are outside the encrypted vault.
- **Terminals** support explicit multi-session input, reusable snippets, output recording and local playback in asciicast v2 format. Recordings may contain sensitive output.
- **Other protocols** include serial and plaintext Telnet. The serial dialog refreshes the port list and lets you choose CR, LF or CRLF for Enter. **Send break** requests confirmation before a 250 ms signal. Mosh requires installed tools on both computers. Some diagnostics also require system utilities.

### Remote desktops

RDP and VNC open in tabs by default. Choose **Open in an external client** to use an installed client instead.

#### RDP

Embedded RDP requires TLS and Network Level Authentication (NLA) with NTLM. Enter a username or `DOMAIN\user` and either enter a password or select **Authentication → Vault**. For an untrusted certificate, verify its SHA-256 fingerprint independently before choosing **Trust once**. Choose **Remote keyboard layout** for this connection. Options include the server default, German or French for Switzerland, German for Germany, and US or UK English.

- **Send keyboard shortcut** sends combinations such as Ctrl+Alt+Delete to the remote computer.
- **Remote resolution** requests a display size and optional DPI scaling from the server. It requires Display Control. **Fit to pane** scales only the local view.
- **RDP clipboard** requires server clipboard redirection. Use **Read text**, review the preview and choose **Copy text**. To send Unicode text, enter up to 64 KiB and choose **Share text**. The server can fetch it once within 60 seconds, potentially as soon as you share it. Use **Revoke** to withdraw an unclaimed offer. The local clipboard is never synchronized automatically.

These tools are disabled in view-only mode. Server policy can restrict them. RD Gateway, Kerberos-only authentication, audio, drive redirection and clipboard transfers of files or images are unavailable.

#### VNC

Classic VNC leaves the desktop unencrypted. Create a local forward under **SSH tunnels**, then choose **Use an active SSH tunnel** in VNC. Confirm each direct connection, including loopback. Saved profiles retain the address only. Reconnect manually and choose the active forward again.

Use **VNC clipboard** to send or copy text manually. The limit is 16 KiB per message. Outgoing text must fit Latin-1. View-only sessions disable the clipboard.

### Automatic reconnect

Enable **Reconnect automatically** to retry a dropped connection after delays of 2, 4 and 8 seconds by default. For SSH, SFTP and X11, set **SSH timing** to change the initial delay (1–60 seconds) and keepalive (0–300 seconds, 0 disables it). The retry delay doubles each time. Authentication and host identity errors stop retries.

- SSH, SFTP and X11 require an SSH agent or unlocked vault at every hop and at the destination, without an extra passphrase. Alpine Ty opens a new session without replaying commands.
- With this option enabled, embedded RDP retains a manually entered password in process memory until the session ends. A vault login requires an unlocked vault at each retry. Retries require the exact same server certificate. Reconnect manually after a certificate renewal.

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

For a [native macOS SSH and SFTP test](docs/NativeSSH.md), run the built frontend in a separate Tauri test profile against an ephemeral SSH server. The server checks deliveries to all eight sessions, the file contents and reconnect behavior.

## License

The project's own code is available under the [MIT license](LICENSE). Dependencies retain their respective licenses. The installers include [frontend notices](apps/desktop/ui/public/THIRD-PARTY-UI.txt) and [Rust dependency notices](apps/desktop/src-tauri/THIRD-PARTY-RUST.txt).
