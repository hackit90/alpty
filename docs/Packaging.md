# Packaging Alpty

Run `npm ci` in `apps/desktop` first. The npm, Rust and Tauri versions must match before tagging. Release builds contain a copy of the license and the third-party notices.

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
