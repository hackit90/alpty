//! One authenticated SSH destination per tab. The shell, SFTP and port
//! forwarding channels share it, without locking out each other during I/O.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use anyhow::{bail, Context, Result};
use parking_lot::Mutex;
use russh::{
    client::{self, Handle},
    keys::{
        agent::{client::AgentClient, AgentIdentity},
        PrivateKeyWithHashAlg,
    },
    ChannelMsg, ChannelReadHalf, ChannelWriteHalf, Disconnect,
};
use serde::Serialize;
use tauri::{
    ipc::{Channel, JavaScriptChannelId},
    State, Webview,
};
use tokio::{
    sync::{oneshot, Mutex as AsyncMutex},
    time::timeout,
};
use zeroize::Zeroizing;

use crate::{
    pty::{PtyEvent, Utf8Stream},
    ui_text,
    xserver::{XEvent, XServer},
    AppState,
};
use trust::{Client, HostKeyStatus};

pub mod attempt;
mod handshake;
mod route;
use handshake::{Handshake, Jump, TrustTarget};
pub use route::JumpRoute;
pub(crate) mod interactive;
pub mod sftp;
mod socks;
mod trust;
pub mod tunnel;
pub use trust::KnownHostsStore;

#[cfg(test)]
mod tests;

type Transport = Handle<Client>;
type DisplaySlot = Arc<std::sync::OnceLock<Arc<XServer>>>;
type Input = AsyncMutex<ChannelWriteHalf<client::Msg>>;
pub type Sessions = Arc<Mutex<HashMap<String, Arc<SshSession>>>>;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

pub struct SshSession {
    handle: Transport,
    gateways: Vec<Transport>,
    input: Option<Input>,
    tunnels: tunnel::Tunnels,
    profile_id: Option<String>,
    route: Vec<tunnel::Peer>,
}

impl SshSession {
    fn input(&self) -> Result<&Input, String> {
        self.input
            .as_ref()
            .ok_or_else(|| "Keine SSH-Shell geöffnet.".to_string())
    }
}

fn session(state: &AppState, id: &str) -> Result<Arc<SshSession>, String> {
    state
        .ssh_sessions
        .lock()
        .get(id)
        .cloned()
        .ok_or_else(|| "SSH-Sitzung ist geschlossen.".to_string())
}

#[derive(Serialize)]
pub struct SshConnectResult {
    id: String,
    host_key_status: HostKeyStatus,
    fingerprint: String,
    trust_target: TrustTarget,
    #[serde(skip_serializing_if = "Option::is_none")]
    trust_hop: Option<usize>,
}

#[derive(Default)]
struct Credentials {
    keepalive_secs: Option<u16>,
    profile_id: Option<String>,
    jump: Option<JumpRoute<Jump>>,
    password: Option<Zeroizing<String>>,
    private_key: Option<Zeroizing<String>>,
    key_path: Option<String>,
    vault_id: Option<String>,
    passphrase: Option<Zeroizing<String>>,
    agent: Option<PathBuf>,
    interactive: Option<Channel<interactive::Challenge>>,
}

impl Credentials {
    async fn authenticate(
        mut self,
        state: &AppState,
        handle: &mut Transport,
        username: &str,
    ) -> Result<()> {
        if let Some(id) = self.vault_id {
            let guard = state.vault.lock();
            let vault = guard
                .as_ref()
                .context(ui_text("The vault is locked.", "Tresor ist gesperrt."))?;
            let entry = vault.get(&id).context(ui_text(
                "Vault entry not found.",
                "Tresoreintrag nicht gefunden.",
            ))?;
            match entry.kind.as_str() {
                "password" => self.password = Some(Zeroizing::new(entry.secret.clone())),
                "ssh_key" => self.private_key = Some(Zeroizing::new(entry.secret.clone())),
                _ => bail!(ui_text(
                    "Invalid SSH vault entry.",
                    "Ungültiger SSH-Tresoreintrag."
                )),
            }
        }

        if let Some(socket) = self.agent {
            return agent_auth(handle, username, &socket).await;
        }
        if let Some(path) = self.key_path {
            let meta = tokio::fs::metadata(&path)
                .await
                .context("SSH-Schlüsseldatei nicht gefunden.")?;
            if !meta.is_file() || meta.len() > 512 * 1024 {
                bail!("Ungültige SSH-Schlüsseldatei.");
            }
            self.private_key = Some(Zeroizing::new(
                tokio::fs::read_to_string(path)
                    .await
                    .context("SSH-Schlüssel kann nicht gelesen werden.")?,
            ));
        }
        let response = if let Some(key) = self.private_key {
            let phrase = self.passphrase;
            let parsed = tokio::task::spawn_blocking(move || {
                let passphrase = phrase
                    .as_ref()
                    .map(|s| s.as_str())
                    .filter(|s| !s.is_empty());
                russh::keys::decode_secret_key(&key, passphrase)
            })
            .await?
            .context(ui_text(
                "Invalid SSH key or passphrase.",
                "SSH-Schlüssel oder Passphrase ungültig.",
            ))?;
            let hash = if parsed.algorithm().is_rsa() {
                handle.best_supported_rsa_hash().await?.flatten()
            } else {
                None
            };
            handle
                .authenticate_publickey(
                    username,
                    PrivateKeyWithHashAlg::new(Arc::new(parsed), hash),
                )
                .await?
        } else if let Some(password) = self.password {
            handle
                .authenticate_password(username, password.as_str())
                .await?
        } else {
            bail!("Keine SSH-Anmeldedaten angegeben.");
        };
        if !response.success() {
            bail!(ui_text(
                "SSH login failed. Check the username and credentials.",
                "SSH-Anmeldung abgelehnt. Benutzername und Anmeldedaten prüfen."
            ));
        }
        Ok(())
    }
}

fn agent_socket() -> Result<PathBuf, String> {
    #[cfg(unix)]
    return std::env::var_os("SSH_AUTH_SOCK")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| {
            ui_text(
                "SSH_AUTH_SOCK is missing. Start the SSH agent.",
                "SSH_AUTH_SOCK fehlt. Bitte SSH-Agent starten.",
            )
            .into()
        });
    #[cfg(windows)]
    return Ok(PathBuf::from(r"\\.\pipe\openssh-ssh-agent"));
}

async fn agent_auth(handle: &mut Transport, username: &str, socket: &Path) -> Result<()> {
    #[cfg(unix)]
    let agent = AgentClient::connect_uds(socket).await;
    #[cfg(windows)]
    let agent = AgentClient::connect_named_pipe(socket).await;
    let mut agent = agent.context(ui_text(
        "Could not reach the SSH agent.",
        "SSH-Agent nicht erreichbar.",
    ))?;
    if let Some(binding) = handle.agent_session_binding() {
        // The optional OpenSSH extension allows destination-constrained identities.
        let _ = agent.bind_session(binding, false).await;
    }
    let identities = agent.request_identities().await?;
    if identities.is_empty() {
        bail!(ui_text(
            "The SSH agent has no keys.",
            "Keine Schlüssel im SSH-Agent."
        ));
    }
    for identity in identities {
        let hash = if identity.public_key().algorithm().is_rsa() {
            handle.best_supported_rsa_hash().await?.flatten()
        } else {
            None
        };
        let result = match identity {
            AgentIdentity::PublicKey { key, .. } => {
                handle
                    .authenticate_publickey_with(username, key, hash, &mut agent)
                    .await?
            }
            AgentIdentity::Certificate { certificate, .. } => {
                handle
                    .authenticate_certificate_with(username, certificate, hash, &mut agent)
                    .await?
            }
        };
        if result.success() {
            return Ok(());
        }
    }
    bail!(ui_text(
        "No keys offered by the SSH agent were accepted.",
        "Kein Schlüssel im SSH-Agent wurde akzeptiert."
    ))
}

enum Output {
    Shell(Terminal),
    Sftp(Channel<PtyEvent>),
}

fn connection_lost() -> PtyEvent {
    PtyEvent::Error {
        message: format!(
            "SSH transport: {}",
            ui_text("Connection lost.", "Verbindung unterbrochen.")
        ),
    }
}

struct Terminal {
    x11: Option<Channel<XEvent>>,
    events: Channel<PtyEvent>,
    cols: u16,
    rows: u16,
    utf8: Utf8Stream,
}

impl Terminal {
    fn data(&mut self, bytes: &[u8]) -> Result<()> {
        let data = self.utf8.push(bytes);
        if !data.is_empty() {
            self.events.send(PtyEvent::Data { data })?;
        }
        Ok(())
    }

    async fn wait_success(
        &mut self,
        channel: &mut russh::Channel<client::Msg>,
        name: &str,
    ) -> Result<()> {
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Success) => return Ok(()),
                Some(ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. }) => {
                    self.data(&data)?
                }
                Some(ChannelMsg::Close | ChannelMsg::Failure | ChannelMsg::Eof) | None => {
                    bail!(
                        "{} {name}.",
                        ui_text("The SSH server rejected", "SSH-Server verweigert")
                    )
                }
                _ => {}
            }
        }
    }

    async fn open(
        &mut self,
        handle: &Transport,
        display: &DisplaySlot,
    ) -> Result<(ChannelReadHalf, ChannelWriteHalf<client::Msg>)> {
        let mut channel = handle.channel_open_session().await?;
        channel
            .request_pty(
                true,
                "xterm-256color",
                self.cols.into(),
                self.rows.into(),
                0,
                0,
                &[],
            )
            .await?;
        self.wait_success(&mut channel, "PTY").await?;
        if let Some(events) = self.x11.take() {
            let server = XServer::new(events)?;
            channel
                .request_x11(true, false, "MIT-MAGIC-COOKIE-1", server.cookie(), 0)
                .await?;
            self.wait_success(&mut channel, "X11").await?;
            display.set(server).map_err(|_| {
                anyhow::anyhow!(ui_text(
                    "X11 already enabled.",
                    "X11 ist bereits aktiviert."
                ))
            })?;
        }
        channel.request_shell(true).await?;
        self.wait_success(&mut channel, "Shell").await?;
        Ok(channel.split())
    }

    async fn stream(
        &mut self,
        mut reader: ChannelReadHalf,
        closed: oneshot::Receiver<PtyEvent>,
    ) -> Option<PtyEvent> {
        let mut status = None;
        let mut ended = false;
        while let Some(message) = reader.wait().await {
            match message {
                ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => {
                    if self.data(&data).is_err() {
                        return None;
                    }
                }
                ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status as i32),
                ChannelMsg::ExitSignal { .. } => status = Some(128),
                ChannelMsg::Eof => ended = true,
                ChannelMsg::Close => {
                    ended = true;
                    break;
                }
                _ => {}
            }
        }
        let data = self.utf8.finish();
        if !data.is_empty() {
            let _ = self.events.send(PtyEvent::Data { data });
        }
        // russh delivers an explicit Close for a channel shutdown. An empty
        // channel without a close, EOF, exit status or SSH disconnect packet
        // indicates a lost transport, including a missed keepalive.
        if ended || status.is_some() {
            Some(PtyEvent::Exit {
                code: status.unwrap_or(255),
            })
        } else {
            Some(closed.await.unwrap_or_else(|_| connection_lost()))
        }
    }
}

async fn connect(
    state: &AppState,
    host: &str,
    port: u16,
    username: &str,
    mut credentials: Credentials,
    approved: Option<String>,
    mut output: Option<Output>,
) -> Result<SshConnectResult> {
    let profile_id = credentials.profile_id.take();
    let (handshake, gateways, route) = handshake::open(
        state,
        host,
        port,
        username,
        approved,
        credentials.jump.take(),
        credentials.keepalive_secs,
    )
    .await?;
    let mut target = match handshake {
        Handshake::Unknown(result) => return Ok(result),
        Handshake::Ready(target) => target,
    };
    let mut handle = target.handle;
    if let Some(ref channel) = credentials.interactive {
        if credentials.agent.is_some()
            || credentials.password.is_some()
            || credentials.private_key.is_some()
            || credentials.key_path.is_some()
            || credentials.vault_id.is_some()
            || credentials.passphrase.is_some()
        {
            bail!("Interaktive Anmeldung darf nicht mit anderen Zugangsdaten kombiniert werden.");
        }
        interactive::authenticate(&state.ssh_auth, channel, &mut handle, username).await?;
    } else {
        timeout(
            Duration::from_secs(60),
            credentials.authenticate(state, &mut handle, username),
        )
        .await
        .context("Zeitüberschreitung bei der SSH-Anmeldung.")??;
    }
    let (input, reader) = if let Some(Output::Shell(term)) = &mut output {
        let (read, write) = timeout(CONNECT_TIMEOUT, term.open(&handle, &target.display))
            .await
            .context("SSH-Shell antwortet nicht.")??;
        (Some(AsyncMutex::new(write)), Some(read))
    } else {
        (None, None)
    };

    let id = uuid::Uuid::new_v4().to_string();
    let sessions = state.ssh_sessions.clone();
    sessions.lock().insert(
        id.clone(),
        Arc::new(SshSession {
            handle,
            gateways,
            input,
            tunnels: target.tunnels,
            profile_id,
            route,
        }),
    );
    target.result.id = id.clone();
    tokio::spawn(async move {
        let notification = match (output, reader) {
            (Some(Output::Shell(mut term)), Some(reader)) => term
                .stream(reader, target.closed)
                .await
                .map(|event| (term.events, event)),
            (Some(Output::Sftp(events)), _) => Some((
                events,
                target.closed.await.unwrap_or_else(|_| connection_lost()),
            )),
            _ => {
                let _ = target.closed.await;
                None
            }
        };
        // A user-initiated disconnect already removed this session. Do not
        // dispatch a late transport error that could trigger a retry.
        if disconnect(&sessions, &id).await {
            if let Some((events, event)) = notification {
                let _ = events.send(event);
            }
        }
    });
    Ok(target.result)
}

async fn disconnect(sessions: &Sessions, id: &str) -> bool {
    let session = sessions.lock().remove(id);
    if let Some(session) = session {
        session.tunnels.lock().clear();
        // Close the destination first, then work out towards the first gateway.
        for handle in std::iter::once(&session.handle).chain(session.gateways.iter().rev()) {
            let _ = timeout(
                Duration::from_secs(3),
                handle.disconnect(Disconnect::ByApplication, "", "en"),
            )
            .await;
        }
        true
    } else {
        false
    }
}

#[tauri::command]
pub async fn pick_key_file() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .set_title(crate::ui_text(
            "Select private SSH key",
            "Privaten SSH-Schlüssel wählen",
        ))
        .pick_file()
        .await
        .map(|file| file.path().to_string_lossy().into_owned())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn ssh_connect_cmd(
    attempts: State<'_, attempt::Attempts>,
    ticket: uuid::Uuid,
    state: State<'_, AppState>,
    webview: Webview,
    profile_id: Option<String>,
    host: String,
    port: u16,
    username: String,
    password: Option<String>,
    private_key_pem: Option<String>,
    vault_id: Option<String>,
    use_agent: Option<bool>,
    key_path: Option<String>,
    passphrase: Option<String>,
    trust_fingerprint: Option<String>,
    jump: Option<JumpRoute<Jump>>,
    keepalive_secs: Option<u16>,
    cols: Option<u16>,
    rows: Option<u16>,
    on_event: Option<JavaScriptChannelId>,
    on_disconnect: Option<JavaScriptChannelId>,
    on_auth: Option<JavaScriptChannelId>,
    on_x11: Option<JavaScriptChannelId>,
) -> Result<SshConnectResult, String> {
    if on_x11.is_some() && on_event.is_none() {
        return Err(
            crate::ui_text("X11 requires an SSH shell.", "X11 benötigt eine SSH-Shell.").into(),
        );
    }
    let interactive = on_auth.map(|id| id.channel_on(webview.clone()));
    let output = match (on_event, on_disconnect) {
        (Some(id), None) => Some(Output::Shell(Terminal {
            x11: on_x11.map(|channel| channel.channel_on(webview.clone())),
            events: id.channel_on(webview),
            cols: cols.filter(|&v| v > 0).unwrap_or(80),
            rows: rows.filter(|&v| v > 0).unwrap_or(24),
            utf8: Utf8Stream::default(),
        })),
        (None, Some(id)) => Some(Output::Sftp(id.channel_on(webview))),
        (None, None) => None,
        (Some(_), Some(_)) => {
            return Err(crate::ui_text(
                "Choose either shell or SFTP events.",
                "Entweder Shell- oder SFTP-Ereignisse wählen.",
            )
            .into())
        }
    };
    let credentials = Credentials {
        keepalive_secs,
        profile_id,
        jump,
        interactive,
        password: password.map(Zeroizing::new),
        private_key: private_key_pem.map(Zeroizing::new),
        vault_id,
        agent: use_agent.unwrap_or(false).then(agent_socket).transpose()?,
        key_path,
        passphrase: passphrase.map(Zeroizing::new),
    };
    attempts
        .run(ticket, async {
            connect(
                &state,
                &host,
                port,
                &username,
                credentials,
                trust_fingerprint,
                output,
            )
            .await
            .map_err(handshake::format_error)
        })
        .await
}

pub(crate) async fn write_macro(state: &AppState, id: &str, data: String) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    let session = session(state, id)?;
    let input = session.input()?.lock().await;
    // Await the SSH channel window while holding the same input lock as
    // keyboard writes. Dropping this writer never sends EOF.
    input
        .make_writer()
        .write_all(data.as_bytes())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ssh_write(state: State<'_, AppState>, id: String, data: String) -> Result<(), String> {
    session(&state, &id)?
        .input()?
        .lock()
        .await
        .data_bytes(data.into_bytes())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ssh_resize(
    state: State<'_, AppState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    session(&state, &id)?
        .input()?
        .lock()
        .await
        .window_change(cols.max(1).into(), rows.max(1).into(), 0, 0)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ssh_disconnect(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.macro_writes.close(&id);
    disconnect(&state.ssh_sessions, &id).await;
    Ok(())
}

#[tauri::command]
pub fn ssh_list(state: State<'_, AppState>) -> Vec<String> {
    state.ssh_sessions.lock().keys().cloned().collect()
}

#[cfg(test)]
#[tokio::test]
async fn macro_input_uses_existing_authenticated_ssh_channel() -> Result<()> {
    let (port, _) = tests::server().await;
    let state = tests::temp_state();
    let probe = connect(
        &state,
        "localhost",
        port,
        "alice",
        tests::password(),
        None,
        None,
    )
    .await?;
    let (events, rx) = crate::pty::test_channel();
    let terminal = Terminal {
        x11: None,
        cols: 100,
        rows: 30,
        utf8: Utf8Stream::default(),
        events,
    };
    let opened = connect(
        &state,
        "localhost",
        port,
        "alice",
        tests::password(),
        Some(probe.fingerprint),
        Some(Output::Shell(terminal)),
    )
    .await?;
    crate::macro_io::write(
        &state,
        &opened.id,
        crate::macro_io::Kind::Ssh,
        "check".into(),
        uuid::Uuid::new_v4(),
    )
    .await
    .map_err(anyhow::Error::msg)?;
    let event =
        tokio::task::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(3))).await??;
    assert!(matches!(event,PtyEvent::Data{data} if data=="check"));
    assert!(disconnect(&state.ssh_sessions, &opened.id).await);
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}
