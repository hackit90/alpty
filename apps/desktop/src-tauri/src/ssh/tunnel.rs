//! Session-scoped, loopback-only port forwarding. Listener tasks own their
//! active connections so closing a tunnel also closes its existing streams.

use std::{
    net::{IpAddr, SocketAddr},
    sync::{Arc, Weak},
};

use parking_lot::Mutex;
use russh::client;
use serde::{Deserialize, Serialize};
use tauri::State;
use tokio::{
    net::{TcpListener, TcpStream},
    sync::mpsc,
    task::{JoinHandle, JoinSet},
    time::timeout,
};
use zeroize::Zeroizing;

use super::{session, socks, AppState, SshSession, CONNECT_TIMEOUT};
use crate::ui_text;

mod traffic;
pub(super) use traffic::Traffic;
pub mod saved;
pub(super) use saved::Peer;

const MAX_CLIENTS: usize = 128;

#[derive(Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Local,
    Remote,
    Dynamic,
}

#[derive(Clone, Serialize)]
pub struct TunnelConfig {
    id: String,
    ssh_session_id: String,
    mode: Mode,
    bind_host: String,
    bind_port: u16,
    target_host: String,
    target_port: u16,
    active: bool,
    saved_id: Option<String>,
    bytes_forward: u64,
    bytes_return: u64,
}

type Incoming = (russh::Channel<client::Msg>, client::ChannelOpenHandle);
pub(super) type Tunnels = Arc<Mutex<Vec<Tunnel>>>;

pub(super) struct Tunnel {
    config: TunnelConfig,
    requested_port: u16,
    traffic: Arc<Traffic>,
    incoming: Option<mpsc::Sender<Incoming>>,
    task: JoinHandle<()>,
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn loopback(host: &str) -> Result<IpAddr, String> {
    if host.eq_ignore_ascii_case("localhost") {
        return Ok(IpAddr::from([127, 0, 0, 1]));
    }
    host.parse::<IpAddr>()
        .ok()
        .filter(IpAddr::is_loopback)
        .ok_or_else(|| {
            ui_text(
                "Use a loopback address (127.0.0.1 or ::1).",
                "Eine Loopback-Adresse verwenden (127.0.0.1 oder ::1).",
            )
            .into()
        })
}

pub(super) enum LocalTarget {
    Fixed(String, u16),
    Socks(Zeroizing<String>),
}

async fn local_client(
    mut socket: TcpStream,
    peer: SocketAddr,
    session: Weak<SshSession>,
    target: Arc<LocalTarget>,
    traffic: Arc<Traffic>,
) {
    let (host, port) = match &*target {
        LocalTarget::Fixed(host, port) => (host.clone(), *port),
        LocalTarget::Socks(password) => {
            match timeout(
                CONNECT_TIMEOUT,
                socks::request(&mut socket, password.as_bytes()),
            )
            .await
            {
                Ok(Ok(Some(address))) => address,
                _ => return,
            }
        }
    };
    let Some(session) = session.upgrade() else {
        return;
    };
    let result = timeout(
        CONNECT_TIMEOUT,
        session.handle.channel_open_direct_tcpip(
            host,
            port.into(),
            peer.ip().to_string(),
            peer.port().into(),
        ),
    )
    .await;
    drop(session);
    if matches!(&*target, LocalTarget::Socks(_)) {
        let status = match &result {
            Ok(Ok(_)) => 0,
            Ok(Err(_)) => 5,
            Err(_) => 6,
        };
        if socks::reply(&mut socket, status).await.is_err() {
            return;
        }
    }
    if let Ok(Ok(channel)) = result {
        let _ = traffic.relay(socket, channel.into_stream()).await;
    }
}

pub(super) async fn serve(
    listener: TcpListener,
    session: Weak<SshSession>,
    target: LocalTarget,
    traffic: Arc<Traffic>,
) {
    let mut clients = JoinSet::new();
    let target = Arc::new(target);
    loop {
        tokio::select! {
            accepted = listener.accept(), if clients.len() < MAX_CLIENTS => {
                let Ok((socket, peer)) = accepted else { break };
                if peer.ip().is_loopback() {
                    clients.spawn(local_client(socket, peer, session.clone(), target.clone(), traffic.clone()));
                }
            }
            _ = clients.join_next(), if !clients.is_empty() => {}
        }
    }
}

// Called by russh's event loop. Never connect or wait for capacity in that
// loop. Dropping an unopened channel's reply rejects the request.
pub(super) fn forwarded(
    tunnels: &Tunnels,
    address: &str,
    port: u32,
    origin: &str,
    incoming: Incoming,
) {
    let Ok(ip) = address.parse::<IpAddr>() else {
        return;
    };
    if !ip.is_loopback() || !origin.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback()) {
        return;
    }
    let bind = ip.to_string();
    let tunnels = tunnels.lock();
    let sender = tunnels.iter().find_map(|tunnel| {
        let config = &tunnel.config;
        if config.bind_host == bind && u32::from(config.bind_port) == port {
            tunnel.incoming.as_ref()
        } else {
            None
        }
    });
    if let Some(sender) = sender {
        let _ = sender.try_send(incoming);
    }
}

async fn remote_listener(
    mut requests: mpsc::Receiver<Incoming>,
    destination: SocketAddr,
    traffic: Arc<Traffic>,
) {
    let mut clients = JoinSet::new();
    loop {
        tokio::select! {
            next = requests.recv() => {
                let Some((channel, reply)) = next else { break };
                if clients.len() >= MAX_CLIENTS {
                    continue;
                }
                let traffic = traffic.clone();
                clients.spawn(async move {
                    let Ok(Ok(socket)) = timeout(CONNECT_TIMEOUT, TcpStream::connect(destination)).await else {
                        reply.reject(russh::ChannelOpenFailure::ConnectFailed).await;
                        return;
                    };
                    reply.accept().await;
                    let _ = traffic.relay(channel.into_stream(), socket).await;
                });
            }
            _ = clients.join_next(), if !clients.is_empty() => {}
        }
    }
}

pub(crate) fn active_forward(state: &AppState, id: &str, host: &str, port: u16) -> bool {
    state.ssh_sessions.lock().values().any(|session| {
        !session.handle.is_closed()
            && session.tunnels.lock().iter().any(|t| {
                t.config.id == id
                    && t.config.mode == Mode::Local
                    && t.config.bind_host == host
                    && t.config.bind_port == port
                    && !t.task.is_finished()
            })
    })
}

#[tauri::command]
pub fn tunnel_list(state: State<'_, AppState>) -> Vec<TunnelConfig> {
    list(&state)
}

fn list(state: &AppState) -> Vec<TunnelConfig> {
    let mut configs = Vec::new();
    for session in state.ssh_sessions.lock().values() {
        let mut tunnels = session.tunnels.lock();
        tunnels.retain(|tunnel| !tunnel.task.is_finished());
        if !session.handle.is_closed() {
            configs.extend(tunnels.iter().map(|tunnel| {
                let mut config = tunnel.config.clone();
                (config.bytes_forward, config.bytes_return) = tunnel.traffic.snapshot();
                config
            }));
        }
    }
    configs
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn tunnel_open(
    state: State<'_, AppState>,
    ssh_id: String,
    bind_host: String,
    bind_port: u16,
    target_host: String,
    target_port: u16,
    mode: Option<Mode>,
    socks_password: Option<String>,
) -> Result<String, String> {
    let config = TunnelConfig {
        id: uuid::Uuid::new_v4().to_string(),
        ssh_session_id: ssh_id,
        mode: mode.unwrap_or_default(),
        bind_host,
        bind_port,
        target_host,
        target_port,
        active: true,
        saved_id: None,
        bytes_forward: 0,
        bytes_return: 0,
    };
    open(&state, config, socks_password.map(Zeroizing::new)).await
}

async fn open(
    state: &AppState,
    mut config: TunnelConfig,
    password: Option<Zeroizing<String>>,
) -> Result<String, String> {
    let session = session(state, &config.ssh_session_id)?;
    let bind_ip = loopback(config.bind_host.trim())?;
    config.bind_host = bind_ip.to_string();
    if config.mode != Mode::Dynamic
        && (config.target_host.is_empty()
            || config.target_host.len() > 255
            || config
                .target_host
                .contains(['@', '/', '\\', '?', '#', '[', ']'])
            || (config.target_host.contains(':')
                && config.target_host.parse::<std::net::Ipv6Addr>().is_err())
            || config.target_host.contains(char::is_whitespace)
            || config.target_host.contains(char::is_control)
            || config.target_port == 0)
    {
        return Err(ui_text("Invalid tunnel destination.", "Ungültiges Tunnelziel.").into());
    }
    let requested_port = config.bind_port;
    let traffic = Arc::new(Traffic::default());
    let (task, incoming) = if config.mode == Mode::Remote {
        let destination = SocketAddr::new(loopback(&config.target_host)?, config.target_port);
        config.target_host = destination.ip().to_string();
        let allocated = timeout(
            CONNECT_TIMEOUT,
            session
                .handle
                .tcpip_forward(config.bind_host.clone(), config.bind_port.into()),
        )
        .await
        .map_err(|_| {
            ui_text(
                "Remote listener timed out.",
                "Zeitüberschreitung am entfernten Port.",
            )
        })?
        .map_err(|e| {
            format!(
                "{}: {e}",
                ui_text(
                    "Remote forwarding failed",
                    "Entfernte Weiterleitung fehlgeschlagen"
                )
            )
        })?;
        if config.bind_port == 0 {
            config.bind_port = u16::try_from(allocated)
                .ok()
                .filter(|&port| port != 0)
                .ok_or_else(|| ui_text("Invalid remote port.", "Ungültiger entfernter Port."))?;
        }
        let (sender, receiver) = mpsc::channel(16);
        (
            tokio::spawn(remote_listener(receiver, destination, traffic.clone())),
            Some(sender),
        )
    } else {
        let target = if config.mode == Mode::Dynamic {
            let password = password
                .filter(|p| (12..=255).contains(&p.len()))
                .ok_or_else(|| {
                    ui_text(
                        "Use a SOCKS5 password of 12–255 UTF-8 bytes.",
                        "Ein SOCKS5-Passwort mit 12–255 UTF-8-Bytes verwenden.",
                    )
                })?;
            config.target_host.clear();
            config.target_port = 0;
            LocalTarget::Socks(password)
        } else {
            LocalTarget::Fixed(config.target_host.clone(), config.target_port)
        };
        let listener = TcpListener::bind((bind_ip, config.bind_port))
            .await
            .map_err(|e| {
                format!(
                    "{}: {e}",
                    ui_text("Local port unavailable", "Lokaler Port nicht verfügbar")
                )
            })?;
        config.bind_port = listener.local_addr().map_err(|e| e.to_string())?.port();
        (
            tokio::spawn(serve(
                listener,
                Arc::downgrade(&session),
                target,
                traffic.clone(),
            )),
            None,
        )
    };

    let id = config.id.clone();
    let tunnel = Tunnel {
        requested_port,
        traffic,
        config,
        task,
        incoming,
    };
    let sessions = state.ssh_sessions.lock();
    if !sessions.contains_key(&tunnel.config.ssh_session_id) || session.handle.is_closed() {
        return Err(ui_text("SSH session closed.", "SSH-Sitzung ist geschlossen.").into());
    }
    session.tunnels.lock().push(tunnel);
    Ok(id)
}

#[tauri::command]
pub async fn tunnel_close(state: State<'_, AppState>, tunnel_id: String) -> Result<(), String> {
    close(&state, &tunnel_id).await
}

async fn close(state: &AppState, tunnel_id: &str) -> Result<(), String> {
    let removed = state.ssh_sessions.lock().values().find_map(|session| {
        let mut tunnels = session.tunnels.lock();
        let index = tunnels
            .iter()
            .position(|tunnel| tunnel.config.id == tunnel_id)?;
        let config = tunnels.swap_remove(index).config.clone();
        Some((session.clone(), config))
    });
    state.saved_tunnels.disarm(tunnel_id);
    if let Some((session, config)) = removed {
        // Routing is already disabled if the server rejects cancellation.
        if config.mode == Mode::Remote && !session.handle.is_closed() {
            timeout(
                CONNECT_TIMEOUT,
                session
                    .handle
                    .cancel_tcpip_forward(config.bind_host, config.bind_port.into()),
            )
            .await
            .map_err(|_| {
                ui_text(
                    "Remote cancellation timed out.",
                    "Zeitüberschreitung beim Schließen des entfernten Ports.",
                )
            })?
            .map_err(|e| {
                format!(
                    "{}: {e}",
                    ui_text(
                        "Remote cancellation failed",
                        "Entfernter Port konnte nicht geschlossen werden"
                    )
                )
            })?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
