# Packaging Alpine Ty

Run `npm ci` in `apps/desktop` first. The npm, Rust and Tauri versions must match before tagging. Release builds contain a copy of the license and the third-party notices.

## Upgrading from Alpty

Version 0.4.0 changes the display name to **Alpine Ty**. The executable remains `alpty` and the app still reads its data from `io.github.hackit90.alpty`. Keep the `Alpty-` prefix on release downloads.

- **Homebrew** users can run `brew upgrade --cask hackit90/alpty/alpty`. The existing cask installs `Alpine Ty.app`.
- **Manual macOS installs** leave two bundles in Applications. Quit Alpty, install `Alpine Ty.app`, then remove the old `Alpty.app` bundle.
- **Windows** users should quit Alpty and uninstall it once before installing Alpine Ty. Leave **Delete the application data** unchecked to keep sessions, settings and the vault. NSIS looks up installations by product name, so the new installer cannot detect the old entry. The pinned WiX upgrade code applies only to MSI builds.

## Universal macOS disk image

On macOS with Xcode Command Line Tools, run these commands from the repository root.

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
bash scripts/package-macos.sh
bash scripts/update-cask.sh
```

The packaging script signs the app ad hoc, checks both CPU architectures, builds a compressed DMG with an Applications shortcut and verifies the image. The cask script checks the digest and updates `Casks/alpty.rb`. Publish the exact DMG used for that checksum. Rebuilding the disk image can change its hash.

For a new version, commit the cask update together with the source, create the matching version tag and attach the DMG and its `.sha256` file to that GitHub release. The tap lives in the same repository as the app.

## Windows x64 installer

From the Visual Studio developer shell on Windows with the Rust MSVC toolchain, run the following in `apps/desktop`.

```powershell
npm run tauri -- build --target x86_64-pc-windows-msvc --bundles nsis -- --locked
```

The resulting installer is under `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/`. The Windows workflow builds on version tags and can be re-run on a tag. Only the publication job has permission to attach files to a release. It does not overwrite existing assets.

## Header logo archive

Run `bash scripts/package-logos.sh` on macOS to export the optional marks from `apps/desktop/ui/public/marks`. The archive under `release/` contains each original SVG, a 1024 px PNG, ICNS and ICO files, and the preview sheet. Attach it with its SHA-256 file to the release.
