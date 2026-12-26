#!/usr/bin/env bash
# Run against the installed package on a private X server, never the user's desktop.
set -euo pipefail
if (( EUID == 0 )); then
  echo "Run this check as an unprivileged user." >&2
  exit 1
fi
desktop-file-validate "/usr/share/applications/Alpine Ty.desktop"
for file in LICENSE THIRD-PARTY-RUST THIRD-PARTY-UI; do
  test -s "/usr/lib/Alpine Ty/$file.txt"
done
test -s /usr/share/icons/hicolor/128x128/apps/alpty.png
umask 077
work=$(mktemp -d /tmp/alpty-install.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
mkdir data config cache state run
# Signal readiness from the interactive shell, after exec. Short commands
# avoid synthesizing shifted punctuation on different X keyboard layouts.
cat > shell <<'SHELL'
#!/bin/sh
export ENV="$HOME/probes"
exec /bin/sh -i
SHELL
cat > probes <<'PROBES'
first() { tty > "$HOME/first"; }
second() { tty > "$HOME/second"; }
selected() { tty > "$HOME/selected"; }
tty >> "$HOME/started"
PROBES
chmod 700 shell
env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$work" SHELL="$work/shell" \
  XDG_DATA_HOME="$work/data" XDG_CONFIG_HOME="$work/config" XDG_CACHE_HOME="$work/cache" \
  XDG_STATE_HOME="$work/state" XDG_RUNTIME_DIR="$work/run" GDK_BACKEND=x11 \
  WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1 \
  dbus-run-session -- xvfb-run -a -s '-screen 0 1440x900x24' bash -seu <<'CHECK'
/usr/bin/alpty &
app=$!
trap 'kill "$app" 2>/dev/null || true; wait "$app" 2>/dev/null || true' EXIT
window=$(timeout 40 xdotool search --sync --onlyvisible --name '^Alpine Ty$' | head -1)
xdotool windowfocus --sync "$window"
# The native window may be mapped before React installs its keyboard listener.
for i in {1..8}; do
  kill -0 "$app"
  test ! -s started || break
  xdotool key --clearmodifiers ctrl+shift+t
  for j in {1..40}; do
    test ! -s started || break
    sleep 0.1
  done
done
test -s started
type_command() {
  sleep 0.5
  xdotool type --delay 55 "$1"
  xdotool key Return
  for i in {1..100}; do
    test ! -s "$1" || return 0
    sleep 0.1
  done
  echo "No terminal response for $1" >&2
  return 1
}
type_command first
xdotool key ctrl+shift+t
for i in {1..100}; do
  test "$(wc -l <started)" -lt 2 || break
  sleep 0.1
done
test "$(wc -l <started)" -eq 2
type_command second
if cmp -s first second; then
  echo "Both commands reached the same PTY." >&2
  exit 1
fi
xdotool key ctrl+shift+Left
type_command selected
cmp first selected
echo 'Installed Alpine Ty opened two local shells and switched back to the first PTY.'
CHECK
