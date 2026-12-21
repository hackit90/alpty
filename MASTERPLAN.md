# Alpine Ty delivery plan

[Multi-terminal commands and macros (German)](docs/Mehrere-Terminals.md) · [Native SSH and SFTP test](docs/NativeSSH.md)

The working tree after 0.7.0 adds reviewed group commands and macro playback, offline folder splits, reusable macro steps, session diagnostics, keyboard navigation in both file panes and confirmed terminal buffer copies. The release matrix below tracks the shipped version. A local loopback run now covers eight concurrent SSH sessions, output waits, an interrupted macro, cancellation during login, stale destination rejection and host key rotation. Sustained multi-hour load and physical USB tests remain separate checks.

The 0.7.0 release targets macOS on Apple Silicon and Intel, and Windows x64. The application runs locally and uses the existing `io.github.hackit90.alpty` data directory. The repository and Homebrew cask retain the name `alpty`.

Each row describes a working path and the remaining acceptance work. A loopback test exercises a local protocol implementation. A browser test exercises the UI with simulated native events. Both have narrower coverage than testing a real deployment.

| Milestone | Available in 0.7.0 | Remaining work or intentional limit |
| --- | --- | --- |
| M1 · Desktop | MIT, Tauri 2, local settings, English and German, macOS and Windows packaging | Measure cold launch on representative physical computers. |
| M1S · Security | Host checks, scoped local file access, native idle expiry, import limits, atomic storage, dependency inventory | Independent audit, sustained parser fuzzing, crash and power-loss campaigns. |
| M2 · SSH | Password, keys, agent, interactive prompts, five jump hosts with individual trust checks, per-profile keepalive and retry delay | Broader agent and MFA combinations, sleep and network changes on both operating systems. Agent forwarding is unavailable. |
| M3 · Files | [Dual-pane SFTP](docs/Migration.md#moving-files-alongside-ssh), reviewed drag and drop, per-file SHA-256 option, recursive queues, batch operations, permissions, OSC 7, text editor | Interrupted jobs require a fresh destination. SCP fallback, safe resume and a 10 GB interruption test remain open. Concurrent server changes can race the last check. |
| M4 · Vault | Argon2id, AES-256-GCM, password rotation, native idle lock, key import and six key-generation choices | OS Keychain and Credential Manager integration, protected entry export and independent cryptographic review. |
| M5 · Tunnels | Saved definitions bound to a profile and verified route. Opt-in restoration of local and remote forwards on same-tab SSH reconnect. Live payload counters. | Fresh sessions start with closed listeners. SOCKS5 needs a fresh password. Benchmark sustained throughput independently. |
| M6 · Migration | [Import preview](docs/Migration.md), conflict warnings, XML interchange, MobaXterm bookmarks, PuTTY registry exports and literal OpenSSH hosts | No generic proprietary XML compatibility. Includes, conditional SSH configuration, remote commands and automatic credential migration stay excluded. |
| M7 · RDP | In-tab TLS/NLA with NTLM, vault passwords, certificate checks, reconnect, display controls, layout shortcuts, explicit Unicode text sharing | Kerberos, RD Gateway, file clipboard and drive redirection. Verify performance and compatibility with real Windows Server editions, Windows 11 and xrdp. |
| M8 · VNC | Embedded noVNC, scaling, view only, direct-connection warning, SSH forward selection, manual text clipboard | Verify ARD, VeNCrypt, clipboard encoding and vendor interoperability on actual servers. |
| M9 · Serial | Device refresh, configurable speed, framing and flow control, CR/LF/CRLF, confirmed 250 ms Break | Test physical USB adapters. Mark/space parity and 1.5 stop bits are unavailable. |
| M10 · Diagnostics | Local network tools and resolver UI | Test OS-specific commands and resolver behavior on the target networks. |
| M11 · Automation | [Snippets, parameter prompts, recorded commands, delays and literal output waits](docs/Macros.md). Import and export. Local asciicast recording and playback. | Macro import accepts a documented subset. No secret expansion or background keystroke capture. |
| M12 · Workspace | Up to eight panes, three layout presets, tab order and labels, optional offline restore, reviewed multi-terminal sends | Independent windows, arbitrary split trees and sustained eight-pane load testing remain open. Broadcast requires a reviewed submission. |
| M13 · Appearance | System default, eleven schemes, high contrast, custom ANSI colors, Windows Terminal and iTerm2 palette import, keyboard controls and reduced motion | Full keyboard, assistive technology and contrast audit across all views. |
| M14 · X11 | One WebAssembly X server per tab over SSH with xauth | Check compatibility with broader X application sets. Use trusted applications within a shared display. |
| M15 · Mosh | Launches a separately installed Mosh client | Verify roaming and UDP behavior across real networks. |
| M16 · Distribution | [Universal DMG, Homebrew, Windows NSIS, checksums and CycloneDX inventory](docs/Packaging.md) | Ad-hoc macOS signature only. Developer ID distribution, notarization, Authenticode, MSIX/MSI and signed provenance remain open. |

## How to check a release

1. Run the [build and test commands](README.md#build-from-source) with both dependency lockfiles. Run Clippy with warnings denied. Check the [Rust tests](apps/desktop/src-tauri/src) and [browser scenarios](apps/desktop/tests) for the relevant protocol.
2. Verify that changing any SSH host key stops reconnect and tunnel restoration. Lock the vault between RDP attempts and verify that credentials stay unavailable. Interrupt a vault save and check the prior file.
3. Exercise transfers with a disposable directory. Cancel midway, replace a selected path and simulate a mismatched checksum. Inspect the destination for partial contents before retrying.
4. Reload with tab restoration on. The app must open no network connection, process or listener. Change and delete a saved profile and check its offline tab. Import a macro and verify that it sends nothing until reviewed.
5. Check package versions, architectures, notices and the Homebrew hash. Re-download the published asset set and match the SHA-256 files. Verify the Git tag against the merge commit and inspect the Windows build log.
