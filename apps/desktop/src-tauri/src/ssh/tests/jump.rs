//! Independent SSH servers. Each fake gateway can resolve one test-only
//! name and can only forward it to our disposable local server.
use super::*;
use tokio::{io::copy_bidirectional, sync::watch};

const INTERNAL_HOST: &str = "internal.invalid";

#[derive(Clone)]
struct Gateway {
    target_port: u16,
    user: &'static str,
    password: &'static str,
    logins: Arc<AtomicUsize>,
    gate: Arc<tokio::sync::Notify>,
    hold: Arc<std::sync::atomic::AtomicBool>,
    routes: Arc<AtomicUsize>,
    stop: watch::Receiver<()>,
}

impl server::Handler for Gateway {
    type Error = russh::Error;

    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        self.logins.fetch_add(1, Ordering::SeqCst);
        if self.hold.load(Ordering::SeqCst) {
            self.gate.notified().await;
        }
        Ok(if user == self.user && password == self.password {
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
        Self::via(target_port, target_logins, "gate", "gate-secret").await
    }

    async fn outer(inner: &Self) -> Result<Self> {
        Self::via(
            inner.port,
            inner.gateway.logins.clone(),
            "edge",
            "outer-secret",
        )
        .await
    }

    async fn via(
        target_port: u16,
        target_logins: Arc<AtomicUsize>,
        user: &'static str,
        password: &'static str,
    ) -> Result<Self> {
        let (stop, receiver) = watch::channel(());
        let gateway = Gateway {
            target_port,
            user,
            password,
            logins: Arc::default(),
            gate: Arc::default(),
            hold: Arc::default(),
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

struct Chain {
    outer: Setup,
    inner: Setup,
}

impl Chain {
    async fn new() -> Result<Self> {
        let inner = Setup::new().await?;
        let outer = Setup::outer(&inner).await?;
        Ok(Self { outer, inner })
    }

    fn jumps(&self, keys: &[String]) -> serde_json::Value {
        serde_json::json!([
            {"host":"127.0.0.1","port":self.outer.port,"username":"edge","password":"outer-secret","trustFingerprint":keys.first()},
            {"host":INTERNAL_HOST,"port":self.inner.port,"username":"gate","password":"gate-secret","trustFingerprint":keys.get(1)}
        ])
    }

    async fn login(
        &self,
        state: &AppState,
        keys: &[String],
        output: Option<Output>,
    ) -> Result<SshConnectResult> {
        let credentials = Credentials {
            jump: Some(serde_json::from_value(self.jumps(keys))?),
            ..password()
        };
        connect(
            state,
            INTERNAL_HOST,
            self.inner.gateway.target_port,
            "alice",
            credentials,
            keys.get(2).cloned(),
            output,
        )
        .await
    }
    fn counts(&self) -> [usize; 3] {
        [
            &self.outer.gateway.logins,
            &self.inner.gateway.logins,
            &self.inner.target_logins,
        ]
        .map(|n| n.load(Ordering::SeqCst))
    }
}

#[tokio::test]
async fn multiple_hops_verify_in_order_and_recheck_each_route_prefix() -> Result<()> {
    let state = temp_state();
    let mut chain = Chain::new().await?;
    let mut keys = Vec::new();
    for hop in 0..3 {
        let result = chain.login(&state, &keys, None).await?;
        assert!(result.id.is_empty());
        assert_eq!(result.host_key_status, HostKeyStatus::Unknown);
        assert_eq!(result.trust_hop, (hop < 2).then_some(hop));
        assert_eq!(
            result.trust_target,
            if hop < 2 {
                TrustTarget::Gateway
            } else {
                TrustTarget::Destination
            }
        );
        assert!(!keys.contains(&result.fingerprint));
        keys.push(result.fingerprint);
        assert!(state.ssh_sessions.lock().is_empty());
        assert_eq!(chain.counts(), [[0, 0, 0], [1, 0, 0], [2, 1, 0]][hop]);
    }
    let (term, mut events) = terminal();
    let opened = chain
        .login(&state, &keys, Some(Output::Shell(term)))
        .await?;
    assert_eq!(chain.counts(), [3, 2, 1]);
    let shell = session(&state, &opened.id).unwrap();
    assert_eq!(shell.gateways.len(), 2);
    assert!(shell.route.iter().map(|peer| &peer.fingerprint).eq(&keys));
    let (observer, mut sftp_events) = terminal();
    let sftp = chain
        .login(&state, &[], Some(Output::Sftp(observer.events)))
        .await?;
    assert_eq!(sftp.host_key_status, HostKeyStatus::KnownOk);
    timeout(Duration::from_secs(5),async{
        shell.input().unwrap().lock().await.data_bytes(b"through both".to_vec()).await?;
        assert!(matches!(events.recv().await,Some(PtyEvent::Data{data}) if data=="through both"));
        chain.outer.stop.send(())?;
        assert!(matches!(events.recv().await,Some(PtyEvent::Error{message}) if message.starts_with("SSH transport:")));
        assert!(matches!(sftp_events.recv().await,Some(PtyEvent::Error{message}) if message.starts_with("SSH transport:")));
        assert!(events.recv().await.is_none() && sftp_events.recv().await.is_none());
        assert!(state.ssh_sessions.lock().is_empty());
        Ok::<_,anyhow::Error>(())
    }).await??;
    // Behind a different outer gateway, both the same inner host key and
    // destination must be reviewed again.
    chain.outer = Setup::outer(&chain.inner).await?;
    let first = chain.login(&state, &[], None).await?;
    assert_eq!(first.trust_hop, Some(0));
    let mut next = vec![first.fingerprint];
    let second = chain.login(&state, &next, None).await?;
    assert_eq!(second.trust_hop, Some(1));
    assert_eq!(second.fingerprint, keys[1]);
    next.push(second.fingerprint);
    let last = chain.login(&state, &next, None).await?;
    assert_eq!(last.trust_target, TrustTarget::Destination);
    assert_eq!(last.host_key_status, HostKeyStatus::Unknown);
    assert_eq!(last.fingerprint, keys[2]);
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

#[tokio::test]
async fn second_hop_key_or_login_failure_never_attempts_destination_or_retry() -> Result<()> {
    let state = temp_state();
    let chain = Chain::new().await?;
    let first = chain.login(&state, &[], None).await?;
    let mut keys = vec![first.fingerprint];
    let second = chain.login(&state, &keys, None).await?;
    keys.push(keys[0].clone());
    let error = chain.login(&state, &keys, None).await.err().unwrap();
    let message = handshake::format_error(error);
    assert!(message.contains("2 (internal.invalid:") && !message.starts_with("SSH transport:"));
    assert_eq!(chain.counts(), [2, 0, 0]);
    keys[1] = second.fingerprint;
    let mut jumps = chain.jumps(&keys);
    jumps[1]["password"] = "invalid-inner".into();
    let wrong = Credentials {
        jump: Some(serde_json::from_value(jumps)?),
        ..password()
    };
    let result = connect(
        &state,
        INTERNAL_HOST,
        chain.inner.gateway.target_port,
        "alice",
        wrong,
        None,
        None,
    )
    .await;
    let message = handshake::format_error(result.err().unwrap());
    assert!(message.contains("2 (internal.invalid:") && !message.starts_with("SSH transport:"));
    assert!(!message.contains("invalid-inner") && !message.contains("outer-secret"));
    assert_eq!(chain.counts(), [3, 1, 0]);
    let path = state.app_dir.join("known_hosts.json");
    let mut stored = serde_json::from_slice::<serde_json::Value>(&std::fs::read(&path)?)?;
    let inner_key = format!(
        "{} via {}",
        trust::endpoint(INTERNAL_HOST, chain.inner.port),
        trust::endpoint("127.0.0.1", chain.outer.port)
    );
    stored["entries"][inner_key] = "changed".into();
    std::fs::write(path, serde_json::to_vec(&stored)?)?;
    let message = handshake::format_error(chain.login(&state, &keys, None).await.err().unwrap());
    assert!(message.contains("2 (internal.invalid:") && !message.starts_with("SSH transport:"));
    assert_eq!(chain.counts(), [4, 1, 0]);
    assert_eq!(chain.inner.gateway.routes.load(Ordering::SeqCst), 0);
    assert!(state.ssh_sessions.lock().is_empty());
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

#[tokio::test]
async fn malformed_or_duplicate_hops_fail_before_any_connection() -> Result<()> {
    let state = temp_state();
    let chain = Chain::new().await?;
    let jumps = chain.jumps(&[]);
    let sample = jumps[0].clone();
    assert!(serde_json::from_str::<JumpRoute<Jump>>("[]").is_err());
    assert!(
        serde_json::from_value::<JumpRoute<Jump>>(serde_json::json!(vec![&sample; 6])).is_err()
    );
    assert!(serde_json::from_value::<JumpRoute<Jump>>(serde_json::json!(vec![&sample; 5])).is_ok());
    let mut multiple_auth = jumps.clone();
    multiple_auth[1]["useAgent"] = true.into();
    let mut bad_host = jumps.clone();
    bad_host[1]["host"] = "user@host".into();
    let mut cycle = jumps.clone();
    cycle[1]["port"] = chain.inner.gateway.target_port.into();
    let duplicate = serde_json::json!([sample, sample]);
    for input in [multiple_auth, bad_host, cycle, duplicate] {
        let credentials = Credentials {
            jump: Some(serde_json::from_value(input)?),
            ..password()
        };
        let err = connect(
            &state,
            INTERNAL_HOST,
            chain.inner.gateway.target_port,
            "alice",
            credentials,
            None,
            None,
        )
        .await
        .err()
        .unwrap();
        assert!(!handshake::format_error(err).starts_with("SSH transport:"));
    }
    assert_eq!(chain.counts(), [0, 0, 0]);
    assert!(!state.app_dir.join("known_hosts.json").exists());
    Ok(())
}

#[tokio::test]
async fn close_during_gateway_auth_cancels_an_entire_trusted_route() -> Result<()> {
    let state = temp_state();
    let chain = Chain::new().await?;
    let mut keys = Vec::new();
    for _ in 0..3 {
        keys.push(chain.login(&state, &keys, None).await?.fingerprint);
    }
    let mut expected = chain.counts();
    expected[0] += 1;
    let outer = &chain.outer.gateway;
    outer.hold.store(true, Ordering::SeqCst);
    let attempts = super::super::attempt::Attempts::default();
    let ticket = attempts.reserve().unwrap();
    let run = attempts.run(ticket, async {
        chain
            .login(&state, &keys, None)
            .await
            .map_err(|e| e.to_string())
    });
    let cancel = async {
        while chain.counts()[0] < expected[0] {
            tokio::time::sleep(Duration::from_millis(5)).await
        }
        attempts.cancel(ticket);
        outer.gate.notify_one();
    };
    let (result, ()) = timeout(Duration::from_secs(5), async { tokio::join!(run, cancel) }).await?;
    assert!(result.is_err());
    tokio::time::sleep(Duration::from_millis(40)).await;
    assert_eq!(chain.counts(), expected);
    assert!(state.ssh_sessions.lock().is_empty());
    Ok(())
}
