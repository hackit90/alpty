# Moving from MobaXterm to Alpty

## Import a copy of your bookmarks

1. Keep your existing configuration and export a copy of the sessions you want to move.
2. In Alpty, choose **Import** and open the local `.mxtsessions`, `.moba` or `.ini` file. Review the names, folders and protocols in the preview.
3. **Select all without warnings** applies only to supported entries with no detected omissions. Read the warnings for other sessions. You must check those entries individually. Unsupported protocols are skipped.
4. Leave an entry unchecked if it depends on a gateway, proxy or TLS tunnel. Alpty would connect directly to the destination. A direct route may be inappropriate even when the host is reachable.
5. Open an imported profile, verify its destination, choose an authentication method and check the host fingerprint against a trusted source before connecting.

The parser recognizes some export layouts. Absence of a warning does not guarantee equivalent settings. Check your original profile if you rely on routing, startup scripts, key paths or forwarding. Passwords and saved commands are excluded. Repeated imports skip exact duplicates. Keep backup files private.

![Import preview with example profiles showing two omitted routes and one unsupported session](images/import.png)

## Workflow comparison

This comparison uses the [MobaXterm feature list](https://mobaxterm.mobatek.net/features.html) and [user guide](https://mobaxterm.mobatek.net/documentation.html) alongside the behavior of Alpty 0.2.2. It is a feature review, not a live interoperability test.

| Workflow | Alpty 0.2.1 | What to check |
| --- | --- | --- |
| SSH and terminal tabs | SSH, local shell, search, up to eight split panes | The local shell uses tools already installed on your computer. |
| File transfer alongside SSH | Integrated SFTP browser, upload, download, rename, create and delete | Use the terminal-directory button if your shell reports a path via OSC 7. There is no desktop drag-and-drop transfer. |
| Several terminals at once | Broadcast to explicitly selected terminals | Review targets before each send. Snippets insert text and do not replay mouse actions. |
| Desktop sessions | RDP and VNC launch installed clients | These desktops do not appear inside Alpty tabs. |
| Remote graphical applications | X11 forwarding through OpenSSH | Install an X server separately. Mosh also requires separate tools. |
| SSH gateway and port forwarding | Local forwarding bound to loopback | No built-in jump host, reverse tunnel or dynamic SOCKS proxy. |
| Other connections | Serial and Telnet | Telnet uses plaintext. FTP, XDMCP and embedded server daemons are outside this release. |
| Credentials and history | Local encrypted vault, optional history, output recordings | Profiles, snippets and recordings are outside the vault. Recordings start only after confirmation and may contain sensitive output. |

## Verify the first connection

Try a noncritical host first. Check that SFTP opens in the intended account, that the expected shell starts and that any local forwards work. Closing the session closes its forwards. Reconnect manually after a disconnect.
