# Moving from MobaXterm to Alpine Ty

## Import a copy of your bookmarks

1. Keep your existing configuration and export a copy of the sessions you want to move.
2. In Alpine Ty, choose **Import** and open the local `.mxtsessions`, `.moba` or `.ini` file. Review the names, folders and protocols in the preview.
3. **Select all without warnings** applies only to supported entries with no detected omissions. Read the warnings for other sessions. You must check those entries individually. Unsupported protocols are skipped.
4. Check the original route. Imported bookmarks connect directly by default. Leave entries unchecked if you cannot reproduce a required proxy, gateway or TLS tunnel.
5. If the bookmark needs SSH jump hosts, recreate its route before connecting. For SSH, SFTP or X11 select **Use an SSH jump host** and enter the first address, port and username. Use **Add jump host** for each subsequent hop in travel order, up to five. The arrows reorder the route. Each hop needs separate password, SSH agent or vault settings. Verify every fingerprint, including the destination, against an independent source.

Check your original profile even if the preview shows no warnings, particularly if you use routing, startup scripts, key paths or forwarding. Session import excludes passwords and saved commands. Use [macro import](#bringing-over-macros) separately.

![Import preview with two omitted routes and one unsupported session](images/import.png)

## Alpine Ty session backups

**Sessions → Export** saves the connection profiles to a new JSON file. Keep it private. It lists hostnames and usernames for each destination and jump host in plain text. [Transfer passwords and SSH keys](Guide.md#transfer-vault-entries) separately.

Open the JSON file in **Import**. Review local shells, routes with jump hosts and name conflicts in the same folder individually. Alpine Ty skips exact duplicates and assigns new IDs to the imported sessions. Choose credentials for each destination and hop before connecting. Automatic reconnect stays off. A session file can contain up to 4,096 profiles and occupy up to 16 MiB.

## Session XML

Alpine Ty also accepts a small XML interchange format. Use the regular **Import** preview. The XML below defines one folder with two sessions.

```xml
<Sessions>
  <Folder name="Lab">
    <Session name="Build" protocol="ssh" host="build.example.org" port="22" username="alex"/>
    <Session name="Console" protocol="serial" port="COM5" baud="115200"/>
  </Folder>
</Sessions>
```

Supported protocols are SSH, SFTP, RDP, VNC, Telnet and serial. Use attributes only. Limits are 16 MiB, 4,096 sessions, 32 folder levels and 32 attributes per element. External entities, DTDs and processing instructions are rejected. Additional session attributes are discarded with a warning. Review name conflicts in the same folder individually. Selecting a conflict keeps both profiles unless they are exact duplicates. For MobaXterm, prefer its bookmark exports. Vendor-specific XML variants may differ.

## Workflow comparison

Compare your [MobaXterm features](https://mobaxterm.mobatek.net/features.html) and [settings](https://mobaxterm.mobatek.net/documentation.html) before switching. Try transfers with a disposable file.

| MobaXterm workflow | In Alpine Ty 0.8.1 | What to check |
| --- | --- | --- |
| SSH tabs and local shell | Search, split up to eight panes, duplicate a tab with ⌘⇧U or Ctrl+Shift+U | A duplicate starts a fresh session from the same profile. Local commands depend on the tools installed on your computer. |
| Graphical SSH browser | Upload and download files or nested folders, filter, rename, create folders and delete entries | Drop individual files or use the native picker for folders. No SCP fallback or automatic resume. |
| MobaTextEditor | Choose **Edit file** beside a remote filename | Regular UTF-8 files up to 1 MiB. See [replacement limits](#editing-remote-files). |
| MultiExec | **Send to multiple terminals** sends a single reviewed message to selected sessions | Each send requires confirmation. There is no live keystroke mirroring. |
| Macros | Record, edit and run a macro on one terminal or [up to eight at once](Macros.md#run-on-several-terminals) | Imported MobaXterm macros support printable input, Enter and delays. In Alpine Ty you can add parameters and output checks. |
| Terminal coloring | Enable **Settings → Terminal highlights → Highlight keywords** | Use comma-separated words and phrases. Matching ignores case. Highlighting skips alternate screens and has no custom syntax definitions. |
| Remote monitoring | Optional Linux status strip in SSH and X11 tabs | Load, memory and uptime require SFTP access to Linux procfs. Polling pauses when hidden and stops after an error. |
| RDP | Embedded IronRDP with TLS and NLA using NTLM, per-connection keyboard layout, remote shortcuts, manual Unicode clipboard and dynamic display settings | Server policies and channels determine available tools. RD Gateway, Kerberos-only servers, audio and drive or file redirection are unsupported. |
| VNC | Embedded noVNC over RFB with a local SSH tunnel selector | Confirm each direct connection, including loopback. Saved profiles retain the address only. Choose the active forward again when reconnecting. Reconnect manually. Text exchange is manual and limited to 16 KiB. Sending uses Latin-1. View-only mode disables the clipboard. |
| Remote graphical applications | Sandboxed WebAssembly X server per X11 tab, over SSH only | The SSH server needs X11 forwarding and `xauth`. No XQuartz or local X11 port is required. |
| SSH gateway and port forwarding | Up to five jump hosts, local and remote forwarding, authenticated SOCKS5 | Recreate the SSH route manually for MobaXterm bookmarks. Saved local and remote forwards support opt-in restoration after automatic reconnect in the same tab. |
| Other connections | Serial, Telnet and Mosh | Telnet uses plaintext. Mosh requires installed tools on both ends. FTP and XDMCP are unavailable. |
| Credentials and history | Local encrypted vault with [separate backups](Guide.md#vault-backups), optional history, output recordings | Profiles, snippets, macros and recordings are outside the vault. Recordings start only after confirmation and may contain sensitive output. |

## Bringing over macros

1. Keep a copy of the original file. Choose **Macros → Import macros** or drop one file in **Macros**. Alpine Ty accepts its own macro JSON and the `[Macros]` section in `.mxtmacros` and `.ini` files. Use UTF-8 or UTF-16 with a byte order mark. The MobaXterm reader supports a subset of printable character events, Enter and delays. An unknown action excludes that macro.
2. Expand each entry in **Review macro import**. Check the text, Enter actions and timing, then use **Import selected**. Import does not run commands. Duplicate names receive a numeric suffix. Export one macro or use **Export all** to save Alpine Ty JSON. Both the library and exported commands are outside the encrypted vault.
3. To recreate a macro, use **New macro**, or select a connected terminal and choose **Record macro**. Each submission from **Macro command** sends Enter immediately. Other terminal input is excluded. Avoid secrets. Choose **Stop recording**, inspect the draft, adjust delays and choose **Save macro**.
4. Choose **Run** for one terminal or **Run on multiple terminals** for two to eight. Verify the destinations and steps. **Confirm each step** skips delays and lets you send steps individually. Timed playback follows the delays. Both modes wait for any [output checks](Macros.md#parameters-and-output-checks) you added. **Esc** stops further sends. Check what already ran before retrying.

See [macro formats and examples](Macros.md) for compatibility details.

## Moving files alongside SSH

1. Open **SFTP files** with **⌘⇧E** or **Ctrl+Shift+E**. If your shell sends OSC 7 working-directory reports, the terminal icon jumps to its folder once. Enable **Follow terminal folder** to follow subsequent reports. This option is off by default. Browsing manually turns it off again. Only the path on the connected server changes.
2. Pick several files with **Upload** or drop files into the SFTP pane. Check the drop confirmation for the host, path and filenames. Click a remote filename to download it, or check several files and choose **Download selected**. Pick a local destination folder.
3. Expand **Transfers** to check each file or cancel queued and active work. A name collision leaves the existing file intact and the queue continues. For individual downloads, macOS and Windows require hard links. [Linux](Linux.md#desktop-integration) uses atomic rename without replacement. After a disconnect, check both folders before requeuing unfinished files. An interrupted connection can leave a temporary `.alpty-*.part` file on the server.

Use **Choose local folder** to grant access to a local tree for the current session. **Cmd+A** or **Ctrl+A** selects the filtered list and **Esc** clears it. Select up to 256 items for an operation. **Permissions for selected** changes ordinary mode bits from 000 to 777, without recursion. The server must grant read access to open regular files for the change. Links and special modes are excluded. A server-side rename or permission update can race another writer.

## Folder transfers

Use **Upload folder** to pick a local directory. Use **Download folder** beside a remote directory, or check any combination of files and folders and choose **Download selected**. Inspect the names, destination and host before confirming. The queue shows a scanning phase, item counts and the active path. A folder acts as one cancellable job.

- Hidden files and empty directories are included. Each folder is limited to 10,000 entries, 64 levels, 4,096 UTF-8 bytes per relative path and 1 TiB in total. A symbolic link, Windows junction, special file or unsafe name stops that folder. Use portable names. A collision on a case-insensitive or Unicode-normalizing filesystem can stop a copy.
- Alpine Ty creates a new folder without merging. It copies file contents and directory structure. It does not preserve timestamps, ownership, permissions, hard links, ACLs or extended attributes. Coordinate with other writers. SFTP v3 cannot lock a snapshot of the tree or prevent concurrent changes between checks and reads.
- Uploads create the remote folder before copying. If a transfer fails or is cancelled, the server keeps the partial folder, including any incomplete file. SFTP v3 cannot reliably identify a file replaced by another writer. Inspect the remote contents before choosing a fresh destination for a retry.
- Downloads use a private local `.alpty-….part` folder. The destination appears only after a successful copy and an exclusive rename. If Alpine Ty cannot verify the identity of staged items during cleanup, it leaves the folder for manual inspection. Check the warning in **Transfers**.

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

For an embedded RDP session, choose **Remote keyboard layout** at sign-in. **Send keyboard shortcut** can send Ctrl+Alt+Delete, Alt+Tab and other supported key combinations. **Remote resolution** with **Desktop scaling** requests a size and DPI change through Display Control. Use **Fit to pane** for local scaling.

**RDP clipboard** needs clipboard redirection. **Read text** previews remote text before **Copy text** changes your system clipboard. **Share text** offers up to 64 KiB of Unicode text to the server for one fetch within 60 seconds. A server may fetch it as soon as you share it. **Revoke** withdraws an unused offer. File and image transfers are unsupported. The RDP tools are unavailable in **View only** mode.

![SSH destination and jump host with independent sign-in settings and automatic reconnect enabled](images/jump.png)

## Recreate forwards

Open **SSH tunnels → New tunnel** and select an active SSH, SFTP or X11 connection.

- **Local** binds to loopback on your device. For classic VNC, which leaves the desktop unencrypted, forward `127.0.0.1:15900` to `localhost:5900` if VNC runs on the SSH server at port 5900. Choose that forward under **Use an active SSH tunnel** in VNC.
- **Remote** requests a loopback port on the server and forwards to loopback on your device. Use server port `0` for automatic allocation. Other users on the server may reach that port.
- **Dynamic** creates a local SOCKS5 proxy for TCP. Configure the client with username `alpty` and the unique password you set for the tunnel (12–255 UTF-8 bytes).

Use **Save tunnel** on an active listener associated with a saved profile. The definition includes the verified SSH route and omits passwords. Only local and remote forwards can opt into automatic restoration. Starting a new session requires opening saved listeners manually. A host key change at any hop blocks automatic restoration. Re-enter a SOCKS5 password on every start.

## Plan for disconnects

**Reconnect automatically** retries dropped connections after delays of 2, 4 and 8 seconds by default. **SSH timing** changes the first delay and keepalive across the route. Authentication or server identity errors stop retries. SSH, SFTP and X11 require an agent or unlocked vault at each hop and at the destination without an extra passphrase. The new connection starts without replaying commands.

With automatic reconnect enabled, embedded RDP retains manually entered passwords in memory until the session ends. Choose a vault password to look it up after certificate verification on each attempt. Retries require the exact same server certificate. After a certificate renewal, reconnect manually and verify the replacement.

## Choosing a header logo

**Ascent** is the packaged app icon and default header logo. **Settings → Header logo** also offers **Original** and four other designs. [View the five SVG designs](../apps/desktop/ui/public/marks).

![Header logos Ascent, Glacier, Signal, Dusk and Traverse](images/marks.png)
