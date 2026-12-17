//! Additional connection types. Only the predefined client and typed endpoint
//! can be selected from the WebView. No shell command or password is accepted.

use crate::{
    pty::{self, PtyEvent},
    telnet, AppState, SessionKind,
};
use portable_pty::CommandBuilder;
use std::{net::Ipv6Addr, path::PathBuf};
use tauri::{ipc::Channel, State};

/// Return a bare host suitable for a direct TCP connection or a single argv
/// element. The URI builders below add brackets only around IPv6 literals.
pub(crate) fn host_name(host: &str, port: u16) -> Result<&str, String> {
    if port == 0 {
        return Err("Ungültiger Port".into());
    }
    if host.contains(':') {
        let address = host
            .strip_prefix('[')
            .and_then(|s| s.strip_suffix(']'))
            .unwrap_or(host);
        address
            .parse::<Ipv6Addr>()
            .map_err(|_| "Ungültige IPv6-Adresse")?;
        return Ok(address);
    }
    if host.len() > 254
        || !host
            .strip_suffix('.')
            .unwrap_or(host)
            .split('.')
            .all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            })
    {
        return Err("Ungültiger Hostname".into());
    }
    Ok(host)
}

fn address(host: &str, port: u16) -> Result<String, String> {
    let host = host_name(host, port)?;
    Ok(if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    })
}

fn login(user: &str) -> Result<&str, String> {
    if user.starts_with('-')
        || user.len() > 255
        || !user
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
    {
        return Err("Ungültiger Benutzername".into());
    }
    Ok(user)
}

fn executable(name: &str) -> Result<PathBuf, String> {
    #[cfg(target_os = "macos")]
    for dir in [
        "/usr/bin",
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/opt/local/bin",
    ] {
        let path = PathBuf::from(dir).join(name);
        if path.is_file() {
            return Ok(path);
        }
    }
    which::which(name)
        .map_err(|_| format!("Der Client „{name}“ ist nicht installiert oder nicht im Suchpfad."))
}

fn mosh_command(host: &str, username: &str) -> Result<CommandBuilder, String> {
    let host = host_name(host, 22)?;
    let user = login(username)?;
    let mosh = executable("mosh")?;
    let mut command = CommandBuilder::new(&mosh);
    // A Finder-launched app may find Homebrew mosh but its script also
    // needs to find mosh-client on PATH.
    if let Some(dir) = mosh.parent() {
        let path = std::env::var_os("PATH").unwrap_or_default();
        if let Ok(path) = std::env::join_paths(
            std::iter::once(dir.to_owned()).chain(std::env::split_paths(&path)),
        ) {
            command.env("PATH", path);
        }
    }
    command.arg(if user.is_empty() {
        host.to_owned()
    } else {
        format!("{user}@{host}")
    });
    Ok(command)
}

fn x11_command(host: &str, port: u16, username: &str) -> Result<CommandBuilder, String> {
    let host = host_name(host, port)?;
    let user = login(username)?;
    let mut command = CommandBuilder::new(executable("ssh")?);
    if std::env::var_os("DISPLAY").is_none_or(|s| s.is_empty()) {
        return Err(if cfg!(target_os = "macos") {
            "Kein X11-Display. Bitte XQuartz installieren, anmelden und Alpty neu starten."
        } else {
            "Kein X11-Display. Bitte X-Server starten und DISPLAY setzen."
        }
        .into());
    }
    command.args([
        "-X",
        "-o",
        "ForwardX11Trusted=no",
        "-o",
        "ForwardAgent=no",
        "-p",
    ]);
    command.arg(port.to_string());
    if !user.is_empty() {
        command.args(["-l", user]);
    }
    command.args(["--", host]);
    Ok(command)
}

#[tauri::command]
pub async fn remote_pty_spawn(
    state: State<'_, AppState>,
    session: SessionKind,
    cols: u16,
    rows: u16,
    on_event: Channel<PtyEvent>,
) -> Result<String, String> {
    let size = pty::dimensions(cols, rows);
    let sessions = state.pty_sessions.clone();
    let command = match session {
        SessionKind::Telnet { host, port } => {
            return telnet::connect(host_name(&host, port)?, port, size, on_event, sessions).await;
        }
        SessionKind::Mosh { host, username } => mosh_command(&host, &username)?,
        SessionKind::X11 {
            host,
            port,
            username,
        } => x11_command(&host, port, &username)?,
        _ => return Err("Dieser Verbindungstyp hat kein externes Terminal.".into()),
    };
    pty::spawn_command(command, size, on_event, sessions)
}

/// Microsoft Remote Desktop URI scheme for macOS. Restrict the username
/// characters too, as an extra '&' would change connection attributes.
#[cfg(any(target_os = "macos", test))]
fn rdp_url(dest: &str, user: Option<&str>) -> Result<String, String> {
    let mut uri = format!("rdp://full%20address=s:{dest}");
    if let Some(user) = user.filter(|s| !s.is_empty()) {
        if user.len() > 255
            || !user
                .chars()
                .all(|ch| ch.is_alphanumeric() || matches!(ch, '_' | '-' | '.' | ' ' | '@' | '\\'))
        {
            return Err("Ungültiger RDP-Benutzername".into());
        }
        uri.push_str("&username=s:");
        for b in user.bytes() {
            if b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_') {
                uri.push(b as char);
            } else {
                uri.push_str(&format!("%{b:02X}"));
            }
        }
    }
    Ok(uri)
}

#[cfg(target_os = "macos")]
async fn open_url(uri: String, protocol: &str) -> Result<(), String> {
    let status = tokio::process::Command::new("/usr/bin/open")
        .arg(uri)
        .output()
        .await
        .map_err(|e| e.to_string())?
        .status;
    if !status.success() {
        return Err(format!("Kein passender {protocol}-Client verfügbar. Bitte einen {protocol}-Client installieren und als Standard auswählen."));
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
async fn open_url(uri: String, _protocol: &str) -> Result<(), String> {
    tauri_plugin_opener::open_url(uri, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remote_desktop_open(session: SessionKind) -> Result<(), String> {
    match session {
        SessionKind::Vnc { host, port } => {
            open_url(format!("vnc://{}", address(&host, port)?), "VNC").await
        }
        SessionKind::Rdp {
            host,
            port,
            username,
            ..
        } => {
            let dest = address(&host, port)?;
            #[cfg(target_os = "macos")]
            return open_url(rdp_url(&dest, username.as_deref())?, "RDP").await;

            #[cfg(not(target_os = "macos"))]
            {
                #[cfg(windows)]
                let mut client = {
                    let _ = username; // Windows prompts for the account in mstsc.
                    let dir = std::env::var_os("SystemRoot").ok_or("SystemRoot fehlt")?;
                    tokio::process::Command::new(
                        PathBuf::from(dir).join("System32").join("mstsc.exe"),
                    )
                };
                #[cfg(not(windows))]
                let mut client = {
                    let path = executable("xfreerdp3").or_else(|_| executable("xfreerdp"))?;
                    let mut cmd = tokio::process::Command::new(path);
                    if let Some(user) = username.filter(|s| !s.is_empty()) {
                        cmd.arg(format!("/u:{}", login(&user)?));
                    }
                    cmd
                };
                let mut child = client
                    .arg(format!("/v:{dest}"))
                    .spawn()
                    .map_err(|e| e.to_string())?;
                tokio::spawn(async move {
                    let _ = child.wait().await;
                });
                Ok(())
            }
        }
        _ => Err("Nur RDP und VNC können extern geöffnet werden.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_options_credentials_and_paths() {
        for host in [
            "-oProxyCommand=foo",
            "example/path",
            "name@host",
            "x&opt=1",
            "a\nb",
            "::1]",
            "[abc]",
            "a;false",
            "",
            "a:22",
        ] {
            assert!(host_name(host, 22).is_err(), "{host}");
        }
        assert!(host_name("dev", 0).is_err());
        assert!(login("-o").is_err());
        assert!(login("joe@other").is_err());
        assert!(rdp_url("pc:3389", Some("user&alternate%20shell=s:bad")).is_err());
    }

    #[test]
    fn endpoint_rendering() {
        assert_eq!(address("::1", 5900).unwrap(), "[::1]:5900");
        assert_eq!(address("[::1]", 5900).unwrap(), "[::1]:5900");
        let dest = address("office-pc.example", 3389).unwrap();
        assert_eq!(
            rdp_url(&dest, Some("OFFICE\\Joe B")).unwrap(),
            "rdp://full%20address=s:office-pc.example:3389&username=s:OFFICE%5CJoe%20B"
        );
        let item: SessionKind = serde_json::from_str(
            r#"{"type":"x11","host":"localhost","port":22,"username":"alice"}"#,
        )
        .unwrap();
        assert!(matches!(item, SessionKind::X11 { .. }));
    }
}
