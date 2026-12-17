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

This overview compares selected workflows in the [MobaXterm feature list](https://mobaxterm.mobatek.net/features.html) and [user guide](https://mobaxterm.mobatek.net/documentation.html) with Alpine Ty 0.4.0. Compatibility depends on your server and configuration.

| Workflow | Alpine Ty 0.4.0 | What to check |
| --- | --- | --- |
| SSH and terminal tabs | SSH, local shell, search, up to eight split panes | The local shell uses tools already installed on your computer. |
| File transfer alongside SSH | Integrated SFTP browser, upload, download, rename, create and delete | Use the terminal-directory button if your shell reports a path via OSC 7. There is no desktop drag-and-drop transfer. |
| Several terminals at once | Broadcast to explicitly selected terminals | Review targets before each send. Snippets insert text and do not replay mouse actions. |
| RDP | Embedded IronRDP with TLS and NLA using NTLM | RD Gateway, Kerberos-only servers, audio, clipboard and drive redirection are unsupported. |
| VNC | Embedded noVNC over RFB with a local SSH tunnel selector | Confirm each direct connection, including loopback. Saved profiles retain the address only. Choose the active forward again when reconnecting. Reconnect manually. Clipboard sharing is unavailable. |
| Remote graphical applications | Sandboxed WebAssembly X server per X11 tab, over SSH only | The SSH server needs X11 forwarding and `xauth`. No XQuartz or local X11 port is required. |
| SSH gateway and port forwarding | One manually configured jump host, local and remote forwarding, authenticated SOCKS5 | Recreate tunnels after reconnecting. Jump host chains are unsupported. |
| Other connections | Serial, Telnet and Mosh | Telnet uses plaintext. Mosh requires installed tools on both ends. FTP and XDMCP are unavailable. |
| Credentials and history | Local encrypted vault, optional history, output recordings | Profiles, snippets and recordings are outside the vault. Recordings start only after confirmation and may contain sensitive output. |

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
