//! Require NLA over verified TLS. No credential-bearing connector exists until
//! we have checked the certificate and, if requested, a one-use user pin.
use super::{ui_text, Client, Endpoint, Failure};
use ironrdp::{
    connector::{
        self, connection_activation::ConnectionActivationFactory, ClientConnector,
        ConnectionOutcome, ConnectionResult, Credentials, DesktopSize,
    },
    pdu::{
        gcc::{ConnectionType, KeyboardType, RdpVersion},
        rdp::{
            capability_sets::{MajorPlatformType, RailSupportLevel},
            client_info::{PerformanceFlags, TimezoneInfo},
        },
    },
};
use ironrdp_tokio::TokioFramed;
use parking_lot::Mutex;
use sha2::{Digest, Sha256};
use std::{sync::Arc, time::Duration};
use tokio::{net::TcpStream, time::timeout};

pub(super) type Stream = TokioFramed<ironrdp_tls::TlsStream<TcpStream>>;
const HANDSHAKE: Duration = Duration::from_secs(15);

// No Kerberos configuration or off-host requests. CredSSP uses NTLM inside TLS.
pub(super) struct NoKdc;

impl ironrdp_tokio::NetworkClient for NoKdc {
    async fn send(
        &mut self,
        _: &connector::sspi::generator::NetworkRequest,
    ) -> connector::ConnectorResult<Vec<u8>> {
        Err(connector::general_err!(
            "External authentication requests are disabled"
        ))
    }
}

#[allow(deprecated)] // IronRDP Config still requires all fields in a literal.
fn anonymous_config(width: u16, height: u16, keyboard_layout: u32) -> connector::Config {
    connector::Config {
        // An empty username suppresses the unencrypted X.224 mstshash cookie.
        credentials: Credentials::UsernamePassword {
            username: String::new(),
            password: String::new(),
        },
        domain: None,
        request_data: None,
        enable_credssp: true,
        enable_tls: false, // Disallow fallback to TLS without NLA.
        enable_standard_rdp_security: false,
        autologon: true,
        client_name: "Alpine Ty".into(),
        client_build: 0,
        client_dir: String::new(),
        #[cfg(windows)]
        platform: MajorPlatformType::WINDOWS,
        #[cfg(target_os = "macos")]
        platform: MajorPlatformType::MACINTOSH,
        #[cfg(not(any(windows, target_os = "macos")))]
        platform: MajorPlatformType::UNIX,
        desktop_size: DesktopSize { width, height },
        desktop_scale_factor: 0,
        desktop_physical_size: None,
        desktop_orientation: None,
        device_scale_factor: None,
        monitor_layout: None,
        monitor_extended_layout: None,
        keyboard_type: KeyboardType::IBM_ENHANCED,
        keyboard_layout,
        keyboard_subtype: 0,
        keyboard_functional_keys_count: 12,
        enable_server_pointer: false,
        relative_mouse_input: false,
        pointer_software_rendering: false,
        ime_file_name: String::new(),
        dig_product_id: String::new(),
        enable_audio_playback: false,
        enable_audio_capture: false,
        audio_playback_mode: None,
        bitmap: None,
        support_dyn_vc_gfx_protocol: false,
        connection_type: ConnectionType::Lan,
        performance_flags: PerformanceFlags::default(),
        compression_type: None,
        multitransport_flags: None,
        rdp_version: RdpVersion::V5_PLUS,
        hardware_id: None,
        license_cache: None,
        timezone_info: TimezoneInfo::default(),
        alternate_shell: String::new(),
        work_dir: String::new(),
        remote_application_mode: false,
        rail_support_level: RailSupportLevel::empty(),
    }
}

fn fingerprint(der: &[u8]) -> String {
    hex::encode_upper(Sha256::digest(der))
}

fn tls_error() -> Failure {
    Failure::stop(ui_text(
        "RDP TLS handshake failed.",
        "RDP-TLS-Verbindung fehlgeschlagen.",
    ))
}

fn mismatch() -> Failure {
    Failure::stop(ui_text(
        "RDP certificate changed during confirmation. Connection blocked.",
        "RDP-Zertifikat während der Bestätigung geändert. Verbindung blockiert.",
    ))
}

fn nla_required() -> Failure {
    Failure::stop(ui_text(
        "The RDP server must support TLS and Network Level Authentication (NLA).",
        "Der RDP-Server muss TLS und Authentifizierung auf Netzwerkebene (NLA) unterstützen.",
    ))
}

fn check_pin(expected: Option<&str>, der: &[u8]) -> Result<(), Failure> {
    if expected.is_some_and(|pin| pin != fingerprint(der)) {
        return Err(mismatch());
    }
    Ok(())
}

fn account(user: &str) -> (Option<String>, String) {
    match user.split_once('\\') {
        Some((domain, name)) => (Some(domain.to_owned()), name.to_owned()),
        None => (None, user.to_owned()),
    }
}

async fn begin(
    host: &str,
    port: u16,
    size: (u16, u16),
    keyboard_layout: u32,
) -> Result<(TcpStream, ClientConnector, ironrdp_tokio::ShouldUpgrade), Failure> {
    let tcp = TcpStream::connect((host, port))
        .await
        .map_err(|_| Failure::network())?;
    crate::remote::desktop_socket(&tcp).map_err(|_| Failure::network())?;
    let local = tcp.local_addr().map_err(|_| Failure::network())?;
    let mut connector =
        ClientConnector::new(anonymous_config(size.0, size.1, keyboard_layout), local);
    super::tools::attach(&mut connector);
    let mut framed = TokioFramed::new(tcp);
    let upgrade = ironrdp_tokio::connect_begin(&mut framed, &mut connector)
        .await
        .map_err(|_| nla_required())?;
    let (tcp, leftover) = framed.into_inner();
    if !leftover.is_empty() {
        return Err(tls_error());
    }
    Ok((tcp, connector, upgrade))
}

pub(super) async fn connect(
    client: &Client,
    endpoint: &mut Endpoint,
    previous_peer: Option<&str>,
) -> Result<(Stream, ConnectionResult, String), Failure> {
    let host = endpoint.host.as_str();
    let mut approved = previous_peer.map(str::to_owned);

    // First attempt always uses the platform roots and name check. On failure
    // the verifier rejects that socket. Retry once with the precise leaf the
    // user approved. Rustls still verifies the TLS handshake signatures.
    loop {
        let (tcp, mut connector, upgrade) = timeout(
            HANDSHAKE,
            begin(
                host,
                endpoint.port,
                (endpoint.width, endpoint.height),
                endpoint.keyboard_layout,
            ),
        )
        .await
        .map_err(|_| Failure::network())??;
        let rejected = Arc::new(Mutex::new(None));
        let observed = rejected.clone();
        let pin = approved.clone();
        let verifier: ironrdp_tls::CertificateValidationCallback =
            Arc::new(move |der, _, reason| {
                // The verifier exposes a diagnostic string. Never echo names or
                // other untrusted strings from a certificate back into the UI.
                let reason = if reason.contains("UnknownIssuer") {
                    ui_text(
                        "The certificate issuer is unknown.",
                        "Der Zertifikatsaussteller ist unbekannt.",
                    )
                } else if reason.contains("not valid for name")
                    || reason.contains("NotValidForName")
                {
                    ui_text(
                        "The certificate does not match this host.",
                        "Das Zertifikat passt nicht zu diesem Host.",
                    )
                } else {
                    // Expiry, revoked certificates and other errors fail closed.
                    return false;
                };
                if pin
                    .as_deref()
                    .is_some_and(|expected| expected == fingerprint(der))
                {
                    return true;
                }
                *observed.lock() = Some((fingerprint(der), reason));
                false
            });
        let tls = timeout(
            HANDSHAKE,
            ironrdp_tls::upgrade_with_certificate_validation_callback(tcp, host, verifier),
        )
        .await
        .map_err(|_| Failure::network())?;
        let (tls, cert) = match tls {
            Ok(result) => result,
            Err(_) => {
                let (digest, reason) = rejected.lock().take().ok_or_else(tls_error)?;
                if approved.is_some() {
                    return Err(mismatch());
                }
                client.request_trust(digest.clone(), reason.into()).await?;
                approved = Some(digest);
                continue;
            }
        };
        // The callback is not called for a chain trusted by the OS. Recheck
        // the pin here too, including if the second certificate is CA-signed.
        let leaf = tls
            .get_ref()
            .1
            .peer_certificates()
            .and_then(|certs| certs.first())
            .ok_or_else(tls_error)?;
        check_pin(approved.as_deref(), leaf)?;
        let digest = fingerprint(leaf);
        let key = ironrdp_tls::extract_tls_server_public_key(&cert)
            .ok_or_else(tls_error)?
            .to_vec();
        let upgraded = ironrdp_tokio::mark_as_upgraded(upgrade, &mut connector);
        if !connector.should_perform_credssp() {
            return Err(nla_required());
        }
        let (domain, username) = account(&endpoint.username);
        connector.config.domain = domain;
        connector.config.credentials = Credentials::UsernamePassword {
            username,
            // Resolve only after the peer certificate and CredSSP have been checked.
            // A locked or changed vault is checked again on each reconnect.
            password: if let Some((slot, id)) = &endpoint.vault {
                let guard = slot.lock();
                let vault = guard.as_ref().ok_or_else(|| {
                    Failure::stop(ui_text("The vault is locked.", "Tresor ist gesperrt."))
                })?;
                vault
                    .get(id)
                    .filter(|e| {
                        e.kind == "password"
                            && !e.secret.is_empty()
                            && e.secret.len() <= 4096
                            && !e.secret.contains('\0')
                    })
                    .ok_or_else(|| {
                        Failure::stop(ui_text(
                            "RDP vault password unavailable.",
                            "RDP-Tresorpasswort nicht verfügbar.",
                        ))
                    })?
                    .secret
                    .clone()
            } else if endpoint.auto_reconnect {
                endpoint.password.to_string()
            } else {
                std::mem::take(&mut *endpoint.password)
            },
        };
        let mut stream = TokioFramed::new(tls);
        let mut kdc = NoKdc;
        let login = ironrdp_tokio::connect_finalize(
            upgraded,
            connector,
            &mut stream,
            &mut kdc,
            host.into(),
            key,
            None,
        );
        let outcome = timeout(Duration::from_secs(35), login)
            .await
            .map_err(|_| Failure::stop(ui_text("RDP sign-in timed out.", "Zeitüberschreitung bei der RDP-Anmeldung.")))?
            .map_err(|_| Failure::stop(ui_text(
                "RDP sign-in failed. Check username, domain, password and remote access permissions.",
                "RDP-Anmeldung fehlgeschlagen. Benutzername, Domäne, Passwort und Zugriffsrechte prüfen.",
            )))?;
        return match outcome {
            ConnectionOutcome::Connected(mut result) => {
                // The library clones its original Config into the reactivation
                // factory. Drop that copy of the credentials after logon.
                result.activation_factory = ConnectionActivationFactory::new(
                    anonymous_config(endpoint.width, endpoint.height, endpoint.keyboard_layout),
                    result.io_channel_id,
                    result.user_channel_id,
                );
                // Bound channel fragments before any clipboard or display PDU is processed.
                result.static_channels.set_max_message_size(512 * 1024);
                Ok((stream, result, digest))
            }
            ConnectionOutcome::Redirected(_) => Err(redirection()),
        };
    }
}

pub(super) fn redirection() -> Failure {
    Failure::stop(ui_text(
        "RDP server redirection blocked. Connect directly to the destination.",
        "RDP-Serverumleitung blockiert. Direkt mit dem Ziel verbinden.",
    ))
}
