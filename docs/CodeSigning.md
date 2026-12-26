# Code signing policy

Download Alpine Ty from [GitHub Releases](https://github.com/hackit90/alpty/releases). Each installer has a SHA-256 file. Verify the signature as well as the checksum.

## Windows

From version 0.8.0, Alpine Ty requires a trusted Authenticode signature and timestamp on both the MSI and the installed `alpty.exe`. Earlier Windows installers were unsigned.

For releases signed through the SignPath Foundation program, the following credit applies.

> Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org/).

In **Properties → Digital Signatures**, select the signature and open **Details**. Windows must report a valid signature. The expected publisher for Foundation builds is **SignPath Foundation**. Stop if the signature is missing or invalid.

## Maintainers and approval

- **Author, committer and reviewer** · [hackit90](https://github.com/hackit90) reviews contributions from outside the project, including build and release changes.
- **Release approver** · [hackit90](https://github.com/hackit90) checks the source revision and build before manually approving each signing request. Access to GitHub and SignPath requires multi-factor authentication.

[GitHub Actions](../.github/workflows/windows.yml) builds the installer from the public repository. The [signing configuration](../.github/signpath/windows-msi.xml) covers Alpine Ty and its installer. The signed build must pass installation, launch and removal checks before publication.

## macOS

The universal app and disk image for 0.8.1 are signed with Apple Developer ID and notarized by Apple. Keep Gatekeeper enabled when installing.

## Privacy policy

Alpine Ty has no analytics or account service. It connects to hosts and services you select, including saved connections configured to reconnect automatically. Terminal input, commands and file transfers go to those destinations. The Git view reads local repositories without fetching from a remote.

Sessions, settings, host keys and the encrypted vault stay on the device. You choose where to save session exports, recordings and vault backups. Removing the app keeps this data.

Windows uses [Microsoft Edge WebView2](https://learn.microsoft.com/microsoft-edge/webview2/concepts/data-privacy). The installer can download the runtime from Microsoft if it is missing. Runtime installation and updates are subject to the [Microsoft Privacy Statement](https://privacy.microsoft.com/privacystatement).

## Uninstall

On Windows, quit Alpine Ty, open **Settings → Apps → Installed apps**, select **Alpine Ty** and choose **Uninstall**. On macOS, quit the app and move it from Applications to the Trash. For a Homebrew installation, run `brew uninstall --cask hackit90/alpty/alpty`.
