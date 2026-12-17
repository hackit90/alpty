//! One authenticated SSH transport per tab. The shell, SFTP and local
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
    AppState,
};
use trust::{Client, HostKeyStatus};

pub(crate) mod interactive;
pub mod sftp;
mod trust;
pub mod tunnel;
pub use trust::KnownHostsStore;

#[cfg(test)]
mod tests;

type Transport = Handle<Client>;
type Input = AsyncMutex<ChannelWriteHalf<client::Msg>>;
pub type Sessions = Arc<Mutex<HashMap<String, Arc<SshSession>>>>;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

pub struct SshSession {
    handle: Transport,
    input: Option<Input>,
    tunnels: Mutex<Vec<tunnel::Tunnel>>,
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
}

#[derive(Default)]
struct Credentials {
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
            let vault = guard.as_ref().context("Tresor ist gesperrt.")?;
            let entry = vault.get(&id).context("Tresoreintrag nicht gefunden.")?;
            match entry.kind.as_str() {
                "password" => self.password = Some(Zeroizing::new(entry.secret.clone())),
                "ssh_key" => self.private_key = Some(Zeroizing::new(entry.secret.clone())),
                _ => bail!("Ungültiger SSH-Tresoreintrag."),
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
            .context("SSH-Schlüssel oder Passphrase ungültig.")?;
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
            bail!("SSH-Anmeldung abgelehnt. Benutzername und Anmeldedaten prüfen.");
        }
        Ok(())
    }
}

fn agent_socket() -> Result<PathBuf, String> {
    #[cfg(unix)]
    return std::env::var_os("SSH_AUTH_SOCK")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| "SSH_AUTH_SOCK fehlt. Bitte SSH-Agent starten.".into());
    #[cfg(windows)]
    return Ok(PathBuf::from(r"\\.\pipe\openssh-ssh-agent"));
}

async fn agent_auth(handle: &mut Transport, username: &str, socket: &Path) -> Result<()> {
    #[cfg(unix)]
    let agent = AgentClient::connect_uds(socket).await;
    #[cfg(windows)]
    let agent = AgentClient::connect_named_pipe(socket).await;
    let mut agent = agent.context("SSH-Agent nicht erreichbar.")?;
    if let Some(binding) = handle.agent_session_binding() {
        // The optional OpenSSH extension allows destination-constrained identities.
        let _ = agent.bind_session(binding, false).await;
    }
    let identities = agent.request_identities().await?;
    if identities.is_empty() {
        bail!("Keine Schlüssel im SSH-Agent.");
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
    bail!("Kein Schlüssel im SSH-Agent wurde akzeptiert.")
}

struct Terminal {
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
                    bail!("SSH-Server hat {name} abgelehnt.")
                }
                _ => {}
            }
        }
    }

    async fn open(
        &mut self,
        handle: &Transport,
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
        channel.request_shell(true).await?;
        self.wait_success(&mut channel, "Shell").await?;
        Ok(channel.split())
    }

    async fn stream(mut self, mut reader: ChannelReadHalf) {
        let mut status = None;
        while let Some(message) = reader.wait().await {
            match message {
                ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => {
                    if self.data(&data).is_err() {
                        return;
                    }
                }
                ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status as i32),
                ChannelMsg::ExitSignal { .. } => status = Some(128),
                ChannelMsg::Close => break,
                _ => {}
            }
        }
        let data = self.utf8.finish();
        if !data.is_empty() {
            let _ = self.events.send(PtyEvent::Data { data });
        }
        let _ = self.events.send(PtyEvent::Exit {
            code: status.unwrap_or(255),
        });
    }
}

async fn connect(
    state: &AppState,
    host: &str,
    port: u16,
    username: &str,
    credentials: Credentials,
    approved: Option<String>,
    mut terminal: Option<Terminal>,
) -> Result<SshConnectResult> {
    let host = host.trim();
    let host = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host);
    if host.is_empty()
        || host.contains(char::is_whitespace)
        || port == 0
        || username.trim().is_empty()
    {
        bail!("Ungültiger SSH-Host, Port oder Benutzername.");
    }

    let (lifetime, closed) = oneshot::channel();
    let verification = Arc::new(Mutex::new(None));
    let handler = Client {
        store: state.known_hosts.clone(),
        endpoint: trust::endpoint(host, port),
        approved,
        verification: verification.clone(),
        _lifetime: lifetime,
    };
    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(30)),
        nodelay: true,
        ..Default::default()
    });
    let connection = timeout(
        CONNECT_TIMEOUT,
        client::connect(config, (host, port), handler),
    )
    .await
    .context("Zeitüberschreitung beim SSH-Verbindungsaufbau.")?;
    let verified = verification.lock().take();
    // The first handshake with an unknown server ends here, before credentials
    // are loaded. A retry must present exactly the user-approved fingerprint.
    if let Some((HostKeyStatus::Unknown, fingerprint)) = verified {
        return Ok(SshConnectResult {
            id: String::new(),
            host_key_status: HostKeyStatus::Unknown,
            fingerprint,
        });
    }
    let mut handle = connection.context("SSH-Verbindung fehlgeschlagen")?;
    let (host_key_status, fingerprint) = verified.context("Kein SSH-Hostschlüssel empfangen.")?;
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
    let (input, output) = if let Some(ref mut term) = terminal {
        let (read, write) = timeout(CONNECT_TIMEOUT, term.open(&handle))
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
            input,
            tunnels: Mutex::default(),
        }),
    );
    let session_id = id.clone();
    tokio::spawn(async move {
        if let (Some(term), Some(reader)) = (terminal, output) {
            term.stream(reader).await;
        } else {
            let _ = closed.await;
        }
        disconnect(&sessions, &session_id).await;
    });
    Ok(SshConnectResult {
        id,
        host_key_status,
        fingerprint,
    })
}

async fn disconnect(sessions: &Sessions, id: &str) {
    let session = sessions.lock().remove(id);
    if let Some(session) = session {
        session.tunnels.lock().clear();
        let _ = timeout(
            Duration::from_secs(3),
            session
                .handle
                .disconnect(Disconnect::ByApplication, "", "en"),
        )
        .await;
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
    state: State<'_, AppState>,
    webview: Webview,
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
    cols: Option<u16>,
    rows: Option<u16>,
    on_event: Option<JavaScriptChannelId>,
    on_auth: Option<JavaScriptChannelId>,
) -> Result<SshConnectResult, String> {
    let interactive = on_auth.map(|id| id.channel_on(webview.clone()));
    let terminal = on_event.map(|id| Terminal {
        events: id.channel_on(webview),
        cols: cols.filter(|&v| v > 0).unwrap_or(80),
        rows: rows.filter(|&v| v > 0).unwrap_or(24),
        utf8: Utf8Stream::default(),
    });
    let credentials = Credentials {
        interactive,
        password: password.map(Zeroizing::new),
        private_key: private_key_pem.map(Zeroizing::new),
        vault_id,
        agent: use_agent.unwrap_or(false).then(agent_socket).transpose()?,
        key_path,
        passphrase: passphrase.map(Zeroizing::new),
    };
    connect(
        &state,
        &host,
        port,
        &username,
        credentials,
        trust_fingerprint,
        terminal,
    )
    .await
    .map_err(|e| format!("{e:#}"))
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
    disconnect(&state.ssh_sessions, &id).await;
    Ok(())
}

#[tauri::command]
pub fn ssh_list(state: State<'_, AppState>) -> Vec<String> {
    state.ssh_sessions.lock().keys().cloned().collect()
}
