//! Local and externally launched terminals. PTY I/O runs on dedicated workers,
//! so a blocked child never stalls the UI or holds the session registry lock.

use crate::macro_io::Input;
use std::collections::HashMap;
use std::io::{self, Read};
use std::path::Path;
use std::sync::{mpsc, Arc};

use parking_lot::Mutex;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "event", content = "data", rename_all = "snake_case")]
pub enum PtyEvent {
    Data { data: String },
    Exit { code: i32 },
    Error { message: String },
}

/// Keep up to three bytes for a code point split across terminal reads.
#[derive(Default)]
pub struct Utf8Stream {
    tail: Vec<u8>,
}

impl Utf8Stream {
    pub fn push(&mut self, bytes: &[u8]) -> String {
        self.tail.extend_from_slice(bytes);
        let mut text = String::with_capacity(self.tail.len());
        let mut pending = self.tail.as_slice();
        while !pending.is_empty() {
            match std::str::from_utf8(pending) {
                Ok(valid) => {
                    text.push_str(valid);
                    pending = &[];
                }
                Err(err) => {
                    let (valid, rest) = pending.split_at(err.valid_up_to());
                    text.push_str(std::str::from_utf8(valid).expect("valid UTF-8 prefix"));
                    pending = rest;
                    let Some(len) = err.error_len() else { break };
                    text.push(char::REPLACEMENT_CHARACTER);
                    pending = &pending[len..];
                }
            }
        }
        self.tail.drain(..self.tail.len() - pending.len());
        text
    }

    pub fn finish(&mut self) -> String {
        let text = String::from_utf8_lossy(&self.tail).into_owned();
        self.tail.clear();
        text
    }
}

pub(crate) fn output(channel: &Channel<PtyEvent>, data: String) -> bool {
    data.is_empty() || channel.send(PtyEvent::Data { data }).is_ok()
}

#[derive(Serialize)]
pub struct LocalInfo {
    shell: String,
    home: String,
    username: String,
    hostname: String,
    os: &'static str,
    arch: &'static str,
}

fn shell_command() -> CommandBuilder {
    #[cfg(windows)]
    {
        let shell = which::which("pwsh.exe")
            .or_else(|_| which::which("powershell.exe"))
            .unwrap_or_else(|_| "cmd.exe".into());
        CommandBuilder::new(shell)
    }
    #[cfg(target_os = "linux")]
    {
        let mut command = CommandBuilder::new_default_prog();
        linux_shell(&mut command);
        command
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        // portable-pty looks up the login shell if Finder omitted $SHELL,
        // then prefixes argv[0] with '-' so .zprofile and friends run.
        CommandBuilder::new_default_prog()
    }
}

#[cfg(any(target_os = "linux", all(test, unix)))]
fn linux_shell(command: &mut CommandBuilder) {
    let executable = |name: &str| {
        let path = Path::new(name);
        path.is_absolute() && path.is_file() && which::which(path).is_ok()
    };
    // A desktop launcher may omit SHELL or inherit a stale path. With it
    // unset, portable-pty looks up the login shell in the user's account.
    if command
        .get_env("SHELL")
        .and_then(|s| s.to_str())
        .is_some_and(executable)
    {
        return;
    }
    command.env_remove("SHELL");
    let shell = command.get_shell();
    command.env(
        "SHELL",
        if executable(&shell) {
            &shell
        } else {
            "/bin/sh"
        },
    );
}

#[cfg(unix)]
fn unix_hostname() -> Option<String> {
    // Minimal distributions can lack the separate hostname package.
    #[cfg(target_os = "linux")]
    if let Ok(hostname) = std::fs::read_to_string("/proc/sys/kernel/hostname") {
        if let Some(short) = hostname.trim().split('.').next().filter(|s| !s.is_empty()) {
            return Some(short.to_owned());
        }
    }
    std::process::Command::new("/bin/hostname")
        .arg("-s")
        .output()
        .ok()
        .filter(|r| r.status.success())
        .map(|r| String::from_utf8_lossy(&r.stdout).trim().to_owned())
}

#[tauri::command]
pub fn local_info() -> LocalInfo {
    #[cfg(windows)]
    let shell = shell_command().get_argv()[0].to_string_lossy().into_owned();
    #[cfg(not(windows))]
    let shell = shell_command().get_shell();
    #[cfg(unix)]
    let hostname = unix_hostname();
    #[cfg(not(unix))]
    let hostname = std::env::var("COMPUTERNAME").ok();
    LocalInfo {
        shell: Path::new(&shell)
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        home: dirs::home_dir()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        username: std::env::var(if cfg!(windows) { "USERNAME" } else { "USER" })
            .unwrap_or_default(),
        hostname: hostname.unwrap_or_else(|| "localhost".into()),
        os: match std::env::consts::OS {
            "macos" => "macOS",
            "windows" => "Windows",
            "linux" => "Linux",
            other => other,
        },
        arch: std::env::consts::ARCH,
    }
}

pub type Sessions = Mutex<HashMap<String, PtySession>>;

pub enum PtySession {
    Process {
        input: mpsc::SyncSender<Input>,
        child: Box<dyn Child + Send + Sync>,
        master: Box<dyn MasterPty + Send>,
    },
    Telnet(tokio::sync::mpsc::Sender<crate::telnet::Input>),
}

pub(crate) fn dimensions(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: if cols == 0 { 80 } else { cols },
        rows: if rows == 0 { 24 } else { rows },
        ..PtySize::default()
    }
}

pub fn pty_spawn_impl(
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    on_event: Channel<PtyEvent>,
    sessions: Arc<Sessions>,
) -> Result<String, String> {
    let mut command = shell_command();
    if let Some(dir) = cwd.filter(|dir| !dir.is_empty()) {
        if !Path::new(&dir).is_dir() {
            return Err(format!("Verzeichnis nicht gefunden: {dir}"));
        }
        command.cwd(dir);
    }
    spawn_command(command, dimensions(cols, rows), on_event, sessions)
}

pub(crate) fn spawn_command(
    mut command: CommandBuilder,
    size: PtySize,
    on_event: Channel<PtyEvent>,
    sessions: Arc<Sessions>,
) -> Result<String, String> {
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("TERM_PROGRAM", "Alpine Ty");
    if command.get_env("LANG").is_none() {
        command.env(
            "LANG",
            if cfg!(target_os = "linux") {
                "C.UTF-8"
            } else {
                "en_US.UTF-8"
            },
        );
    }
    if command.get_cwd().is_none() {
        if let Some(home) = dirs::home_dir() {
            command.cwd(home);
        }
    }

    let pair = native_pty_system()
        .openpty(size)
        .map_err(|e| e.to_string())?;
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let mut writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let child = pair
        .slave
        .spawn_command(command)
        .map_err(|e| format!("Terminalstart fehlgeschlagen: {e}"))?;
    drop(pair.slave);

    let id = uuid::Uuid::new_v4().to_string();
    let (input, queue) = mpsc::sync_channel::<Input>(512);
    sessions.lock().insert(
        id.clone(),
        PtySession::Process {
            input,
            child,
            master: pair.master,
        },
    );

    let write_events = on_event.clone();
    std::thread::spawn(move || {
        for input in queue {
            if let Err(e) = input.write(&mut writer) {
                let _ = write_events.send(PtyEvent::Error {
                    message: e.to_string(),
                });
                break;
            }
        }
    });

    let key = id.clone();
    let sessions = Arc::downgrade(&sessions);
    std::thread::spawn(move || {
        let mut stream = Utf8Stream::default();
        let mut buf = [0; 8192];
        let eof = loop {
            match reader.read(&mut buf) {
                Ok(0) => break true, // portable-pty maps EIO to EOF
                Ok(n) => {
                    if !output(&on_event, stream.push(&buf[..n])) {
                        break false;
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => {
                    let _ = on_event.send(PtyEvent::Error {
                        message: e.to_string(),
                    });
                    break false;
                }
            }
        };
        drop(reader);
        let session = sessions.upgrade().and_then(|all| all.lock().remove(&key));
        if let Some(PtySession::Process { mut child, .. }) = session {
            if !eof {
                let _ = child.kill();
            }
            let code = child.wait().map(|s| s.exit_code() as i32).unwrap_or(-1);
            output(&on_event, stream.finish());
            let _ = on_event.send(PtyEvent::Exit { code });
        }
    });
    Ok(id)
}

pub fn pty_write_impl(id: &str, data: &str, sessions: &Sessions) -> Result<(), String> {
    enqueue(id, data.into(), sessions)
}

pub(crate) fn enqueue(id: &str, data: Input, sessions: &Sessions) -> Result<(), String> {
    match sessions.lock().get(id).ok_or("Terminal beendet")? {
        PtySession::Process { input, .. } => input.try_send(data).map_err(|e| e.to_string()),
        PtySession::Telnet(tx) => tx
            .try_send(crate::telnet::Input::Text(data))
            .map_err(|e| e.to_string()),
    }
}

pub fn pty_resize_impl(id: &str, cols: u16, rows: u16, sessions: &Sessions) -> Result<(), String> {
    let size = dimensions(cols, rows);
    match sessions.lock().get(id).ok_or("Terminal beendet")? {
        PtySession::Process { master, .. } => master.resize(size).map_err(|e| e.to_string()),
        PtySession::Telnet(tx) => tx
            .try_send(crate::telnet::Input::Resize(size))
            .map_err(|e| e.to_string()),
    }
}

pub fn pty_kill_impl(id: &str, sessions: &Sessions) -> Result<(), String> {
    let session = sessions.lock().remove(id);
    if let Some(PtySession::Process { mut child, .. }) = session {
        // Kill before dropping MasterWriter, whose Drop sends newline + EOF.
        // Otherwise a partial command at the prompt can execute on close.
        if child.try_wait().map_err(|e| e.to_string())?.is_none() {
            child.kill().map_err(|e| e.to_string())?;
        }
        child.wait().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn test_channel() -> (Channel<PtyEvent>, mpsc::Receiver<PtyEvent>) {
    let (tx, rx) = mpsc::channel();
    (
        Channel::new(move |message| {
            if let tauri::ipc::InvokeResponseBody::Json(body) = message {
                let _ = tx.send(serde_json::from_str(&body).unwrap());
            }
            Ok(())
        }),
        rx,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn linux_shell_uses_an_executable_login_shell_and_keeps_the_environment_in_sync() {
        let mut cmd = CommandBuilder::new_default_prog();
        cmd.env("SHELL", "/bin/sh");
        linux_shell(&mut cmd);
        assert_eq!(cmd.get_shell(), "/bin/sh");

        cmd.env_remove("SHELL");
        linux_shell(&mut cmd);
        let account_shell = cmd.get_shell();
        assert!(Path::new(&account_shell).is_absolute());
        assert!(Path::new(&account_shell).is_file());
        for invalid in ["", "sh", "/bin", "/no-such-alpty-shell"] {
            cmd.env("SHELL", invalid);
            linux_shell(&mut cmd);
            assert_eq!(cmd.get_env("SHELL").unwrap(), account_shell.as_str());
            assert_eq!(cmd.get_shell(), account_shell);
        }
    }

    #[test]
    fn handles_incomplete_and_invalid_utf8() {
        let mut utf8 = Utf8Stream::default();
        assert_eq!(utf8.push(b"x\xe2"), "x");
        assert_eq!(utf8.push(b"\x82"), "");
        assert_eq!(utf8.push(b"\xac\xff\xc3"), "€�");
        assert_eq!(utf8.push(b"\xa4"), "ä");
        assert_eq!(utf8.push(b"\xe2"), "");
        assert_eq!(utf8.finish(), "�");
    }

    #[cfg(unix)]
    #[test]
    fn real_pty_interactive_round_trip_and_resize() {
        let (events, rx) = test_channel();
        let sessions = Arc::new(Sessions::default());
        let id = spawn_command(
            CommandBuilder::new("/bin/sh"),
            dimensions(0, 0),
            events,
            sessions.clone(),
        )
        .unwrap();
        pty_resize_impl(&id, 97, 31, &sessions).unwrap();
        pty_write_impl(&id, "stty size; echo $TERM; exit 7\r", &sessions).unwrap();
        let mut output = String::new();
        loop {
            match rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap() {
                PtyEvent::Data { data } => output.push_str(&data),
                PtyEvent::Exit { code } => {
                    assert_eq!(code, 7);
                    break;
                }
                PtyEvent::Error { message } => panic!("{message}"),
            }
        }
        assert!(sessions.lock().is_empty());
        assert!(output.contains("31 97"), "{output}");
        assert!(output.contains("xterm-256color"));
    }
}
