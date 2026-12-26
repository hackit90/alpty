# Alpine Ty user guide

[Install Alpine Ty 0.8.1](../README.md#install) · [Import sessions](../README.md#moving-from-putty-or-mobaxterm) · [Deutsche Anleitung](Anleitung.md)

- [Connect over SSH](#connecting) · [Jump hosts](#ssh-jump-hosts) · [Reconnect](#automatic-reconnect)
- [Transfer and edit files](#working-with-remote-files) · [Arrange terminals](#working-across-terminals) · [Record macros](#terminal-macros)
- [Keyboard shortcuts](#keyboard-shortcuts) · [Color schemes](#color-schemes) · [Header logos](#header-logos)
- [Transfer vault entries](#transfer-vault-entries) · [Vault backups](#vault-backups) · [Local Git repositories](#local-git-repositories)
- [Tunnels, X11 and the vault](#connections-and-local-storage) · [RDP](#rdp) · [VNC](#vnc)

Alpine Ty opens in English. Select **Deutsch** in the top bar or under **Settings → Language**. The app remembers your choice on this device.

## Connecting

Press **⌘L** on macOS or **Ctrl+L** outside the terminal on Windows or Linux to focus **Quick connect**. Choose SSH, enter `alice@host.example.org:2222` and press Enter. Select password, private key, SSH agent, keyboard-interactive authentication or a vault entry. Confirm a new host fingerprint against a trusted source. Alpine Ty blocks changed keys.

If you change the host, port or username in the connection dialog, enter the password again or reselect the key file or vault entry. The entry remains in your vault.

The home view shows up to eight entries. Click **Name**, **Protocol** or **Folder** to sort them. **Show all** opens the full list.

![The Quick connect field above a list of saved sessions with sample hosts](images/alpty.png)

### SSH jump hosts

For SSH, SFTP or X11, enable **Use an SSH jump host**. Enter the first server you reach from this computer, then use **Add jump host** for each subsequent hop, up to five in total. The arrows change the order. Set a username and choose the SSH agent, a password or a vault entry for each hop. Verify the fingerprint of every server, including the destination.

Existing single-hop profiles still work. An Alpine Ty session backup preserves the route and excludes secrets and vault references. Check authentication at every hop after importing. Recreate routes manually for MobaXterm bookmarks.

## Working with remote files

Click **SFTP files** in an SSH tab or start an SFTP session. Use **Choose local folder** to open a second pane. Drag files or folders between panes and check the destination before confirming. Use **SHA-256** for an extra check before each file reaches its final name. Upload verification reads back the file over SFTP and roughly doubles transfer traffic.

![Two-pane SFTP view showing two selected example files, their owners, groups and permissions](images/sftp.png)

Focus a name in either pane and use **↑**, **↓**, **Home** and **End** to move. **Enter** opens a folder or starts a transfer. **Backspace** returns to the parent folder within the allowed location.

In the remote pane, **F2** starts rename, **Alt+Enter** opens permissions and **Delete** requests deletion. Select several remote items to rename, delete or change permissions together. Permission changes apply only to the selected entries. Removing owner read or directory search access can prevent subsequent changes from this client.

- **Upload** lets you pick several local files. You can also drop files into the SFTP pane and confirm the host, folder and filenames.
- **Upload folder** opens the native folder picker. **Download folder** copies a remote folder. To mix files and folders, check the items and use **Download selected**. Review the destination and names before confirming. Folder copies include hidden files and empty subfolders.
- **Transfers** shows progress per item and counts completed, failed and cancelled transfers separately. Cancel an item or the queue. Existing destinations are never merged or overwritten. Check for partial remote contents before retrying an interrupted upload. Automatic resume is unavailable.

The limits per folder are 10,000 entries, 64 levels and 1 TiB in total. Links and special files stop that folder. On macOS and Windows, individual downloads require hard links. On [Linux](Linux.md#desktop-integration), choose a filesystem with creation timestamps and atomic rename without replacement. See [folder limits and recovery](Migration.md#folder-transfers).

If your shell reports its working directory via OSC 7, the terminal icon jumps there once. Enable **Follow terminal folder** to keep the listing in sync. Browsing to another folder turns following off.

Choose **Edit file** for regular UTF-8 text files up to 1 MiB. Use **⌘F** or **Ctrl+F** to find text. **Save** asks before replacing the original. **Save a copy** opens the new file in the same folder and leaves the original intact. If disconnected, use **Copy text** before closing the editor.

Replacement needs server support for atomic rename. It creates a new inode and can lose access control lists (ACLs) and extended attributes. A concurrent edit after the last check can be lost. See [editor limits](Migration.md#editing-remote-files) before changing shared files.

## Working across terminals

In **Sessions**, choose **Open in split view** next to a folder. Pick two to eight profiles and select **Open offline**. Each pane waits for you to connect it. The current filter applies to subfolders too.

**Copy all output** in the tab menu or command palette copies the chosen terminal's current screen and scrollback after confirmation. Check for sensitive output before sharing it. **Connection log** in the SSH, SFTP or X11 pane shows up to 100 timed connection events without shell content. Use **Cancel connection** during login or **Reconnect now** during the retry countdown.

Right-click a connected terminal and choose **Duplicate in split view** to open a second shell with the same profile. SSH prompts for a fresh connection. Use **Restart session** to reconnect a closed tab. Serial devices cannot be duplicated.

Under **Settings → Sessions and security**, turn on **Restore tabs and layout on startup** to keep the order, names, labels and layout of up to 128 local and saved-profile tabs. Restored tabs open offline. Select **Connect** on each tab when ready. Terminal output, running processes and unsaved connections are excluded.

Right-click a tab or press **Shift+F10** on its title to rename, duplicate, color, move or close it. **Arrange split view** offers grid, side-by-side and stacked layouts for up to eight panes.

- **Duplicate active tab** starts a fresh session from the current profile. A **New output** indicator on a hidden terminal clears when you view it.
- **Review paste** appears for pasted text and snippets containing line breaks, tabs or hidden control characters. Check the target and the marked characters. A trailing newline can execute a command. A shortened preview still sends the entire text.
- **Send to multiple terminals** sends one line of up to 4 KiB. Choose **Visible**, **All** or individual terminals. Check the command and its destinations before confirming. [Try it with two terminals](../README.md#one-command-two-servers).
- **Keep targets for the next command** retains the selection after a successful send and clears the text and Enter option. A connection change stops further sends. After a partial failure, only untouched terminals remain selected. Check any terminal marked **Unconfirmed** before retrying. It may have received the command.
- Under **Settings → Terminal highlights**, enable **Highlight keywords**. Enter comma-separated words or phrases for errors, warnings and successes. Matching ignores case and applies to the visible normal terminal screen.
- **Linux status** shows load averages, used and total RAM, and uptime in SSH and X11 tabs. The switch is off by default. While the pane is visible, it reads three files under `/proc` over SFTP every 15 seconds. The server must expose these files to your account.

## Terminal macros

[Run a macro on two to eight terminals](Macros.md#run-on-several-terminals) with one set of parameters. Per-step output checks must succeed on each terminal before the group advances. Try the [POSIX and PowerShell examples](examples/Group-check.macros.json) on shells of the same type.

[Download two sample macros](https://github.com/hackit90/alpty/releases/download/v0.8.1/Alpine-Ty-0.8.1-macros.json) · [Preview the macro library](images/macros.png)

1. Open a terminal and choose **Macros → Record macro** with that terminal selected. Submit one command at a time in **Macro command**. Each submission sends Enter to the live terminal immediately. The draft captures only commands submitted from that field. Keep passwords and tokens out of it.
2. Choose **Stop recording**. Review the draft, adjust text, Enter and delays, then choose **Save macro**. The local library and exported JSON are outside the vault.
3. To load a file, choose **Import macros** or drop one file into **Macros**. Inspect each entry, then choose **Import selected**. Import never runs commands. Alpine Ty accepts its own JSON and a limited set of printable MobaXterm commands, Enter and delays from the `[Macros]` section of `.mxtmacros` or `.ini` files. [Formats and examples](Macros.md)
4. Use **Insert snippet** in the editor to copy a single-line snippet into the macro. Use `%project%` to request a value at playback. The timer icon adds a literal output check after a step. A missing match stops playback after 30 seconds.
5. Choose your target terminal and **Run**. Check the address and steps. **Confirm each step** is on by default and skips delays. Timed playback follows delays and any explicit output checks. A text match can be a command echo. Press **Esc** to stop future steps. Switching away or disconnecting also stops playback. Commands already sent may still run.

## Keyboard shortcuts

Open the keyboard icon or press **⌘⇧H** on macOS or **Ctrl+Shift+H** on Windows or Linux. Search by command or chord, such as `Cmd+Shift+J`. In the command palette, use ↑ and ↓ to select an action and Enter to run it.

| Action | macOS | Windows and Linux |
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

On Linux, **Ctrl+Shift+←** and **Ctrl+Shift+→** also switch tabs. In text fields they select words.

When typing in a Windows or Linux shell, add **Shift** to unshifted Ctrl combinations except Ctrl+Tab. This preserves shell controls such as Ctrl+D. In remote desktops, the remote computer receives the keystrokes. Session menus support Shift+F10, arrow keys, Home, End and Escape. Shortcut matching uses the MIT-licensed [tinykeys](https://github.com/jamiebuilds/tinykeys) library.

![Searchable shortcut reference](images/shortcuts.png)

## Color schemes

Use the palette menu in the top bar to change colors while a terminal or recording is open. The change takes effect immediately and Alpine Ty remembers it. **System** is the default on a new installation and follows the OS with **Light** or **Graphite**. **Settings → Color scheme** previews eleven choices including **Neon**, **Fjord**, **Rose**, **Frost** and **High contrast**. Existing choices are preserved.

Use **Settings → Terminal → Customize colors** to edit the terminal palette or import Windows Terminal JSON or an RGB `.itermcolors` file up to 256 KiB. The override applies to live terminals and recording playback. Reset it to follow the app colors again. Adjust **Line spacing** independently.

## Header logos

**Ascent** is the app icon and default header logo. Choose **Settings → Header logo** to switch to **Original** or another design. A header change leaves the installed icon in place. [View the five SVG designs](../apps/desktop/ui/public/marks).

![The five header designs, from left to right Ascent, Glacier, Signal, Dusk and Traverse](images/marks.png)

## Connections and local storage

- **Sessions** support folders, tags, favorites and an optional history. Import MobaXterm bookmarks, PuTTY registry exports, [session XML](Migration.md#session-xml) and explicit OpenSSH host entries. Review the preview warnings. MobaXterm gateways require manual setup before connecting.
- **Sessions → Export** writes hostnames, usernames and jump hosts to a plain-text JSON file. Passwords, private keys, vault references and automatic reconnect settings are excluded. [Review the profiles before importing](Migration.md#alpine-ty-session-backups) and check authentication for each destination and hop.
- **SSH tunnels** support local forwarding, remote forwarding between loopback addresses and a local SOCKS5 proxy with password authentication (TCP only). Use **Save tunnel** on an active connection to a saved profile. Local and remote forwards can reopen after automatic SSH reconnect in the same tab if the verified route still matches. New tabs start with listeners closed. SOCKS5 requires a fresh password. The traffic counters measure payload bytes since the listener opened.
- **X11** runs a sandboxed WebAssembly X server in each X11 tab. Enable X11 forwarding and install `xauth` on the SSH server. Alpine Ty opens no local X11 port and needs no XQuartz. Use only trusted apps because windows in a tab share a display.
- **Vault** stores passwords and keys using Argon2id and AES-256-GCM. Generate Ed25519, ECDSA P-256/P-384/P-521 or RSA 3072/4096 keys, or import OpenSSH, PEM and PuTTY PPK files. The native backend enforces idle lock. **Vault → Change password** re-encrypts the collection after checking the current password. Profiles, snippets, macros and recordings are outside the encrypted vault.
- **Terminals** support explicit multi-session input, reusable snippets, output recording and local playback in asciicast v2 format. Recordings may contain sensitive output.
- **Other protocols** include serial and plaintext Telnet. The serial dialog refreshes the port list and lets you choose CR, LF or CRLF for Enter. **Send break** requests confirmation before a 250 ms signal. Mosh requires installed tools on both computers. Some diagnostics also require system utilities.

## Transfer vault entries

Use **Import / Export** to add selected passwords and SSH keys to an existing vault. To move the entire collection to a new device, use a [vault backup](#vault-backups).

1. Unlock **Vault** and choose **Import / Export → Export entries**. Select the entries to transfer. Filtering keeps hidden rows selected. Check the full list under **Review selection**.
2. Re-enter your master password. Choose and confirm a different file password of at least 12 characters. Save the encrypted file with a new `.alptytransfer` name outside the app data folder. Share its password separately.
3. Unlock the destination **Vault** and choose **Import / Export → Import entries**. Enter the file password and select **Choose file and preview**. For a v2 `.alptyvault` backup, use the master password in effect when you made the backup.
4. Select the entries and choose **Import selected**. Each imported entry gets a new ID. Existing session links stay intact. Assign the new entries to the appropriate sessions.

The preview blocks matching IDs and entries with the same type, name and username, even if the passwords differ. Selective transfers support up to 1,000 entries and 32 MiB per file. Locking the vault clears the selection.

New or changed master passwords require at least 12 characters. A single repeated character is rejected. Existing passwords still work. Before deleting an entry, remove its links from saved sessions and jump hosts.

## Vault backups

A session export contains connection profiles. Back up the vault separately to keep passwords and private keys.

1. Unlock the vault, then choose **Backups → Back up vault**. Save the encrypted `.alptyvault` file outside the app data folder under a new name. Use a filesystem that supports hard links.
2. Under **Verify backup**, enter the master password in use when the copy was made. Select the file with **Choose and verify**. Alpine Ty authenticates the backup and reports its entry count. Your current vault stays in place. You can also verify a copy from the lock screen.
3. On a new device, open **Vault → Restore from backup** before creating a vault. Enter the backup password and select the file. Unlock the restored vault with that password.

Restoration stops if a vault already exists. If two instances edit the same vault, lock and reopen the stale instance before retrying. Do not delete the existing vault to test a backup.

Backups use the encrypted v2 format. Older vaults upgrade on their next successful save. A password change leaves existing backups protected by their original password. The size limit for an encrypted vault is 32 MiB.

## Local Git repositories

Open **Git → Choose repository** and pick the working directory that contains `.git`. **Refresh** reads the branch, status and history from disk. Ahead and behind counts use the local upstream reference from your last fetch. Click a short commit ID to copy its full value.

The view lists up to 250 changed paths and 20 commits. Staged and unstaged edits can appear on the same row. Untracked directories are grouped. Ignored paths and submodule contents are excluded. The app uses [git2-rs](https://github.com/rust-lang/git2-rs) with [libgit2](https://github.com/libgit2/libgit2) locally. It does not fetch, stage or commit. **Close repository** clears the folder selection. It also clears when Alpine Ty quits.

## Remote desktops

RDP and VNC open in tabs by default. Choose **Open in an external client** to use an installed client instead.

### RDP

Embedded RDP requires TLS and Network Level Authentication (NLA) with NTLM. Enter a username or `DOMAIN\user` and either enter a password or select **Authentication → Vault**. For an untrusted certificate, verify its SHA-256 fingerprint independently before choosing **Trust once**. Choose **Remote keyboard layout** for this connection. Options include the server default, German or French for Switzerland, German for Germany, and US or UK English.

- **Send keyboard shortcut** sends combinations such as Ctrl+Alt+Delete to the remote computer.
- **Remote resolution** requests a display size and optional DPI scaling from the server. It requires Display Control. **Fit to pane** scales only the local view.
- **RDP clipboard** requires server clipboard redirection. Use **Read text**, review the preview and choose **Copy text**. To send Unicode text, enter up to 64 KiB and choose **Share text**. The server can fetch it once within 60 seconds, potentially as soon as you share it. Use **Revoke** to withdraw an unclaimed offer. The local clipboard is never synchronized automatically.

These tools are disabled in view-only mode. Server policy can restrict them. RD Gateway, Kerberos-only authentication, audio, drive redirection and clipboard transfers of files or images are unavailable.

### VNC

Classic VNC leaves the desktop unencrypted. Create a local forward under **SSH tunnels**, then choose **Use an active SSH tunnel** in VNC. Confirm each direct connection, including loopback. Saved profiles retain the address only. Reconnect manually and choose the active forward again.

Use **VNC clipboard** to send or copy text manually. The limit is 16 KiB per message. Outgoing text must fit Latin-1. View-only sessions disable the clipboard.

## Automatic reconnect

A reconnecting SSH tab stays active until you cancel or the retry ends. Use **Reconnect now** to skip the countdown. The app asks before closing a window with an active retry.

Enable **Reconnect automatically** to retry a dropped connection after delays of 2, 4 and 8 seconds by default. For SSH, SFTP and X11, set **SSH timing** to change the initial delay (1–60 seconds) and keepalive (0–300 seconds, 0 disables it). The retry delay doubles each time. Authentication and host identity errors stop retries.

- SSH, SFTP and X11 require an SSH agent or unlocked vault at every hop and at the destination, without an extra passphrase. Alpine Ty opens a new session without replaying commands.
- With this option enabled, embedded RDP retains a manually entered password in process memory until the session ends. A vault login requires an unlocked vault at each retry. Retries require the exact same server certificate. Reconnect manually after a certificate renewal.

Test your workflow on a noncritical system first. See the [migration guide](Migration.md) for more limitations and setup examples.
