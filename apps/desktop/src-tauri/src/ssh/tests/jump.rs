//! Two independent SSH servers. The fake gateway can resolve one test-only
//! name and can only forward it to our disposable local server.
use super::*;
use tokio::{io::copy_bidirectional, sync::watch};

const INTERNAL_HOST: &str = "internal.invalid";

#[derive(Clone)]
struct Gateway {
    target_port: u16,
    logins: Arc<AtomicUsize>,
    routes: Arc<AtomicUsize>,
    stop: watch::Receiver<()>,
}

impl server::Handler for Gateway {
    type Error = russh::Error;

    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        self.logins.fetch_add(1, Ordering::SeqCst);
        Ok(if user == "gate" && password == "gate-secret" {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: russh::Channel<Msg>,
        host: &str,
        port: u32,
        _: &str,
        _: u32,
        reply: ChannelOpenHandle,
        _: &mut Session,
    ) -> Result<(), Self::Error> {
        self.routes.fetch_add(1, Ordering::SeqCst);
        if host != INTERNAL_HOST || port != self.target_port as u32 {
            return Ok(());
        }
        let mut target = TcpStream::connect(("127.0.0.1", self.target_port)).await?;
        reply.accept().await;
        let mut stop = self.stop.clone();
        tokio::spawn(async move {
            let mut stream = channel.into_stream();
            tokio::select! {
                _ = copy_bidirectional(&mut stream, &mut target) => (),
                _ = stop.changed() => (),
            }
        });
        Ok(())
    }
}

struct Setup {
    port: u16,
    gateway: Gateway,
    target_logins: Arc<AtomicUsize>,
    stop: watch::Sender<()>,
}

impl Setup {
    async fn new() -> Result<Self> {
        let (target_port, target_logins) = server().await;
        let (stop, receiver) = watch::channel(());
        let gateway = Gateway {
            target_port,
            logins: Arc::default(),
            routes: Arc::default(),
            stop: receiver,
        };
        let template = gateway.clone();
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        let config = Arc::new(server::Config {
            keys: vec![PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519)?],
            auth_rejection_time: Duration::ZERO,
            ..Default::default()
        });
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let config = config.clone();
                let peer = template.clone();
                tokio::spawn(async move {
                    if let Ok(server) = server::run_stream(config, stream, peer).await {
                        let _ = server.await;
                    }
                });
            }
        });
        Ok(Self {
            port,
            gateway,
            target_logins,
            stop,
        })
    }

    fn credentials(&self, fingerprint: Option<&str>) -> Credentials {
        let jump = serde_json::from_value(serde_json::json!({
            "host": "127.0.0.1", "port": self.port, "username": "gate",
            "trustFingerprint": fingerprint, "password": "gate-secret",
        }))
        .unwrap();
        Credentials {
            jump: Some(jump),
            ..password()
        }
    }

    async fn connect(
        &self,
        state: &AppState,
        gateway_key: Option<&str>,
        destination_key: Option<&str>,
        term: Option<Output>,
    ) -> Result<SshConnectResult> {
        connect(
            state,
            INTERNAL_HOST,
            self.gateway.target_port,
            "alice",
            self.credentials(gateway_key),
            destination_key.map(str::to_owned),
            term,
        )
        .await
    }

    async fn approve(&self, state: &AppState) -> Result<(String, String)> {
        let gateway = self.connect(state, None, None, None).await?;
        assert_eq!(gateway.host_key_status, HostKeyStatus::Unknown);
        assert_eq!(gateway.trust_target, TrustTarget::Gateway);
        assert!(gateway.id.is_empty());
        assert_eq!(self.gateway.logins.load(Ordering::SeqCst), 0);
        assert_eq!(self.gateway.routes.load(Ordering::SeqCst), 0);
        let destination = self
            .connect(state, Some(&gateway.fingerprint), None, None)
            .await?;
        assert_eq!(destination.host_key_status, HostKeyStatus::Unknown);
        assert_eq!(destination.trust_target, TrustTarget::Destination);
        assert_ne!(destination.fingerprint, gateway.fingerprint);
        assert!(destination.id.is_empty());
        assert_eq!(self.gateway.logins.load(Ordering::SeqCst), 1);
        assert_eq!(self.gateway.routes.load(Ordering::SeqCst), 1);
        assert_eq!(self.target_logins.load(Ordering::SeqCst), 0);
        assert!(state.ssh_sessions.lock().is_empty());
        Ok((gateway.fingerprint, destination.fingerprint))
    }
}

#[tokio::test]
async fn jump_pins_each_hop_and_never_falls_back_to_direct() -> Result<()> {
    let state = temp_state();
    let setup = Setup::new().await?;
    let (gateway, destination) = setup.approve(&state).await?;
    assert!(setup
        .connect(&state, Some(&destination), None, None)
        .await
        .is_err());
    assert_eq!(setup.gateway.logins.load(Ordering::SeqCst), 1);
    let err = setup
        .connect(&state, Some(&gateway), Some(&gateway), None)
        .await
        .err()
        .unwrap();
    assert!(!handshake::format_error(err).starts_with("SSH transport:"));
    assert_eq!(setup.target_logins.load(Ordering::SeqCst), 0);
    let port = setup.gateway.target_port;
    // The target is reachable directly, but the gateway refuses this route.
    let blocked = connect(
        &state,
        "127.0.0.1",
        port,
        "alice",
        setup.credentials(None),
        Some(destination.clone()),
        None,
    )
    .await;
    assert!(!handshake::format_error(blocked.err().unwrap()).starts_with("SSH transport:"));
    assert_eq!(setup.target_logins.load(Ordering::SeqCst), 0);
    let opened = setup
        .connect(&state, Some(&gateway), Some(&destination), None)
        .await?;
    assert_eq!(opened.host_key_status, HostKeyStatus::NewTrusted);
    assert_eq!(setup.target_logins.load(Ordering::SeqCst), 1);
    assert!(disconnect(&state.ssh_sessions, &opened.id).await);

    let path = state.app_dir.join("known_hosts.json");
    let text = std::fs::read_to_string(&path)?;
    assert!(!text.contains("gate-secret") && !text.contains("local-test"));
    let mut entries = serde_json::from_str::<serde_json::Value>(&text)?;
    let gateway_key = trust::endpoint("127.0.0.1", setup.port);
    let target_key = format!(
        "{} via {}",
        trust::endpoint(INTERNAL_HOST, port),
        gateway_key
    );
    assert_eq!(entries["entries"].as_object().unwrap().len(), 2);
    assert!(entries["entries"][&gateway_key].is_string());
    assert!(entries["entries"][&target_key].is_string());
    entries["entries"][&target_key] = "changed".into();
    std::fs::write(&path, serde_json::to_vec(&entries)?)?;
    assert!(setup
        .connect(&state, None, Some(&destination), None)
        .await
        .is_err());
    assert_eq!(setup.target_logins.load(Ordering::SeqCst), 1);
    let calls = setup.gateway.logins.load(Ordering::SeqCst);
    entries["entries"][&gateway_key] = "changed".into();
    std::fs::write(&path, serde_json::to_vec(&entries)?)?;
    assert!(setup
        .connect(&state, Some(&gateway), None, None)
        .await
        .is_err());
    assert_eq!(setup.gateway.logins.load(Ordering::SeqCst), calls);
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

#[tokio::test]
async fn jump_link_loss_cleans_up_both_shell_and_sftp_and_signals_retry() -> Result<()> {
    let state = temp_state();
    let setup = Setup::new().await?;
    let (_, destination) = setup.approve(&state).await?;
    let (term, mut events) = terminal();
    let opened = setup
        .connect(&state, None, Some(&destination), Some(Output::Shell(term)))
        .await?;
    let (observer, mut sftp_events) = terminal();
    let sftp = setup
        .connect(&state, None, None, Some(Output::Sftp(observer.events)))
        .await?;
    assert_eq!(sftp.host_key_status, HostKeyStatus::KnownOk);
    assert_eq!(state.ssh_sessions.lock().len(), 2);
    let shell = session(&state, &opened.id).unwrap();
    timeout(Duration::from_secs(5), async {
        shell.input().unwrap().lock().await.data_bytes(b"test".to_vec()).await?;
        assert!(matches!(events.recv().await, Some(PtyEvent::Data {data}) if data == "test"));
        setup.stop.send(())?;
        assert!(matches!(events.recv().await, Some(PtyEvent::Error {message}) if message.starts_with("SSH transport:")));
        assert!(events.recv().await.is_none());
        assert!(matches!(sftp_events.recv().await, Some(PtyEvent::Error {message}) if message.starts_with("SSH transport:")));
        assert!(sftp_events.recv().await.is_none());
        assert!(state.ssh_sessions.lock().is_empty());
        Ok::<_, anyhow::Error>(())
    }).await??;
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

#[tokio::test]
async fn only_transport_errors_enable_retry() -> Result<()> {
    let state = temp_state();
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    drop(listener);
    let error = connect(&state, "127.0.0.1", port, "alice", password(), None, None)
        .await
        .err()
        .unwrap();
    assert!(handshake::format_error(error).starts_with("SSH transport:"));

    for options in [
        serde_json::json!({}),
        serde_json::json!({"useAgent": true, "vaultId": "a"}),
        serde_json::json!({"password": "pw", "vaultId": "a"}),
        serde_json::json!({"password": ""}),
    ] {
        let mut jump = serde_json::json!({"host":"127.0.0.1","port":port,"username":"gate"});
        jump.as_object_mut()
            .unwrap()
            .extend(options.as_object().unwrap().clone());
        let credentials = Credentials {
            jump: Some(serde_json::from_value(jump)?),
            ..password()
        };
        let result = connect(&state, INTERNAL_HOST, 22, "alice", credentials, None, None).await;
        assert!(!handshake::format_error(result.err().unwrap()).starts_with("SSH transport:"));
    }
    Ok(())
}

#[tokio::test]
async fn gateway_vault_login_fails_closed_until_unlocked() -> Result<()> {
    use crate::vault::{Vault, VaultEntry};
    let setup = Setup::new().await?;
    let state = temp_state();
    let (_, destination) = setup.approve(&state).await?;
    let via_vault = || {
        let jump = serde_json::from_value(serde_json::json!({
            "host": "127.0.0.1", "port": setup.port, "username": "gate", "vaultId": "gw",
        }))
        .unwrap();
        Credentials {
            jump: Some(jump),
            ..password()
        }
    };
    let login = || {
        connect(
            &state,
            INTERNAL_HOST,
            setup.gateway.target_port,
            "alice",
            via_vault(),
            Some(destination.clone()),
            None,
        )
    };
    let locked = login().await.err().unwrap();
    assert!(!handshake::format_error(locked).starts_with("SSH transport:"));
    assert_eq!(setup.gateway.logins.load(Ordering::SeqCst), 1);
    assert_eq!(setup.target_logins.load(Ordering::SeqCst), 0);
    let mut vault = Vault::create(&state.vault_path(), "test-only")?;
    vault.put(VaultEntry {
        id: "gw".into(),
        label: "Gateway".into(),
        kind: "password".into(),
        username: Some("gate".into()),
        secret: "gate-secret".into(),
        public_key: None,
    })?;
    *state.vault.lock() = Some(vault);
    let opened = login().await?;
    assert_eq!(setup.gateway.logins.load(Ordering::SeqCst), 2);
    assert_eq!(setup.target_logins.load(Ordering::SeqCst), 1);
    disconnect(&state.ssh_sessions, &opened.id).await;
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}
