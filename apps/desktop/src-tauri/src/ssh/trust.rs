//! Trust is keyed by the user-entered endpoint, never by the result of DNS.
//! Keep the original known_hosts.json shape and canonical IP:port keys.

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
            Ok(data) => serde_json::from_slice(&data).context("known_hosts.json ist beschädigt")?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Hosts::default(),
            Err(error) => return Err(error).context("known_hosts.json kann nicht gelesen werden"),
        };
        if approved.is_some_and(|expected| expected != fingerprint) {
            bail!("Der SSH-Hostschlüssel hat sich während der Bestätigung geändert.");
        }
        match hosts.entries.get(endpoint) {
            Some(known) if known == key => Ok(HostKeyStatus::KnownOk),
            Some(_) => bail!("Geänderter SSH-Hostschlüssel für {endpoint}. Verbindung blockiert. Neuer Fingerabdruck: {fingerprint}"),
            None if approved.is_none() => Ok(HostKeyStatus::Unknown),
            None => {
                hosts.entries.insert(endpoint.to_string(), key.to_string());
                crate::storage::atomic_write(&self.path, &serde_json::to_vec_pretty(&hosts)?)
                    .context("SSH-Hostschlüssel konnte nicht gespeichert werden")?;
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
    pub store: Arc<Mutex<KnownHostsStore>>,
    pub endpoint: String,
    pub approved: Option<String>,
    pub verification: Arc<Mutex<Option<(HostKeyStatus, String)>>>,
    // Notifies the SFTP-only session's cleanup task when the transport ends.
    pub _lifetime: oneshot::Sender<()>,
}

impl client::Handler for Client {
    type Error = anyhow::Error;

    async fn check_server_key(&mut self, server_key: &PublicKeyOrCertificate) -> Result<bool> {
        let PublicKeyOrCertificate::PublicKey { key, .. } = server_key else {
            bail!("SSH-Hostzertifikate werden ohne eingerichtete Zertifizierungsstelle abgelehnt.");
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
