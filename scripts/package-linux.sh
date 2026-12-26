#!/usr/bin/env bash
# Native by default. An optional Rust target requires a configured Linux cross toolchain.
set -euo pipefail
umask 022
cd "$(dirname "$0")/.."
root=$PWD
[[ $(uname -s) == Linux && $# -le 1 ]] || { echo "Usage on Linux: $0 [Rust target]" >&2; exit 2; }
cd apps/desktop
version=$(node -p 'require("./src-tauri/tauri.conf.json").version')
host=$(rustc -vV | sed -n 's/^host: //p')
target=${1:-$host}
case "$target" in
  aarch64-unknown-linux-gnu) deb_arch=arm64; rpm_arch=aarch64; machine=AArch64 ;;
  x86_64-unknown-linux-gnu) deb_arch=amd64; rpm_arch=x86_64; machine='Advanced Micro Devices X86-64' ;;
  *) echo "Unsupported Linux target: $target" >&2; exit 2 ;;
esac
CARGO_TARGET_DIR=$(realpath -m "${CARGO_TARGET_DIR:-src-tauri/target}")
export CARGO_TARGET_DIR
export CARGO_PROFILE_RELEASE_STRIP=symbols
# Keep local account and checkout paths out of release builds, including paths with spaces.
sep=$'\x1f'
if [[ -z ${CARGO_ENCODED_RUSTFLAGS:-} ]]; then
  read -ra flags <<< "${RUSTFLAGS:-}"
  CARGO_ENCODED_RUSTFLAGS=$(IFS=$sep; printf '%s' "${flags[*]}")
fi
export CARGO_ENCODED_RUSTFLAGS="${CARGO_ENCODED_RUSTFLAGS:+$CARGO_ENCODED_RUSTFLAGS$sep}--remap-path-prefix=$HOME=/build${sep}--remap-path-prefix=$root=/alpty"
args=()
base=$CARGO_TARGET_DIR
if [[ $target != "$host" ]]; then
  args=(--target "$target")
  base="$base/$target"
fi
npm run tauri -- build "${args[@]}" --bundles deb,rpm -- --locked
deb="$base/release/bundle/deb/Alpine Ty_${version}_$deb_arch.deb"
rpm="$base/release/bundle/rpm/Alpine Ty-$version-1.$rpm_arch.rpm"
[[ $(dpkg-deb -f "$deb" Package) == alpine-ty ]]
[[ $(dpkg-deb -f "$deb" Version) == "$version" ]]
[[ $(dpkg-deb -f "$deb" Architecture) == "$deb_arch" ]]
[[ $(rpm -qp --qf '%{NAME} %{VERSION} %{ARCH}' "$rpm") == "alpine-ty $version $rpm_arch" ]]
rpm -K --nosignature "$rpm"
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
dpkg-deb -x "$deb" "$stage/deb"
mkdir "$stage/rpm"
bsdtar -xf "$rpm" -C "$stage/rpm"

check_private_paths() {
  local elf=$1 home_dir=${2:-$HOME} actions=${3:-${GITHUB_ACTIONS:-}} runner=${4:-${RUNNER_ENVIRONMENT:-}}
  local home_pattern="$home_dir/" plugin_hash
  # Tauri CLI 2.13.1 embeds prebuilt GStreamer plugins. Its own public build
  # embeds /home/runner/.cargo paths. Match the exact upstream bytes before
  # disregarding the shared GitHub-hosted runner home in this one file.
  # All other homes, checkout paths and binaries remain subject to the scan.
  if [[ $actions == true && $runner == github-hosted &&
        $home_dir == /home/runner && ${elf##*/} == libgsttauriasset.so ]]; then
    plugin_hash=$(sha256sum "$elf")
    case "${plugin_hash%% *}" in
      7e94585bd146e20022df4fee574f10967840bae9ded3b5099a13b182cdb0d2f8|7b80b57e5bcb8b806fd620ca879d52ccdd9a4d65a196918ad9b0ea8feffb8e5a)
        home_pattern='/home/runner/work/'
        ;;
    esac
  fi
  if grep -aqF -e "$home_pattern" -e "$root/apps/desktop/" -e '/Users/' "$elf"; then
    echo "Build path in $(basename "$elf")" >&2
    return 1
  fi
}

test_privacy_guard() {
  local fixture="$stage/privacy" trusted="$stage/deb/usr/lib/Alpine Ty/gstreamer-1.0/libgsttauriasset.so"
  mkdir "$fixture"
  # The real upstream plugin must pass only under the hosted-runner exception.
  check_private_paths "$trusted" /home/runner true github-hosted
  if check_private_paths "$trusted" /home/runner false github-hosted 2>/dev/null; then return 1; fi
  if check_private_paths "$trusted" /home/runner true self-hosted 2>/dev/null; then return 1; fi
  cp "$trusted" "$fixture/libgsttauriasset.so"
  printf x >> "$fixture/libgsttauriasset.so"
  if check_private_paths "$fixture/libgsttauriasset.so" /home/runner true github-hosted 2>/dev/null; then return 1; fi
  printf '%s' '/home/runner/private' > "$fixture/alpty"
  if check_private_paths "$fixture/alpty" /home/runner true github-hosted 2>/dev/null; then return 1; fi
  printf '%s' '/home/example/private' > "$fixture/alpty"
  if check_private_paths "$fixture/alpty" /home/example true github-hosted 2>/dev/null; then return 1; fi
  printf '%s' '/Users/example/private' > "$fixture/alpty"
  if check_private_paths "$fixture/alpty" /home/runner true github-hosted 2>/dev/null; then return 1; fi
  printf '%s' "$root/apps/desktop/private" > "$fixture/alpty"
  if check_private_paths "$fixture/alpty" /home/runner true github-hosted 2>/dev/null; then return 1; fi
}
test_privacy_guard

for format in deb rpm; do
  dir="$stage/$format/usr"
  desktop-file-validate "$dir/share/applications/Alpine Ty.desktop"
  test -x "$dir/bin/alpty"
  test -s "$dir/share/icons/hicolor/128x128/apps/alpty.png"
  for name in LICENSE THIRD-PARTY-RUST THIRD-PARTY-UI; do
    test -s "$dir/lib/Alpine Ty/$name.txt"
  done
  for elf in "$dir/bin/alpty" "$dir/lib/Alpine Ty/gstreamer-1.0/"*.so; do
    LC_ALL=C readelf -h "$elf" | grep -F "$machine" >/dev/null
    check_private_paths "$elf"
  done
done
out="$root/release/Linux-$version"
mkdir -p "$out"
cd "$out"
for file in "$deb" "$rpm"; do
  name=${file##*/}
  name=${name/Alpine Ty/alpine-ty}
  install -m 0644 "$file" "$name"
  sha256sum "$name" > "$name.sha256"
  sha256sum -c "$name.sha256"
done
