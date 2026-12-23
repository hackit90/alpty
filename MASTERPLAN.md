# Alpine Ty 0.8.0 delivery plan

[User guide](docs/Guide.md) · [Deutsche Anleitung](docs/Anleitung.md) · [Packaging](docs/Packaging.md)

## Release requirements

- **macOS** · Sign the universal app and DMG for Apple Silicon and Intel with Developer ID. Obtain Apple notarization and validate the stapled ticket before publishing. Use the final DMG’s SHA-256 for Homebrew.
- **Windows x64** · [Windows CI](.github/workflows/windows.yml) tests MSI and NSIS installation and startup on a fresh runner. Publish only the MSI after verifying timestamped Authenticode signatures on both the installer and the installed executable. See the [code signing policy](docs/CodeSigning.md).

The app keeps profiles and vault data in `io.github.hackit90.alpty`. The executable and Homebrew cask retain the name `alpty`.

## Features and open checks

| Area | Implemented in 0.8.0 | Limits and further checks |
| --- | --- | --- |
| M1 · Desktop | Tauri 2, local settings, English and German | Measure startup on physical Macs and Windows PCs. |
| M1S · Security | Host key checks, bounded imports and atomic vault saves across app instances | Test power loss during writes. Arrange an independent security review. |
| M2 · SSH | Up to five jump hosts, interactive login, per-tab logs, login cancellation and retries | Test sleep, network changes and MFA. Agent forwarding is unavailable. |
| M3 · Files | [Two-pane SFTP](docs/Guide.md#working-with-remote-files), keyboard navigation, folder transfers, optional SHA-256 checks and remote editing | Interrupt a 10 GB transfer. SCP fallback and automatic resume are unavailable. Concurrent edits can still be lost. |
| M4 · Vault | Password rotation, native idle lock, SSH keys and [encrypted backups with verification](docs/Guide.md#vault-backups) | The vault limit is 32 MiB. Restore only runs when no vault exists and leaves the restored vault locked. |
| M5 · Tunnels | Saved forwards, optional restoration on the same verified SSH route and traffic counters | Benchmark sustained throughput. New tabs start with listeners closed. SOCKS5 requires a fresh password. |
| M6 · Migration | [Import preview](docs/Migration.md) for MobaXterm, PuTTY, explicit OpenSSH hosts and session XML | Recreate gateways manually. Imports exclude saved passwords and startup commands. |
| M7 · RDP | TLS/NLA with NTLM, certificate checks, reconnect, display controls and explicit text sharing | Check Windows Server, Windows 11 and xrdp. RD Gateway, Kerberos-only login and drive redirection are unavailable. |
| M8 · VNC | Embedded viewer, SSH tunnel selection, view-only mode and manual text clipboard | Check vendor and clipboard compatibility. Classic VNC leaves the connection unencrypted. |
| M9 · Serial | Device refresh, framing, flow control, line endings and confirmed Break | Test physical USB adapters. Mark/space parity and 1.5 stop bits are unavailable. |
| M10 · Diagnostics | TCP, DNS, traceroute, Whois and local connection tools | Check system utilities and resolver behavior on both platforms. |
| M11 · Automation | [Macros for one to eight terminals](docs/Macros.md), shared parameters, reusable steps and per-target results | Output checks wait for every target. A command echo can match even if the command fails. |
| M12 · Workspace | [Offline folder splits](docs/Guide.md#working-across-terminals), duplicate panes, confirmed output copies and reviewed commands with optional target reuse | Run eight panes under sustained load. Independent windows and arbitrary split trees remain open. |
| M13 · Appearance | System theme, eleven schemes, custom terminal palettes, keyboard controls and reduced motion | Audit keyboard access, contrast and screen readers across views. |
| M14 · X11 | One WebAssembly X server per X11 tab | Check more X applications. Only trusted apps should share a display. |
| M15 · Mosh | Launches an installed Mosh client | Verify roaming and UDP behavior across networks. |
| M16 · Distribution | macOS and Windows packaging, SHA-256 checksums and a CycloneDX inventory of both lockfiles | Verify each platform against the release requirements above. |
| M17 · Git | [Read-only local history](docs/Guide.md#local-git-repositories), staged and unstaged changes, commit ID copying | Up to 250 changed paths and 20 commits. Upstream counts reflect the last fetch. |

## How to check a release

1. Match the tag, Tauri, npm, Cargo and both lockfiles. Run the [build and test commands](README.md#build-from-source), Clippy and the [browser tests](apps/desktop/tests). The browser tests simulate native IPC.
2. Run the [native macOS SSH and SFTP test](docs/NativeSSH.md) on loopback. Expect eight SSH sessions, one reconnect and 26 received command lines. Check that disconnects stop group playback and changed host keys block login.
3. Use disposable vaults to test conflicting saves, interrupted writes, a lock during unlock and backup verification. Check that a restore cannot overwrite a vault and that a locked vault blocks RDP retries.
4. Restore tabs offline and check that no connection, shell or listener starts. Import a macro without running it. Cancel a transfer and check the destination after a checksum mismatch.
5. Verify the packaged versions, architectures, licenses, signatures and checksums. Compare the published files with the tested artifacts and check the Homebrew digest against the downloaded DMG.
