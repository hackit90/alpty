//! A saved definition never opens a listener by itself. Automatic resumption
//! needs an in-memory link to the exact tunnel that was open before a drop.
//! Profile import/export never reads or writes this separate store.
use super::{list, open, session, AppState, Mode, SshSession, TunnelConfig};
use crate::{storage::ListStore, ui_text, SessionKind, SessionProfile};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
};
use tauri::State;
use zeroize::Zeroizing;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::ssh) struct Peer {
    pub endpoint: String,
    pub username: String,
    pub fingerprint: String,
}

impl Peer {
    fn matches(&self, host: &str, port: u16, username: &str) -> bool {
        self.username == username
            && super::super::handshake::validate(host, port, username)
                .is_ok_and(|host| super::super::trust::endpoint(host, port) == self.endpoint)
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Definition {
    id: String,
    profile_id: String,
    route: Vec<Peer>,
    mode: Mode,
    bind_host: String,
    bind_port: u16,
    target_host: String,
    target_port: u16,
    restore: bool,
}

struct Link {
    definition: Definition,
    ssh_id: String,
    tunnel_id: String,
}

pub(crate) struct Store {
    files: ListStore<Definition>,
    armed: Mutex<HashMap<String, Link>>,
    pending: Mutex<HashSet<String>>,
}

impl Store {
    pub(crate) fn new(path: PathBuf) -> Self {
        Self {
            files: ListStore::new(path),
            armed: Mutex::default(),
            pending: Mutex::default(),
        }
    }

    pub(super) fn disarm(&self, tunnel_id: &str) {
        self.armed
            .lock()
            .retain(|_, link| link.tunnel_id != tunnel_id);
    }

    // No lock held during network operations. Concurrent starts or removal of
    // the same definition are excluded, including server-assigned ports.
    fn reserve<'a>(&'a self, state: &AppState, id: &'a str) -> Result<Reservation<'a>, String> {
        if !self.pending.lock().insert(id.to_string()) {
            return Err(ui_text("Tunnel is busy.", "Tunnel ist beschäftigt.").into());
        }
        let reservation = Reservation(self, id);
        if list(state)
            .iter()
            .any(|t| t.saved_id.as_deref() == Some(id))
        {
            return Err(ui_text("Tunnel is already open.", "Tunnel ist bereits geöffnet.").into());
        }
        Ok(reservation)
    }
}

struct Reservation<'a>(&'a Store, &'a str);

impl Drop for Reservation<'_> {
    fn drop(&mut self) {
        self.0.pending.lock().remove(self.1);
    }
}

fn mismatch() -> String {
    ui_text(
        "The saved SSH profile, route or host key has changed. Review the connection and save a new tunnel.",
        "SSH-Profil, Route oder Hostschlüssel haben sich geändert. Prüfe die Verbindung und speichere einen neuen Tunnel.",
    ).into()
}

fn matches_profile(peers: &[Peer], profile: &SessionProfile) -> bool {
    let Some((destination, hops)) = peers.split_last() else {
        return false;
    };
    let (host, port, username) = match &profile.session {
        SessionKind::Ssh {
            host,
            port,
            username,
            ..
        }
        | SessionKind::Sftp {
            host,
            port,
            username,
            ..
        }
        | SessionKind::X11 {
            host,
            port,
            username,
            ..
        } => (host, *port, username),
        _ => return false,
    };
    let route = profile
        .gateway
        .as_ref()
        .map(|r| r.0.as_slice())
        .unwrap_or_default();
    destination.matches(host, port, username)
        && hops.len() == route.len()
        && hops
            .iter()
            .zip(route)
            .all(|(peer, hop)| peer.matches(&hop.host, hop.port, &hop.username))
}

fn check_profile(state: &AppState, ssh: &SshSession, profile_id: &str) -> Result<(), String> {
    if ssh.profile_id.as_deref() != Some(profile_id)
        || !state
            .profiles
            .list()?
            .iter()
            .any(|profile| profile.id == profile_id && matches_profile(&ssh.route, profile))
    {
        return Err(mismatch());
    }
    Ok(())
}

#[tauri::command]
pub async fn tunnel_saved(state: State<'_, AppState>) -> Result<Vec<Definition>, String> {
    state.saved_tunnels.files.list()
}

#[tauri::command]
pub async fn tunnel_save(
    state: State<'_, AppState>,
    ssh_id: String,
    tunnel_id: String,
    restore: bool,
) -> Result<(), String> {
    save(&state, &ssh_id, &tunnel_id, restore)
}

pub(super) fn save(
    state: &AppState,
    ssh_id: &str,
    tunnel_id: &str,
    restore: bool,
) -> Result<(), String> {
    let ssh = session(state, ssh_id)?;
    let profile_id = ssh.profile_id.as_deref().ok_or_else(mismatch)?;
    check_profile(state, &ssh, profile_id)?;
    let definition = {
        let tunnels = ssh.tunnels.lock();
        let tunnel = tunnels
            .iter()
            .find(|t| t.config.id == tunnel_id && !t.task.is_finished())
            .ok_or_else(|| ui_text("Tunnel has closed.", "Tunnel ist geschlossen."))?;
        let config = &tunnel.config;
        if config.saved_id.is_some() || (config.mode == Mode::Dynamic && restore) {
            return Err(ui_text(
                "Cannot save this tunnel with these settings.",
                "Tunnel kann mit diesen Einstellungen nicht gespeichert werden.",
            )
            .into());
        }
        Definition {
            id: uuid::Uuid::new_v4().to_string(),
            profile_id: profile_id.to_owned(),
            route: ssh.route.clone(),
            mode: config.mode,
            bind_host: config.bind_host.clone(),
            bind_port: tunnel.requested_port,
            target_host: config.target_host.clone(),
            target_port: config.target_port,
            restore,
        }
    };
    let store = &state.saved_tunnels;
    let _reservation = store.reserve(state, &definition.id)?;
    store.files.try_update(|items| {
        if items.iter().any(|t| {
            t.profile_id == definition.profile_id
                && t.route == definition.route
                && t.mode == definition.mode
                && t.bind_host == definition.bind_host
                && t.bind_port == definition.bind_port
                && t.target_host == definition.target_host
                && t.target_port == definition.target_port
        }) {
            return Err(ui_text(
                "This tunnel is already saved.",
                "Dieser Tunnel ist bereits gespeichert.",
            )
            .into());
        }
        items.push(definition.clone());
        Ok(())
    })?;
    let mut tunnels = ssh.tunnels.lock();
    if let Some(tunnel) = tunnels.iter_mut().find(|t| t.config.id == tunnel_id) {
        tunnel.config.saved_id = Some(definition.id.clone());
        if restore {
            store.armed.lock().insert(
                definition.id.clone(),
                Link {
                    definition: definition.clone(),
                    ssh_id: ssh_id.to_owned(),
                    tunnel_id: tunnel_id.to_owned(),
                },
            );
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn tunnel_start(
    state: State<'_, AppState>,
    ssh_id: String,
    id: String,
    socks_password: Option<String>,
) -> Result<(), String> {
    start(
        &state,
        &ssh_id,
        &id,
        socks_password.map(Zeroizing::new),
        None,
    )
    .await
}

pub(super) async fn start(
    state: &AppState,
    ssh_id: &str,
    id: &str,
    password: Option<Zeroizing<String>>,
    previous_id: Option<&str>,
) -> Result<(), String> {
    let store = &state.saved_tunnels;
    let _reservation = store.reserve(state, id)?;
    let saved = store
        .files
        .list()?
        .into_iter()
        .find(|t| t.id == id)
        .ok_or_else(mismatch)?;
    let ssh = session(state, ssh_id)?;
    check_profile(state, &ssh, &saved.profile_id)?;
    if saved.route != ssh.route {
        return Err(mismatch());
    }
    let allowed = |link: Option<&Link>| match previous_id {
        None => true,
        Some(previous) => {
            saved.restore
                && saved.mode != Mode::Dynamic
                && link.is_some_and(|l| l.ssh_id == previous && l.definition == saved)
        }
    };
    if !allowed(store.armed.lock().get(id)) {
        return Err(mismatch());
    }
    let config = TunnelConfig {
        id: uuid::Uuid::new_v4().to_string(),
        ssh_session_id: ssh_id.to_owned(),
        saved_id: Some(saved.id.clone()),
        mode: saved.mode,
        bind_host: saved.bind_host.clone(),
        bind_port: saved.bind_port,
        target_host: saved.target_host.clone(),
        target_port: saved.target_port,
        active: true,
        bytes_forward: 0,
        bytes_return: 0,
    };
    // Always take the normal validation path, even for locally persisted data.
    let tunnel_id = open(state, config, password).await?;
    if saved.restore && saved.mode != Mode::Dynamic {
        let retained = {
            let tunnels = ssh.tunnels.lock();
            let mut armed = store.armed.lock();
            if !allowed(armed.get(id)) {
                false
            } else {
                if tunnels.iter().any(|t| t.config.id == tunnel_id) {
                    armed.insert(
                        saved.id.clone(),
                        Link {
                            definition: saved,
                            ssh_id: ssh_id.to_owned(),
                            tunnel_id: tunnel_id.clone(),
                        },
                    );
                }
                true
            }
        };
        if !retained {
            // A close raced a pending reconnect. Cancel the new listener too.
            super::close(state, &tunnel_id).await?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn tunnel_forget(state: State<'_, AppState>, id: String) -> Result<(), String> {
    forget(&state, &id)
}

pub(super) fn forget(state: &AppState, id: &str) -> Result<(), String> {
    let store = &state.saved_tunnels;
    let _reservation = store.reserve(state, id)?;
    store.files.update(|items| items.retain(|t| t.id != id))?;
    store.armed.lock().remove(id);
    Ok(())
}

#[tauri::command]
pub async fn tunnel_restore(
    state: State<'_, AppState>,
    ssh_id: String,
    previous_id: String,
) -> Result<(), String> {
    match restore(&state, &ssh_id, &previous_id)
        .await
        .into_iter()
        .next()
    {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

pub(super) async fn restore(state: &AppState, ssh_id: &str, previous_id: &str) -> Vec<String> {
    if previous_id == ssh_id || state.ssh_sessions.lock().contains_key(previous_id) {
        return Vec::new();
    }
    let ids: Vec<_> = state
        .saved_tunnels
        .armed
        .lock()
        .iter()
        .filter(|(_, link)| link.ssh_id == previous_id)
        .map(|(id, _)| id.clone())
        .collect();
    let mut failures = Vec::new();
    for id in ids {
        if let Err(message) = start(state, ssh_id, &id, None, Some(previous_id)).await {
            failures.push(message);
        }
    }
    failures
}
