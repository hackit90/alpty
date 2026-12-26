# Alpine Ty on Linux

Download the [Linux preview](https://github.com/hackit90/alpty/releases/tag/v0.8.1-linux.1) or build a DEB or RPM for a 64-bit Linux desktop. The preview targets Ubuntu 24.04 and Fedora 44 on x86-64 and ARM64. It uses GTK 3, WebKitGTK 4.1 and glibc 2.39 or later.

## Build on Ubuntu 24.04

Install Node.js 24 with npm and stable Rust with rustup. From the repository root, run

```sh
sudo apt-get update
sudo apt-get install build-essential cmake pkg-config file libwebkit2gtk-4.1-dev \
  libssl-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libudev-dev \
  libdbus-1-dev libgtk-3-dev libxcb1-dev libclang-dev patchelf rpm libarchive-tools desktop-file-utils
(cd apps/desktop && npm ci)
bash scripts/package-linux.sh
```

The script builds for the current machine and checks both packages, including their launchers, licenses and binary architectures. For development, run `npm run tauri dev` in `apps/desktop`.

## Install

Download the package and its SHA-256 file from the release, or open the output folder for your own build, for example `release/Linux-0.8.1`. Release packages have signed GitHub build attestations, which bind each package to its source and GitHub Actions workflow. With the GitHub CLI installed, verify the downloaded file with

```sh
gh attestation verify ./PACKAGE --repo hackit90/alpty
```

Replace `PACKAGE` with the downloaded filename. Local builds do not have these attestations. The DEB and RPM files do not carry native APT or RPM signatures. A checksum alone detects changes but does not establish the publisher.

On Ubuntu, run

```sh
arch=$(dpkg --print-architecture)
sha256sum -c ./alpine-ty_*_"$arch".deb.sha256
sudo apt install ./alpine-ty_*_"$arch".deb
```

On Fedora, run

```sh
arch=$(uname -m)
sha256sum -c ./alpine-ty-*."$arch".rpm.sha256
sudo dnf install ./alpine-ty-*."$arch".rpm
```

Start **Alpine Ty** from the applications menu or run `alpty` as your regular user. Use `sudo apt remove alpine-ty` or `sudo dnf remove alpine-ty` to uninstall. Your sessions and vault stay in `$XDG_DATA_HOME/io.github.hackit90.alpty`, normally `~/.local/share/io.github.hackit90.alpty`.

## First session

- Press **Ctrl+Shift+T** to open a local shell. Alpine Ty uses an executable `$SHELL`, then the account's login shell, with `/bin/sh` as a fallback.
- Press **Ctrl+Shift+←** or **Ctrl+Shift+→** to switch tabs. **Ctrl+Tab** and **Ctrl+Shift+Tab** also work. In a text field the arrow shortcuts select words. **Ctrl+Shift+H** opens the keyboard guide.
- For SSH agent authentication, start Alpine Ty from a session with `SSH_AUTH_SOCK` set. Use **Ctrl+Shift+L** to enter a connection target. Verify a new host's fingerprint before trusting it.

## Desktop integration

| Feature | What to check |
| --- | --- |
| File and vault pickers | Run a desktop session with D-Bus, `xdg-desktop-portal` and a file chooser backend for your desktop, such as GTK or KDE. |
| SFTP downloads | Choose a local filesystem with creation timestamps and atomic rename without replacement. Linux 5.6 or newer is required. If a transfer stops, inspect any private `.alpty-*.part` entry before retrying. |
| Serial devices | Check the device's owner and group with `ls -l /dev/ttyUSB0`. Access often comes from `dialout` or `uucp`. Sign in again after a group change. |
| TCP connections and diagnostics | Install `ss` from iproute2 or iproute. Alpine Ty also accepts `netstat`. The other tools use `ping`, `traceroute` and `whois`. |
| External remote desktops | For RDP, install FreeRDP (`xfreerdp3` or `xfreerdp`) or Remmina with its RDP plugin. For VNC, register a desktop handler for `vnc:` links. |

## Test a build

For the [native SSH and SFTP test](NativeSSH.md), use a temporary Python environment and either Xvfb or Weston. The Rust tests additionally need `openssh-sftp-server`. After installing the package, run the following as a regular user.

```sh
sudo apt install desktop-file-utils dbus-x11 xvfb xauth xdotool fonts-dejavu-core libgl1-mesa-dri
bash scripts/test-linux-package.sh
```

This check creates a temporary home and a private X11 display. It runs `tty` in two local shells and checks which shell receives input after switching tabs. The [Linux workflow](../.github/workflows/linux.yml) runs the SSH scenario under both X11 and Wayland on Ubuntu for each architecture.

## Tabby references

Tabby's [Linux shortcuts](https://github.com/Eugeny/tabby/blob/4f0654da4b95ed5b68a34abd09e15d268535c82d/tabby-core/src/configDefaults.linux.yaml) and [login shell selection](https://github.com/Eugeny/tabby/blob/4f0654da4b95ed5b68a34abd09e15d268535c82d/tabby-electron/src/shells/linuxDefault.ts) informed the Linux behavior. Alpine Ty implements these conventions in its existing keyboard dispatcher and Rust PTY backend. Packaging uses [Tauri's Linux bundles](https://v2.tauri.app/distribute/debian/). There is no Electron runtime or Tabby configuration dependency.
