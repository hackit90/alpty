# Packaging Alpine Ty

Run `npm ci` in `apps/desktop` first. The npm, Rust and Tauri versions must match before tagging. Release builds contain a copy of the license and the third-party notices.

## Upgrading from Alpty

Version 0.4.0 changed the display name to **Alpine Ty**. The executable remains `alpty` and the app still reads its data from `io.github.hackit90.alpty`. Keep the `Alpty-` prefix on installer and source downloads. The additional logo archive uses `Alpine-Ty-`.

- **Homebrew** users can run `brew upgrade --cask hackit90/alpty/alpty`. The existing cask installs `Alpine Ty.app`.
- **Manual macOS installs** leave two bundles in Applications. Quit Alpty, install `Alpine Ty.app`, then remove the old `Alpty.app` bundle.
- **Windows** users should keep Alpty until the signed Alpine Ty installer is available. Quit and uninstall Alpty immediately before upgrading. Leave **Delete the application data** unchecked to keep sessions, settings and the vault. NSIS looks up installations by product name, so the new installer cannot detect the old entry. The pinned WiX upgrade code applies only to MSI builds.

## Release checks for 0.8.0

The packaged macOS and Windows icons use **Ascent** from `apps/desktop/ui/public/marks/ascent.svg`. The platform assets live in `apps/desktop/src-tauri/icons`. A new profile starts with Ascent in the header. The earlier header design remains available as **Original**. Changing the header has no effect on the packaged icons.

Run the [test suite](../README.md#build-from-source) before packaging. Check the bundled Rust notices after changes to Cargo features or dependencies. Regenerate them from the repository root with `python3 scripts/rust-notices.py` if needed. Keep local data such as macro libraries, session profiles and the vault out of release assets.

## Universal macOS disk image

Use a Mac with Xcode Command Line Tools and a **Developer ID Application** identity. Set `APPLE_SIGNING_IDENTITY` to that identity and `NOTARY_PROFILE` to an existing `notarytool` keychain profile. For an App Store Connect team key, use `APPLE_API_KEY` (path), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` instead of the profile. Keep credentials outside the repository.

From the repository root, run

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
bash scripts/package-macos.sh
bash scripts/update-cask.sh
```

The script checks both architectures and the bundled notices. It signs the app with the hardened runtime and a secure timestamp, submits it to Apple and staples the ticket. It then signs and notarizes the disk image containing that app. Both must pass Gatekeeper. The cask pins the SHA-256 digest of the final stapled DMG.

Commit the cask with the release changes. Tag the verified commit and attach that exact DMG and its checksum to the GitHub release. The tap lives in this repository.

## Windows x64 installer

From the Visual Studio developer shell on Windows with the Rust MSVC toolchain, run the following in `apps/desktop`.

```powershell
npm run tauri -- build --target x86_64-pc-windows-msvc --bundles nsis -- --locked
```

The resulting installer is under `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/`. The [Windows workflow](../.github/workflows/windows.yml) tests installation and launch on a disposable Windows runner. It builds on release branches when the desktop code or workflow changes and can also run manually. It never uploads the installer.

Only distribute Windows builds after verifying valid Authenticode signatures on both the installed executable and the installer. Version 0.8.0 ships for macOS first.

## Header logo archive

Run `bash scripts/package-logos.sh` on macOS to export the five marks from `apps/desktop/ui/public/marks`. The archive `release/Alpine-Ty-0.8.0-logos.zip` contains each original SVG, a 1024 px PNG, ICNS and ICO files, and the preview sheet. Attach it with its SHA-256 file to the release.

## Sample macro download

Copy `docs/examples/Workspace.macros.json` to `release/Alpine-Ty-0.8.0-macros.json` and include a matching SHA-256 file with the release. The Node tests compare the JSON with its MobaXterm equivalent to check that they import the same steps.

## Software inventory

Use Python 3.11 or newer. From the repository root, generate the inventory then hash the file from the release directory.

```sh
mkdir -p release
python3 scripts/release-sbom.py > release/Alpty-0.8.0-sbom.cdx.json
(cd release && shasum -a 256 Alpty-0.8.0-sbom.cdx.json > Alpty-0.8.0-sbom.cdx.json.sha256)
```

The [CycloneDX 1.6 inventory](https://cyclonedx.org/docs/1.6/json/) contains unique dependency versions and package archive hashes from both lockfiles. It includes optional dependencies, platform variants and development tools. The checksums on release downloads cover the actual files. The inventory does not attest to how an installer was built.
