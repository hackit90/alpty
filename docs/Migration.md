# Moving from MobaXterm to Alpine Ty

## Import a copy of your bookmarks

1. Keep your existing configuration and export a copy of the sessions you want to move.
2. In Alpine Ty, choose **Import** and open the local `.mxtsessions`, `.moba` or `.ini` file. Review the names, folders and protocols in the preview.
3. **Select all without warnings** applies only to supported entries with no detected omissions. Read the warnings for other sessions. You must check those entries individually. Unsupported protocols are skipped.
4. Check the original route. Imported bookmarks connect directly by default. Leave entries unchecked if you cannot reproduce a required proxy, gateway or TLS tunnel.
5. If SSH, SFTP or X11 requires one SSH gateway, edit the imported profile before connecting. Select **Use an SSH jump host**, enter its address, port and username, then choose a separate password, SSH agent or vault entry. Check the destination and its authentication method. Verify both host fingerprints independently on first use.

The parser recognizes some export layouts. Absence of a warning does not guarantee equivalent settings. Check your original profile if you rely on routing, startup scripts, key paths or forwarding. Passwords and saved commands are excluded. Repeated imports skip exact duplicates. Keep backup files private.

![Import preview with example profiles showing two omitted routes and one unsupported session](images/import.png)

## Workflow comparison

The table maps everyday tasks from the [MobaXterm feature list](https://mobaxterm.mobatek.net/features.html) and [user guide](https://mobaxterm.mobatek.net/documentation.html) to Alpine Ty 0.5.0. Start with a test session and a disposable file.

| MobaXterm workflow | In Alpine Ty 0.5.0 | What to check |
| --- | --- | --- |
| SSH tabs and local shell | Search, split up to eight panes, duplicate a tab with ⌘⇧U or Ctrl+Shift+U | A duplicate starts a fresh session from the same profile. Local commands depend on the tools installed on your computer. |
| Graphical SSH browser | Filter the SFTP listing, drop files to upload, download selected files, rename, create folders and delete entries | Dragging works from the desktop into the pane. Downloads use a folder picker. Folder transfers, SCP fallback and transfer resume are unavailable. |
| MobaTextEditor | Choose **Edit file** beside a remote filename | Regular UTF-8 files up to 1 MiB. See [replacement limits](#editing-remote-files). |
| MultiExec | **Send to multiple terminals** sends a single reviewed message to selected sessions | Each send requires confirmation. There is no live keystroke mirroring. |
| Macros | Save reusable text as snippets. Record terminal output for playback. | Output recordings cannot replay commands on a server. Input macro recording is unavailable. |
| Terminal coloring | Enable **Settings → Terminal highlights → Highlight keywords** | Use comma-separated words and phrases. Matching ignores case. Highlighting skips alternate screens and has no custom syntax definitions. |
| Remote monitoring | Optional Linux status strip in SSH and X11 tabs | Load, memory and uptime require SFTP access to Linux procfs. Polling pauses when hidden and stops after an error. |
| RDP | Embedded IronRDP with TLS and NLA using NTLM | RD Gateway, Kerberos-only servers, audio, clipboard and drive redirection are unsupported. |
| VNC | Embedded noVNC over RFB with a local SSH tunnel selector | Confirm each direct connection, including loopback. Saved profiles retain the address only. Choose the active forward again when reconnecting. Reconnect manually. Text exchange is manual and limited to 16 KiB. Sending uses Latin-1. View-only mode disables the clipboard. |
| Remote graphical applications | Sandboxed WebAssembly X server per X11 tab, over SSH only | The SSH server needs X11 forwarding and `xauth`. No XQuartz or local X11 port is required. |
| SSH gateway and port forwarding | One manually configured jump host, local and remote forwarding, authenticated SOCKS5 | Recreate tunnels after reconnecting. Jump host chains are unsupported. |
| Other connections | Serial, Telnet and Mosh | Telnet uses plaintext. Mosh requires installed tools on both ends. FTP and XDMCP are unavailable. |
| Credentials and history | Local encrypted vault, optional history, output recordings | Profiles, snippets and recordings are outside the vault. Recordings start only after confirmation and may contain sensitive output. |

## Moving files alongside SSH

1. Open **SFTP files** with **⌘⇧E** or **Ctrl+Shift+E**. If your shell sends OSC 7 working-directory reports, the terminal icon jumps to its folder once. Enable **Follow terminal folder** to follow subsequent reports. This option is off by default. Browsing manually turns it off again. Only the path on the connected server changes.
2. Pick several files with **Upload** or drop files into the SFTP pane. Check the drop confirmation for the host, path and filenames. Click a remote filename to download it, or check several files and choose **Download selected**. Pick a local destination folder.
3. Expand **Transfers** to check each file or cancel queued and active work. A name collision leaves the existing file intact and the queue continues. Downloads require a local filesystem with hard links. After a disconnect, check both folders before requeuing unfinished files. An interrupted connection can leave a temporary `.alpty-*.part` file on the server.

## Editing remote files

Use **Edit file** and search with **⌘F** or **Ctrl+F**. The editor rejects symbolic links and binary files. It preserves an existing UTF-8 byte order mark and consistent line endings. Mixed line endings become LF on save.

**Save a copy** creates a new file in the same folder and makes it the active document. Use it when another writer may be working on the file or when metadata matters. If the connection drops, use **Copy text** before closing to keep your draft.

**Save** asks for confirmation before replacing a file. Alpine Ty uploads a temporary file, checks the original contents and metadata again, and requests an atomic rename using the server's `posix-rename@openssh.com` extension. Replacement requires a writable folder, matching owner and group, and ordinary Unix permissions that allow owner writes. Special mode bits prevent replacement.

- The replacement has a new inode. Other hard links still refer to the previous contents. Access control lists (ACLs) and extended attributes may be lost.
- The editor cannot lock the file between the final check and rename. A concurrent write in that interval can be lost. Coordinate with other writers before replacing a shared file.

## Checking terminal input and output

Hidden terminals show a **New output** indicator until their pane becomes visible. When clipboard text or a snippet contains line breaks, tabs or hidden controls, **Review paste** marks those characters and shows the target. Check even a final newline, which can execute a command. Confirming a shortened preview sends the full text.

Use **⌘⇧M** or **Ctrl+Shift+M** to select the destination terminals. **Press Enter after sending** is off by default. Choose **Review input** and verify both the addresses and the message. A session change requires a fresh selection. Messages go to each terminal in sequence, so a failure can leave some destinations already updated.

## Check your first connection

Try a noncritical host first. Check the shell and SFTP account. For X11, run `xclock &` if installed. Only run trusted applications because all windows in the tab share one display.

For RDP, enter a username or `DOMAIN\user` and password. If the certificate is untrusted, compare the SHA-256 fingerprint with your administrator's copy before choosing **Trust once**. Both RDP and VNC offer **Open in an external client** for installed clients.

![SSH destination and jump host with independent sign-in settings and automatic reconnect enabled](images/jump.png)

## Recreate forwards

Open **SSH tunnels → New tunnel** and select an active SSH, SFTP or X11 connection.

- **Local** binds to loopback on your device. For classic VNC, which leaves the desktop unencrypted, forward `127.0.0.1:15900` to `localhost:5900` if VNC runs on the SSH server at port 5900. Choose that forward under **Use an active SSH tunnel** in VNC.
- **Remote** requests a loopback port on the server and forwards to loopback on your device. Use server port `0` for automatic allocation. Other users on the server may reach that port.
- **Dynamic** creates a local SOCKS5 proxy for TCP. Configure the client with username `alpty` and the unique password you set for the tunnel (12–255 UTF-8 bytes).

## Plan for disconnects

**Reconnect automatically** retries dropped connections after delays of 2, 4 and 8 seconds. Authentication or server identity errors stop retries. SSH, SFTP and X11 require an agent or unlocked vault at each hop without an extra passphrase. The new connection starts without replaying commands or reopening tunnels.

With automatic reconnect enabled, embedded RDP retains the password in process memory until the session ends. Retries require the exact same server certificate. After a certificate renewal, reconnect manually and verify the replacement.

## Choosing a header logo

**Settings → Header logo** offers **Original** and five new designs. [Download the five 0.5.0 designs](https://github.com/hackit90/alpty/releases/download/v0.5.0/Alpine-Ty-0.5.0-logos.zip).

![Header logos Ascent, Glacier, Signal, Dusk and Traverse](images/marks.png)
