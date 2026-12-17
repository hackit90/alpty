//! Trust and authenticate each hop separately. Every downstream connection,
//! including its DNS lookup, is opened by the preceding gateway.

use super::*;
use serde::{Deserialize, Deserializer};

// Mark only pre-authentication transport failures. Auth, trust store and
// server policy errors must not be retried by the reconnect loop.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
struct TransportFailure(&'static str);

pub(super) fn is_transport_error(error: &anyhow::Error) -> bool {
    matches!(
        error.downcast_ref::<russh::Error>(),
        Some(
            russh::Error::IO(_)
                | russh::Error::HUP
                | russh::Error::ConnectionTimeout
                | russh::Error::Disconnect
                | russh::Error::KeepaliveTimeout
        )
    )
}

pub(super) fn format_error(error: anyhow::Error) -> String {
    if error.is::<TransportFailure>() {
        format!("SSH transport: {error:#}")
    } else {
        format!("{error:#}")
    }
}

fn deserialize_secret<'de, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<Zeroizing<String>>, D::Error> {
    Ok(Option::<String>::deserialize(d)?.map(Zeroizing::new))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Jump {
    host: String,
    port: u16,
    username: String,
    use_agent: Option<bool>,
    vault_id: Option<String>,
    #[serde(default, deserialize_with = "deserialize_secret")]
    password: Option<Zeroizing<String>>,
    trust_fingerprint: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum TrustTarget {
    Gateway,
    Destination,
}

pub(super) struct Verified {
    pub handle: Transport,
    pub closed: oneshot::Receiver<PtyEvent>,
    pub result: SshConnectResult,
    pub display: DisplaySlot,
    pub tunnels: tunnel::Tunnels,
}

pub(super) enum Handshake {
    Unknown(SshConnectResult),
    Ready(Verified),
}

fn keepalive(seconds: Option<u16>) -> Result<Option<Duration>> {
    match seconds.unwrap_or(15) {
        0 => Ok(None),
        n @ 1..=300 => Ok(Some(Duration::from_secs(n.into()))),
        _ => bail!(ui_text(
            "Invalid SSH keepalive interval.",
            "Ungültiges SSH-Keepalive-Intervall."
        )),
    }
}

#[test]
fn keepalive_defaults_disabled_and_limits() -> Result<()> {
    assert_eq!(keepalive(None)?, Some(Duration::from_secs(15)));
    assert_eq!(keepalive(Some(0))?, None);
    assert_eq!(keepalive(Some(300))?, Some(Duration::from_secs(300)));
    assert!(keepalive(Some(301)).is_err());
    Ok(())
}

struct Step<'a> {
    keepalive: Option<Duration>,
    previous: Option<&'a Transport>,
    endpoint: String,
    hop: Option<usize>,
}

pub(super) fn validate<'a>(host: &'a str, port: u16, username: &str) -> Result<&'a str> {
    let host = host.trim();
    let host = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host);
    if host.is_empty()
        || host.contains(char::is_whitespace)
        || host.contains(char::is_control)
        || host.contains(['@', '/', '\\', '?', '#', '[', ']'])
        || host.starts_with('-')
        || (host.contains(':') && host.parse::<std::net::Ipv6Addr>().is_err())
        || port == 0
        || username.trim().is_empty()
        || username.contains(char::is_control)
    {
        bail!(ui_text(
            "Invalid SSH host, port or username.",
            "Ungültiger SSH-Host, Port oder Benutzername."
        ));
    }
    Ok(host)
}

async fn verify(
    state: &AppState,
    host: &str,
    port: u16,
    approved: Option<String>,
    step: Step<'_>,
) -> Result<Handshake> {
    let (lifetime, closed) = oneshot::channel();
    let verification = Arc::new(Mutex::new(None));
    let display = DisplaySlot::default();
    let tunnels = tunnel::Tunnels::default();
    let handler = Client {
        display: display.clone(),
        tunnels: tunnels.clone(),
        store: state.known_hosts.clone(),
        endpoint: step.endpoint,
        approved,
        verification: verification.clone(),
        lifetime: Some(lifetime),
    };
    let config = Arc::new(client::Config {
        keepalive_interval: step.keepalive,
        keepalive_max: 3,
        nodelay: true,
        ..Default::default()
    });
    let trust_target = if step.hop.is_some() {
        TrustTarget::Gateway
    } else {
        TrustTarget::Destination
    };
    let connection = timeout(CONNECT_TIMEOUT, async {
        match step.previous {
            Some(gateway) => {
                let channel = gateway
                    .channel_open_direct_tcpip(host, port.into(), "127.0.0.1", 0)
                    .await
                    .context(ui_text(
                        "The jump host could not open the destination.",
                        "Der Jump Host konnte das Ziel nicht öffnen.",
                    ))?;
                client::connect_stream(config, channel.into_stream(), handler).await
            }
            None => client::connect(config, (host, port), handler).await,
        }
    })
    .await
    .context(TransportFailure(ui_text(
        "SSH connection timed out.",
        "Zeitüberschreitung beim SSH-Verbindungsaufbau.",
    )))?;

    let verified = verification.lock().take();
    // Unknown keys stop key exchange. Only retry with the specific fingerprint
    // approved for this hop. Never request credentials for an unknown host.
    if let Some((HostKeyStatus::Unknown, fingerprint)) = verified {
        return Ok(Handshake::Unknown(SshConnectResult {
            id: String::new(),
            host_key_status: HostKeyStatus::Unknown,
            fingerprint,
            trust_target,
            trust_hop: step.hop,
        }));
    }
    let handle = connection.map_err(|error| {
        let message = ui_text("SSH connection failed", "SSH-Verbindung fehlgeschlagen");
        if is_transport_error(&error) {
            error.context(TransportFailure(message))
        } else {
            error.context(message)
        }
    })?;
    let (host_key_status, fingerprint) = verified.context(ui_text(
        "No SSH host key received.",
        "Kein SSH-Hostschlüssel empfangen.",
    ))?;
    Ok(Handshake::Ready(Verified {
        display,
        tunnels,
        handle,
        closed,
        result: SshConnectResult {
            id: String::new(),
            host_key_status,
            fingerprint,
            trust_target,
            trust_hop: step.hop,
        },
    }))
}

impl Jump {
    fn validate(&self) -> Result<&str> {
        let password = self.password.as_ref().is_some_and(|v| !v.is_empty());
        let vault = self.vault_id.as_ref().is_some_and(|v| !v.trim().is_empty());
        if self.use_agent.unwrap_or(false) as u8 + password as u8 + vault as u8 != 1
            || self.password.is_some() != password
            || self.vault_id.is_some() != vault
        {
            bail!(ui_text(
                "Select exactly one jump host authentication method.",
                "Genau eine Anmeldemethode für den Jump Host wählen."
            ));
        }
        validate(&self.host, self.port, &self.username)
    }
}

fn routed(endpoint: String, prefix: &str) -> String {
    // Known-host lookups include the entire path, so identical private
    // addresses behind different gateways have separate trust records.
    if prefix.is_empty() {
        endpoint
    } else {
        format!("{endpoint} via {prefix}")
    }
}

fn hop_label(index: usize, endpoint: &str) -> String {
    format!(
        "{} {} ({endpoint})",
        ui_text("Jump host", "Jump Host"),
        index + 1
    )
}

pub(super) async fn open(
    state: &AppState,
    host: &str,
    port: u16,
    username: &str,
    approved: Option<String>,
    jump: Option<JumpRoute<Jump>>,
    keepalive_secs: Option<u16>,
) -> Result<(Handshake, Vec<Transport>, Vec<tunnel::Peer>)> {
    let host = validate(host, port, username)?;
    let keepalive = keepalive(keepalive_secs)?;
    let target_key = trust::endpoint(host, port);
    let route = jump.map(|route| route.0).unwrap_or_default();
    // Validate the complete request before opening any connection. A malformed
    // second hop must not solicit credentials at the first one.
    route::check_hops(
        &target_key,
        route
            .iter()
            .map(|hop| hop.validate().map(|hostname| (hostname, hop.port))),
    )?;

    let mut handles = Vec::with_capacity(route.len());
    let mut peers = Vec::with_capacity(route.len() + 1);
    let mut prefix = String::new();
    for (index, mut jump) in route.into_iter().enumerate() {
        let fingerprint = jump.trust_fingerprint.take();
        let gateway_host = jump.validate()?;
        let endpoint = trust::endpoint(gateway_host, jump.port);
        prefix = routed(endpoint.clone(), &prefix);
        let handshake = verify(
            state,
            gateway_host,
            jump.port,
            fingerprint,
            Step {
                keepalive,
                previous: handles.last(),
                endpoint: prefix.clone(),
                hop: Some(index),
            },
        )
        .await
        .with_context(|| hop_label(index, &endpoint))?;
        let Handshake::Ready(mut verified) = handshake else {
            return Ok((handshake, Vec::new(), Vec::new()));
        };
        let auth = Credentials {
            agent: jump
                .use_agent
                .unwrap_or(false)
                .then(agent_socket)
                .transpose()
                .map_err(anyhow::Error::msg)
                .with_context(|| hop_label(index, &endpoint))?,
            vault_id: jump.vault_id,
            password: jump.password,
            ..Default::default()
        };
        timeout(
            Duration::from_secs(60),
            auth.authenticate(state, &mut verified.handle, &jump.username),
        )
        .await
        .context(ui_text(
            "Jump host login timed out.",
            "Zeitüberschreitung bei der Jump-Host-Anmeldung.",
        ))
        .and_then(|result| {
            result.context(ui_text(
                "Jump host login failed",
                "Jump-Host-Anmeldung fehlgeschlagen",
            ))
        })
        .with_context(|| hop_label(index, &endpoint))?;
        peers.push(tunnel::Peer {
            endpoint,
            username: jump.username,
            fingerprint: verified.result.fingerprint,
        });
        handles.push(verified.handle);
    }

    let target = verify(
        state,
        host,
        port,
        approved,
        Step {
            keepalive,
            previous: handles.last(),
            endpoint: routed(target_key, &prefix),
            hop: None,
        },
    )
    .await?;
    if let Handshake::Ready(verified) = &target {
        peers.push(tunnel::Peer {
            endpoint: trust::endpoint(host, port),
            username: username.to_owned(),
            fingerprint: verified.result.fingerprint.clone(),
        });
    }
    Ok((target, handles, peers))
}
