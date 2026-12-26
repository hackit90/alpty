#!/usr/bin/env bash
# Invoke with dbus-run-session and the Python interpreter containing AsyncSSH.
set -euo pipefail
cd "$(dirname "$0")/../apps/desktop"
runtime=$(mktemp -d)
export XDG_RUNTIME_DIR=$runtime
unset DISPLAY WAYLAND_DISPLAY
weston --backend=headless --renderer=pixman --socket=wayland-qa \
  --width=1440 --height=900 --idle-time=0 --no-config &
server=$!
trap 'kill "$server" 2>/dev/null || true; wait "$server" || true; rm -rf -- "$runtime"' EXIT
export ALPTY_TEST_WAYLAND_SOCKET="$runtime/wayland-qa"
for _ in {1..100}; do
  kill -0 "$server"
  [[ ! -S $ALPTY_TEST_WAYLAND_SOCKET ]] || break
  sleep 0.1
done
"${1:-python3}" tests/native/ssh.py
