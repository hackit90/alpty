//! Trust and authenticate each hop separately. A routed destination is always
//! opened through the gateway, including its DNS lookup.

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

struct Gateway {
    handle: Transport,
    endpoint: String,
}

enum Route<'a> {
    Gateway,
    Destination(Option<&'a Gateway>),
}

fn validate<'a>(host: &'a str, port: u16, username: &str) -> Result<&'a str> {
    let host = host.trim();
    let host = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host);
    if host.is_empty()
        || host.contains(char::is_whitespace)
        || host.contains(char::is_control)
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
    route: Route<'_>,
) -> Result<Handshake> {
    let (lifetime, closed) = oneshot::channel();
    let verification = Arc::new(Mutex::new(None));
    let mut endpoint = trust::endpoint(host, port);
    if let Route::Destination(Some(gateway)) = &route {
        // Several gateways may lead to different private networks with the
        // same names and addresses. Spaces are forbidden in direct endpoints.
        endpoint.push_str(" via ");
        endpoint.push_str(&gateway.endpoint);
    }
    let display = DisplaySlot::default();
    let tunnels = tunnel::Tunnels::default();
    let handler = Client {
        display: display.clone(),
        tunnels: tunnels.clone(),
        store: state.known_hosts.clone(),
        endpoint,
        approved,
        verification: verification.clone(),
        lifetime: Some(lifetime),
    };
    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(15)),
        keepalive_max: 3,
        nodelay: true,
        ..Default::default()
    });
    let trust_target = match route {
        Route::Gateway => TrustTarget::Gateway,
        Route::Destination(_) => TrustTarget::Destination,
    };
    let connection = timeout(CONNECT_TIMEOUT, async {
        match route {
            Route::Destination(Some(gateway)) => {
                let channel = gateway
                    .handle
                    .channel_open_direct_tcpip(host, port.into(), "127.0.0.1", 0)
                    .await
                    .context(ui_text(
                        "The jump host could not open the destination.",
                        "Der Jump Host konnte das Ziel nicht öffnen.",
                    ))?;
                client::connect_stream(config, channel.into_stream(), handler).await
            }
            Route::Gateway | Route::Destination(None) => {
                client::connect(config, (host, port), handler).await
            }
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

pub(super) async fn open(
    state: &AppState,
    host: &str,
    port: u16,
    username: &str,
    approved: Option<String>,
    jump: Option<Jump>,
) -> Result<(Handshake, Option<Transport>)> {
    let host = validate(host, port, username)?;
    let gateway = if let Some(mut jump) = jump {
        let fingerprint = jump.trust_fingerprint.take();
        let gateway_host = jump.validate()?;
        let endpoint = trust::endpoint(gateway_host, jump.port);
        let handshake = verify(state, gateway_host, jump.port, fingerprint, Route::Gateway)
            .await
            .context(ui_text("Jump host", "Jump Host"))?;
        let Handshake::Ready(mut verified) = handshake else {
            return Ok((handshake, None));
        };
        let auth = Credentials {
            agent: jump
                .use_agent
                .unwrap_or(false)
                .then(agent_socket)
                .transpose()
                .map_err(anyhow::Error::msg)?,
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
        ))?
        .context(ui_text(
            "Jump host login failed",
            "Jump-Host-Anmeldung fehlgeschlagen",
        ))?;
        Some(Gateway {
            handle: verified.handle,
            endpoint,
        })
    } else {
        None
    };
    let target = verify(
        state,
        host,
        port,
        approved,
        Route::Destination(gateway.as_ref()),
    )
    .await?;
    Ok((target, gateway.map(|g| g.handle)))
}
