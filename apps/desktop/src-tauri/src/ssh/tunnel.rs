//! A local port forward exists only while both its listener and the parent
//! SSH session are alive. Aborting the listener also drops its client JoinSet.

use std::{
    net::IpAddr,
    sync::{Arc, Weak},
};

use serde::Serialize;
use tauri::State;
use tokio::{
    io::copy_bidirectional,
    net::TcpListener,
    task::{JoinHandle, JoinSet},
    time::timeout,
};

use super::{session, AppState, SshSession, CONNECT_TIMEOUT};

#[derive(Clone, Serialize)]
pub struct TunnelConfig {
    id: String,
    ssh_session_id: String,
    bind_host: String,
    bind_port: u16,
    target_host: String,
    target_port: u16,
    active: bool,
}

pub(super) struct Tunnel {
    config: TunnelConfig,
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
            "Der lokale Tunnel darf nur an eine Loopback-Adresse gebunden werden.".into()
        })
}

pub(super) async fn serve(
    listener: TcpListener,
    session: Weak<SshSession>,
    target: String,
    port: u16,
) {
    let mut clients = JoinSet::new();
    loop {
        tokio::select! {
            accepted = listener.accept(), if clients.len() < 128 => {
                let Ok((mut socket, peer)) = accepted else { break };
                let Some(session) = session.upgrade() else { break };
                let target = target.clone();
                clients.spawn(async move {
                    let result = timeout(CONNECT_TIMEOUT, session.handle.channel_open_direct_tcpip(
                        target, port.into(), peer.ip().to_string(), peer.port().into(),
                    )).await;
                    drop(session);
                    if let Ok(Ok(channel)) = result {
                        let _ = copy_bidirectional(&mut socket, &mut channel.into_stream()).await;
                    }
                });
            }
            _ = clients.join_next(), if !clients.is_empty() => {}
        }
    }
}

#[tauri::command]
pub fn tunnel_list(state: State<'_, AppState>) -> Vec<TunnelConfig> {
    let mut configs = Vec::new();
    for session in state.ssh_sessions.lock().values() {
        let mut tunnels = session.tunnels.lock();
        tunnels.retain(|tunnel| !tunnel.task.is_finished());
        configs.extend(tunnels.iter().map(|tunnel| tunnel.config.clone()));
    }
    configs
}

#[tauri::command]
pub async fn tunnel_open(
    state: State<'_, AppState>,
    ssh_id: String,
    bind_host: String,
    bind_port: u16,
    target_host: String,
    target_port: u16,
) -> Result<String, String> {
    let session = session(&state, &ssh_id)?;
    let local = loopback(bind_host.trim())?;
    if target_host.trim().is_empty()
        || target_host.contains(char::is_whitespace)
        || target_port == 0
    {
        return Err("Ungültiges Tunnelziel.".into());
    }
    let listener = TcpListener::bind((local, bind_port))
        .await
        .map_err(|e| format!("Lokaler Port nicht verfügbar: {e}"))?;
    let bind_port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let id = uuid::Uuid::new_v4().to_string();
    let sessions = state.ssh_sessions.lock();
    if !sessions.contains_key(&ssh_id) || session.handle.is_closed() {
        return Err("SSH-Sitzung ist geschlossen.".into());
    }
    let task = tokio::spawn(serve(
        listener,
        Arc::downgrade(&session),
        target_host.clone(),
        target_port,
    ));
    let config = TunnelConfig {
        id: id.clone(),
        ssh_session_id: ssh_id,
        bind_host: local.to_string(),
        bind_port,
        target_host,
        target_port,
        active: true,
    };
    session.tunnels.lock().push(Tunnel { config, task });
    Ok(id)
}

#[tauri::command]
pub fn tunnel_close(state: State<'_, AppState>, tunnel_id: String) {
    for session in state.ssh_sessions.lock().values() {
        session
            .tunnels
            .lock()
            .retain(|tunnel| tunnel.config.id != tunnel_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forwarding_never_listens_on_an_external_interface() {
        for host in ["localhost", "127.0.0.1", "::1"] {
            assert!(loopback(host).unwrap().is_loopback());
        }
        for host in ["0.0.0.0", "::", "10.0.0.1", "example.org"] {
            assert!(loopback(host).is_err());
        }
    }
}
