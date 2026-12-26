"""Native SSH and SFTP test on macOS or Linux. See docs/NativeSSH.md."""

import asyncio
import json
import mmap
import os
import shutil
import subprocess
import sys
import time
from collections import defaultdict
from contextlib import ExitStack
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

import asyncssh

DESKTOP = Path(__file__).resolve().parents[2]
APP = "io.github.hackit90.alpty.ssh-test"
HOST = "127.0.0.1"
# The test server never accepts arbitrary shell text, even from its isolated agent.
FIRST = "echo initial"
READY = "printf 'READY%s\\n' 42"
FINAL = "echo finished"
DROP = "echo interrupt"
USERS = [f"node{i}" for i in range(8)]


def test_environment(root, home):
    # Never inherit the user's home, keys, agent or login shell.
    env = {
        "HOME": str(home),
        "TMPDIR": str(root) + "/",
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
        "SHELL": "/bin/sh",
        "SSH_AUTH_SOCK": str(root / "auth"),
    }
    if sys.platform == "darwin":
        env.update(CFFIXED_USER_HOME=str(home), LANG="en_US.UTF-8")
    else:
        # WebKitGTK uses XDG directories separately from HOME. Keep the
        # test display and session bus, but no desktop settings.
        wayland = os.environ.get("ALPTY_TEST_WAYLAND_SOCKET")
        if wayland:
            # XDG_RUNTIME_DIR is deliberately different inside the test.
            if not Path(wayland).is_absolute() or not Path(wayland).is_socket():
                raise ValueError("Expected an absolute path to a Wayland socket")
            env["WAYLAND_DISPLAY"] = wayland
        display_keys = () if wayland else ("DISPLAY", "XAUTHORITY")
        for key in (*display_keys, "DBUS_SESSION_BUS_ADDRESS"):
            if key in os.environ:
                env[key] = os.environ[key]
        for name in ("DATA_HOME", "CONFIG_HOME", "CACHE_HOME", "STATE_HOME", "RUNTIME_DIR"):
            directory = home / name.lower()
            directory.mkdir(mode=0o700)
            env["XDG_" + name] = str(directory)
        env.update(
            LANG="C.UTF-8",
            GDK_BACKEND="wayland" if wayland else "x11",
            LIBGL_ALWAYS_SOFTWARE="1",
            WEBKIT_DISABLE_DMABUF_RENDERER="1",
        )
    return env


def stop(proc):
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(4)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


async def run(root, stack):
    site = root / "site"
    shutil.copytree(DESKTOP / "dist", site)
    home = root / "home"
    home.mkdir()
    files = root / "files"
    files.mkdir()
    sample = files / "test.txt"
    sample.write_bytes(b"begin\r\n")
    client = asyncssh.generate_private_key("ssh-ed25519")
    host_key = asyncssh.generate_private_key("ssh-ed25519")
    accepted = []
    new_host = {"connections": 0, "auth_attempts": 0}
    connections = {}
    cancelled = asyncio.Event()
    lines = defaultdict(list)
    ready_at = []
    unexpected = []
    interrupted = asyncio.Event()

    class Peer(asyncssh.SSHServer):
        def __init__(self, replacement):
            self.replacement = replacement

        async def begin_auth(self, username):
            if self.replacement:
                new_host["auth_attempts"] += 1
            self.pending = username == "slow"
            if self.pending:
                (site / "pending").touch()
                await asyncio.sleep(12)
            return True

        def connection_lost(self, exc):
            if getattr(self, "pending", False):
                (site / "cancelled").touch()
                cancelled.set()

        def public_key_auth_supported(self):
            return True

        def validate_public_key(self, username, key):
            return username in USERS and key == client.convert_to_public()

        def connection_made(self, conn):
            self.conn = conn
            if self.replacement:
                new_host["connections"] += 1

        def auth_completed(self):
            username = self.conn.get_extra_info("username")
            accepted.append(username)
            connections[username] = self.conn

    async def reply(proc, name, line):
        if line == READY:
            # Eight simultaneous output streams, 1 MiB each before the actual match.
            for _ in range(64):
                proc.stdout.write(("x" * 62 + "\r\n") * 256)
                await proc.stdout.drain()
                await asyncio.sleep(0.01)
            if name == USERS[-1]:
                await asyncio.sleep(0.65)
        if line == DROP and name == USERS[-1]:
            await asyncio.sleep(0.2)
            interrupted.set()
            proc.channel.get_connection().abort()
            return
        cmd = await asyncio.create_subprocess_exec(
            "/bin/sh",
            "-c",
            line,
            cwd=home,
            env={"PATH": "/bin:/usr/bin"},
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
        out, _ = await cmd.communicate()
        if cmd.returncode:
            unexpected.append(name)
            proc.exit(1)
            return
        if line == READY:
            ready_at.append(time.monotonic())
        proc.stdout.write(out.decode().replace("\n", "\r\n"))

    async def shell(proc):
        name = proc.get_extra_info("username")
        proc.stdout.write("READY42\r\n")  # Old output must not satisfy a later wait.
        buf = ""
        # Keep reading while the last session delays its output. Otherwise an early
        # follow-up in the same TCP stream could sit buffered and pass the timing check.
        async with asyncio.TaskGroup() as replies:
            while True:
                try:
                    chunk = await proc.stdin.read(1024)
                except asyncssh.TerminalSizeChanged:
                    continue
                if not chunk:
                    break
                buf += chunk
                if len(buf) > 256:
                    unexpected.append(name)
                    break
                while "\r" in buf:
                    line, buf = buf.split("\r", 1)
                    if line not in (FIRST, READY, FINAL, DROP):
                        unexpected.append(name)
                        proc.exit(1)
                        return
                    lines[name].append((line, time.monotonic()))
                    replies.create_task(reply(proc, name, line))
        if buf:
            unexpected.append(name)
        proc.exit(0)

    async def listen(key, port=0):
        return await asyncssh.listen(
            HOST,
            port,
            server_factory=lambda: Peer(key is not host_key),
            server_host_keys=[key],
            line_editor=False,
            process_factory=shell,
            sftp_factory=lambda ch: asyncssh.SFTPServer(ch, chroot=bytes(files)),
        )

    events = asyncio.Queue()
    loop = asyncio.get_running_loop()

    class Page(SimpleHTTPRequestHandler):
        def __init__(self, *args):
            super().__init__(*args, directory=str(site))

        def log_message(self, *args):
            pass

        def do_POST(self):
            if self.path != "/test" or self.headers.get("Origin") != origin:
                self.send_error(403)
                return
            step = self.rfile.read(min(80, int(self.headers["Content-Length"]))).decode()
            loop.call_soon_threadsafe(events.put_nowait, step)
            self.send_response(204)
            self.end_headers()

    server = stack.enter_context(ThreadingHTTPServer((HOST, 0), Page))
    origin = f"http://{HOST}:{server.server_port}"
    override = {"productName": "Alpine Ty SSH Test", "identifier": APP, "build": {"devUrl": origin}}
    tauri = DESKTOP / "src-tauri"
    target = Path(os.environ.get("ALPTY_TEST_TARGET_DIR", tauri / "target" / "native-ssh-test")).resolve()
    await asyncio.to_thread(
        subprocess.run,
        ["cargo", "build", "--locked", "--bin", "alpty"],
        cwd=tauri,
        env={**os.environ, "TAURI_CONFIG": json.dumps(override), "CARGO_TARGET_DIR": str(target)},
        check=True,
    )
    binary = root / "ssh-test"
    shutil.copy2(target / "debug/alpty", binary)
    with binary.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as image:
        if any(image.find(value.encode()) < 0 for value in (APP, origin)):
            raise RuntimeError("Missing isolated app identifier or test origin")
    env = test_environment(root, home)
    sock = env["SSH_AUTH_SOCK"]

    def launch(*args):
        proc = subprocess.Popen(
            args,
            env=env,
            cwd=home,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        stack.callback(stop, proc)
        return proc

    launch("/usr/bin/ssh-agent", "-D", "-a", sock)
    for _ in range(100):
        if Path(sock).is_socket():
            break
        await asyncio.sleep(0.03)
    async with asyncssh.connect_agent(sock) as agent:
        await agent.add_keys([client], lifetime=180)
    listener = await listen(host_key)
    port = listener.get_port()
    config = {
        "app": APP,
        "port": port,
        "fingerprint": host_key.get_fingerprint(),
        "users": USERS,
        "first": FIRST,
        "ready": READY,
        "final": FINAL,
        "drop": DROP,
    }
    driver = Path(__file__).with_name("ssh.js").read_text()
    (site / "native-test.js").write_text("const fixture = " + json.dumps(config) + ";\n" + driver)
    page = site / "index.html"
    page.write_text(
        page.read_text().replace("</body>", '<script src="/native-test.js"></script></body>')
    )
    Thread(target=server.serve_forever, daemon=True).start()
    stack.callback(server.shutdown)
    proc = launch(str(binary))
    try:
        while True:
            try:
                step = await asyncio.wait_for(events.get(), 45)
            except TimeoutError:
                if proc.poll() is not None:
                    raise RuntimeError(f"Native app exited with code {proc.returncode}") from None
                raise RuntimeError("Timed out waiting for the native WebView") from None
            if not all(c.isascii() and (c.isalnum() or c in " -") for c in step):
                raise RuntimeError("Unexpected progress event")
            print(step, flush=True)
            if step.startswith("failed") or proc.poll() is not None:
                raise RuntimeError("Native SSH scenario did not finish")
            if step == "vault verified" and sys.platform == "linux":
                vault = Path(env["XDG_DATA_HOME"]) / APP / "vault.json"
                assert vault.is_file() and not vault.is_symlink()
                assert vault.stat().st_mode & 0o777 == 0o600
            if step == "disconnect":
                connections[USERS[0]].abort()
            if step == "rotate":
                listener.close()
                # Existing SSH sessions must stay up while the new listener takes over.
                listener = await listen(asyncssh.generate_private_key("ssh-ed25519"), port)
                (site / "rotated").write_text("ok")
            if step == "done":
                break
        assert not unexpected and interrupted.is_set() and cancelled.is_set()
        assert new_host["connections"] > 0 and new_host["auth_attempts"] == 0
        assert sorted(accepted) == sorted(USERS + [USERS[0]])
        assert sample.read_bytes() == b"changed\r\n"
        assert len(ready_at) == len(USERS)
        for index, name in enumerate(USERS):
            received = lines[name]
            expected = ([FIRST] if index < 2 else []) + [READY, FINAL, DROP]
            assert [line for line, _ in received] == expected, name
            assert received[-2][1] >= max(ready_at), "advanced before every output was received"
        print(
            "Verified 8 SSH sessions + reconnect, cancelled login, 26 ordered commands, 8 MiB, SFTP bytes, interrupt and changed key."
        )
    finally:
        stop(proc)
        await asyncio.sleep(0.1)
        listener.close()
        await asyncio.wait_for(listener.wait_closed(), 5)


if __name__ == "__main__":
    if sys.platform not in ("darwin", "linux") or not __debug__:
        sys.exit("Run with Python on macOS or Linux, assertions enabled")
    if sys.platform == "linux" and not (os.environ.get("DISPLAY") or os.environ.get("ALPTY_TEST_WAYLAND_SOCKET")):
        sys.exit("Start an isolated X11 or Wayland display as in docs/NativeSSH.md")
    with TemporaryDirectory(prefix="alpty-", dir="/tmp") as tmp, ExitStack() as stack:
        asyncio.run(run(Path(tmp), stack))
