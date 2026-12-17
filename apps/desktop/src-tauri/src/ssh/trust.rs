//! Trust is keyed by the user-entered endpoint, never by the result of DNS.
//! Keep the original known_hosts.json shape and canonical IP:port keys.

use crate::{pty::PtyEvent, ui_text};
use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use parking_lot::Mutex;
use russh::{
    client,
    keys::{HashAlg, PublicKeyOrCertificate},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::oneshot;

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub enum HostKeyStatus {
    Unknown,
    NewTrusted,
    KnownOk,
}

#[derive(Default, Serialize, Deserialize)]
struct Hosts {
    entries: HashMap<String, String>,
}

pub struct KnownHostsStore {
    path: PathBuf,
}

impl KnownHostsStore {
    pub fn new(path: &Path) -> Self {
        Self {
            path: path.to_path_buf(),
        }
    }

    // Re-read before use. Never treat a damaged/unreadable store as an empty one.
    fn check(
        &self,
        endpoint: &str,
        key: &str,
        fingerprint: &str,
        approved: Option<&str>,
    ) -> Result<HostKeyStatus> {
        let mut hosts: Hosts = match std::fs::read(&self.path) {
            Ok(data) => serde_json::from_slice(&data).context(ui_text(
                "known_hosts.json is damaged",
                "known_hosts.json ist beschädigt",
            ))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Hosts::default(),
            Err(error) => {
                return Err(error).context(ui_text(
                    "Could not read known_hosts.json",
                    "known_hosts.json kann nicht gelesen werden",
                ))
            }
        };
        if approved.is_some_and(|expected| expected != fingerprint) {
            bail!(ui_text(
                "The SSH host key changed during confirmation.",
                "Der SSH-Hostschlüssel hat sich während der Bestätigung geändert."
            ));
        }
        match hosts.entries.get(endpoint) {
            Some(known) if known == key => Ok(HostKeyStatus::KnownOk),
            Some(_) => bail!(
                "{} {endpoint}. {} {fingerprint}",
                ui_text(
                    "SSH host key changed for",
                    "Geänderter SSH-Hostschlüssel für"
                ),
                ui_text(
                    "Connection blocked. New fingerprint:",
                    "Verbindung blockiert. Neuer Fingerabdruck:"
                )
            ),
            None if approved.is_none() => Ok(HostKeyStatus::Unknown),
            None => {
                hosts.entries.insert(endpoint.to_string(), key.to_string());
                crate::storage::atomic_write(&self.path, &serde_json::to_vec_pretty(&hosts)?)
                    .context(ui_text(
                        "Could not save the SSH host key",
                        "SSH-Hostschlüssel konnte nicht gespeichert werden",
                    ))?;
                Ok(HostKeyStatus::NewTrusted)
            }
        }
    }
}

pub(super) fn endpoint(host: &str, port: u16) -> String {
    match host.parse::<IpAddr>() {
        Ok(ip) => SocketAddr::new(ip, port).to_string(),
        Err(_) => format!("{}:{port}", host.to_ascii_lowercase()),
    }
}

pub(super) struct Client {
    pub display: super::DisplaySlot,
    pub tunnels: super::tunnel::Tunnels,
    pub store: Arc<Mutex<KnownHostsStore>>,
    pub endpoint: String,
    pub approved: Option<String>,
    pub verification: Arc<Mutex<Option<(HostKeyStatus, String)>>>,
    // Wakes both shell and SFTP cleanup tasks. A dropped sender indicates
    // abrupt stream failure before russh could deliver the reason.
    pub lifetime: Option<oneshot::Sender<PtyEvent>>,
}

impl client::Handler for Client {
    type Error = anyhow::Error;

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: russh::Channel<client::Msg>,
        address: &str,
        port: u32,
        origin: &str,
        _: u32,
        reply: client::ChannelOpenHandle,
        _: &mut client::Session,
    ) -> Result<()> {
        super::tunnel::forwarded(&self.tunnels, address, port, origin, (channel, reply));
        Ok(())
    }

    async fn server_channel_open_x11(
        &mut self,
        channel: russh::Channel<client::Msg>,
        _: &str,
        _: u32,
        reply: client::ChannelOpenHandle,
        _: &mut client::Session,
    ) -> Result<()> {
        // Dropping the reply rejects unsolicited channels. A gateway never
        // gains access to the destination's display.
        if let Some(display) = self.display.get() {
            display.accept(channel, reply);
        }
        Ok(())
    }

    async fn disconnected(&mut self, reason: client::DisconnectReason<Self::Error>) -> Result<()> {
        let event = match &reason {
            client::DisconnectReason::ReceivedDisconnect(info) => {
                if matches!(info.reason_code, russh::Disconnect::ConnectionLost) {
                    super::connection_lost()
                } else {
                    PtyEvent::Exit { code: 0 }
                }
            }
            client::DisconnectReason::Error(error)
                if super::handshake::is_transport_error(error) =>
            {
                super::connection_lost()
            }
            client::DisconnectReason::Error(_) => PtyEvent::Error {
                message: ui_text(
                    "SSH protocol error. Check the host before reconnecting.",
                    "SSH-Protokollfehler. Vor der erneuten Verbindung den Host prüfen.",
                )
                .into(),
            },
        };
        if let Some(closed) = self.lifetime.take() {
            let _ = closed.send(event);
        }
        match reason {
            client::DisconnectReason::ReceivedDisconnect(_) => Ok(()),
            client::DisconnectReason::Error(error) => Err(error),
        }
    }

    async fn check_server_key(&mut self, server_key: &PublicKeyOrCertificate) -> Result<bool> {
        let PublicKeyOrCertificate::PublicKey { key, .. } = server_key else {
            bail!(ui_text(
                "SSH host certificates require a configured certificate authority.",
                "SSH-Hostzertifikate werden ohne eingerichtete Zertifizierungsstelle abgelehnt."
            ));
        };
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
        let status = self.store.lock().check(
            &self.endpoint,
            &STANDARD.encode(key.to_bytes()?),
            &fingerprint,
            self.approved.as_deref(),
        )?;
        *self.verification.lock() = Some((status, fingerprint));
        Ok(status != HostKeyStatus::Unknown)
    }
}
