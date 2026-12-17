# Packaging Alpine Ty

Run `npm ci` in `apps/desktop` first. The npm, Rust and Tauri versions must match before tagging. Release builds contain a copy of the license and the third-party notices.

## Upgrading from Alpty

Version 0.4.0 changed the display name to **Alpine Ty**. The executable remains `alpty` and the app still reads its data from `io.github.hackit90.alpty`. Keep the `Alpty-` prefix on installer and source downloads. The additional logo archive uses `Alpine-Ty-`.

- **Homebrew** users can run `brew upgrade --cask hackit90/alpty/alpty`. The existing cask installs `Alpine Ty.app`.
- **Manual macOS installs** leave two bundles in Applications. Quit Alpty, install `Alpine Ty.app`, then remove the old `Alpty.app` bundle.
- **Windows** users should quit Alpty and uninstall it once before installing Alpine Ty. Leave **Delete the application data** unchecked to keep sessions, settings and the vault. NSIS looks up installations by product name, so the new installer cannot detect the old entry. The pinned WiX upgrade code applies only to MSI builds.

## Release checks for 0.7.0

The packaged macOS and Windows icons use **Ascent** from `apps/desktop/ui/public/marks/ascent.svg`. The platform assets live in `apps/desktop/src-tauri/icons`. A new profile starts with Ascent in the header. The earlier header design remains available as **Original**. Changing the header has no effect on the packaged icons.

Run the [test suite](../README.md#build-from-source) before packaging. Check the bundled Rust notices after changes to Cargo features or dependencies. Regenerate them from the repository root with `python3 scripts/rust-notices.py` if needed. Keep local data such as macro libraries, session profiles and the vault out of release assets.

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

Run `bash scripts/package-logos.sh` on macOS to export the five marks from `apps/desktop/ui/public/marks`. The archive `release/Alpine-Ty-0.7.0-logos.zip` contains each original SVG, a 1024 px PNG, ICNS and ICO files, and the preview sheet. Attach it with its SHA-256 file to the release.

## Sample macro download

Copy `docs/examples/Workspace.macros.json` to `release/Alpine-Ty-0.7.0-macros.json` and include a matching SHA-256 file with the release. The Node tests compare the JSON with its MobaXterm equivalent to check that they import the same steps.

## Software inventory

Use Python 3.11 or newer. From the repository root, generate the inventory then hash the file from the release directory.

```sh
mkdir -p release
python3 scripts/release-sbom.py > release/Alpty-0.7.0-sbom.cdx.json
(cd release && shasum -a 256 Alpty-0.7.0-sbom.cdx.json > Alpty-0.7.0-sbom.cdx.json.sha256)
```

The [CycloneDX 1.6 inventory](https://cyclonedx.org/docs/1.6/json/) contains unique dependency versions and package archive hashes from both lockfiles. It includes optional dependencies, platform variants and development tools. The checksums on release downloads cover the actual files. The inventory does not attest to how an installer was built.
