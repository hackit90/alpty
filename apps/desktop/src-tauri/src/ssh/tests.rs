//! Real SSH key exchange and channel I/O with a disposable loopback peer.
//! The server only echoes test bytes and never invokes the system shell.

use super::*;
use russh::{
    keys::{Algorithm, PrivateKey},
    server::{self, Auth, ChannelOpenHandle, Msg, Session},
    ChannelId, Pty,
};
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc,
};

struct Peer {
    attempts: Arc<AtomicUsize>,
    cookie: Option<Vec<u8>>,
}

impl server::Handler for Peer {
    type Error = russh::Error;

    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        self.attempts.fetch_add(1, Ordering::SeqCst);
        Ok(if user == "alice" && password == "local-test" {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }

    async fn auth_keyboard_interactive(
        &mut self,
        _: &str,
        _: &str,
        response: Option<server::Response<'_>>,
    ) -> Result<Auth, Self::Error> {
        self.attempts.fetch_add(1, Ordering::SeqCst);
        let Some(reply) = response else {
            return Ok(Auth::Partial {
                name: "Identity".into(),
                instructions: "Enter both fields".into(),
                prompts: vec![("Realm".into(), true), ("Password".into(), false)].into(),
            });
        };
        let answers: Vec<_> = reply.collect();
        Ok(match answers.as_slice() {
            [realm, pass] if realm == "test" && pass == "local-test" => Auth::Partial {
                name: "MFA".into(),
                instructions: "".into(),
                prompts: vec![("One-time code".into(), false)].into(),
            },
            [token] if token == "sample" => Auth::Partial {
                name: "Waiting".into(),
                instructions: "".into(),
                prompts: vec![].into(),
            },
            [] => Auth::Accept,
            _ => Auth::reject(),
        })
    }

    async fn auth_publickey(
        &mut self,
        _: &str,
        _: server::VerifiedPublicKey<'_>,
    ) -> Result<Auth, Self::Error> {
        self.attempts.fetch_add(1, Ordering::SeqCst);
        Ok(Auth::Accept)
    }

    async fn channel_open_session(
        &mut self,
        _: russh::Channel<Msg>,
        reply: ChannelOpenHandle,
        _: &mut Session,
    ) -> Result<(), Self::Error> {
        reply.accept().await;
        Ok(())
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        _: russh::Channel<Msg>,
        host: &str,
        port: u32,
        _: &str,
        _: u32,
        reply: ChannelOpenHandle,
        _: &mut Session,
    ) -> Result<(), Self::Error> {
        if host == "echo.test" && port == 7 {
            reply.accept().await;
        }
        Ok(())
    }

    async fn pty_request(
        &mut self,
        id: ChannelId,
        term: &str,
        cols: u32,
        rows: u32,
        _: u32,
        _: u32,
        _: &[(Pty, u32)],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if term == "xterm-256color" && cols == 100 && rows == 30 {
            session.channel_success(id)
        } else {
            session.channel_failure(id)
        }
    }

    async fn x11_request(
        &mut self,
        id: ChannelId,
        single: bool,
        protocol: &str,
        cookie: &str,
        screen: u32,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if single || protocol != "MIT-MAGIC-COOKIE-1" || screen != 0 || cookie.len() != 32 {
            return session.channel_failure(id);
        }
        self.cookie = Some(hex::decode(cookie).unwrap());
        session.channel_success(id)
    }

    async fn shell_request(
        &mut self,
        id: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if let Some(cookie) = self.cookie.take() {
            let handle = session.handle();
            tokio::spawn(async move {
                let channel = handle.channel_open_x11("127.0.0.1", 42000).await.unwrap();
                let mut setup = vec![b'l', 0, 11, 0, 0, 0, 18, 0, 16, 0, 0, 0];
                setup.extend_from_slice(b"MIT-MAGIC-COOKIE-1\0\0");
                setup.extend_from_slice(&cookie);
                let mut stream = channel.into_stream();
                stream.write_all(&setup).await.unwrap();
                let mut end = [0];
                let _ = stream.read(&mut end).await;
            });
        }
        session.channel_success(id)
    }

    async fn window_change_request(
        &mut self,
        id: ChannelId,
        cols: u32,
        rows: u32,
        _: u32,
        _: u32,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.data(id, format!("{cols}x{rows}").into_bytes())
    }

    async fn data(
        &mut self,
        id: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if data == b"close" {
            session.close(id)
        } else if data == b"quit" || data == b"quit-255" {
            session.exit_status_request(id, if data == b"quit" { 19 } else { 255 })?;
            session.eof(id)?;
            session.close(id)
        } else {
            session.data(id, data.to_vec())
        }
    }
}

pub(super) async fn server() -> (u16, Arc<AtomicUsize>) {
    let config = Arc::new(server::Config {
        keys: vec![PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap()],
        ..Default::default()
    });
    let attempts = Arc::new(AtomicUsize::new(0));
    let calls = attempts.clone();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let config = config.clone();
            let peer = Peer {
                attempts: calls.clone(),
                cookie: None,
            };
            tokio::spawn(async move {
                if let Ok(server) = server::run_stream(config, stream, peer).await {
                    let _ = server.await;
                }
            });
        }
    });
    (port, attempts)
}

pub(super) fn password() -> Credentials {
    Credentials {
        password: Some(Zeroizing::new("local-test".to_string())),
        ..Default::default()
    }
}

pub(super) fn temp_state() -> AppState {
    AppState::new(std::env::temp_dir().join(format!("alpty-ssh-{}", uuid::Uuid::new_v4())))
}

#[tokio::test]
async fn trust_is_required_before_credentials_and_cannot_override_changed_keys() -> Result<()> {
    let (port, attempts) = server().await;
    let state = temp_state();
    let probe = connect(&state, "127.0.0.1", port, "alice", password(), None, None).await?;
    assert_eq!(probe.host_key_status, HostKeyStatus::Unknown);
    assert!(probe.id.is_empty() && probe.fingerprint.starts_with("SHA256:"));
    assert!(!state.app_dir.join("known_hosts.json").exists());
    assert!(connect(
        &state,
        "127.0.0.1",
        port,
        "alice",
        password(),
        Some("wrong".into()),
        None
    )
    .await
    .is_err());
    assert_eq!(attempts.load(Ordering::SeqCst), 0);

    let first = connect(
        &state,
        "127.0.0.1",
        port,
        "alice",
        password(),
        Some(probe.fingerprint.clone()),
        None,
    )
    .await?;
    assert_eq!(first.host_key_status, HostKeyStatus::NewTrusted);
    disconnect(&state.ssh_sessions, &first.id).await;
    let known = connect(&state, "127.0.0.1", port, "alice", password(), None, None).await?;
    assert_eq!(known.host_key_status, HostKeyStatus::KnownOk);
    disconnect(&state.ssh_sessions, &known.id).await;
    let path = state.app_dir.join("known_hosts.json");
    let endpoint = trust::endpoint("127.0.0.1", port);
    std::fs::write(
        &path,
        serde_json::to_vec(&serde_json::json!({"entries":{endpoint:"other-key"}}))?,
    )?;
    assert!(connect(
        &state,
        "127.0.0.1",
        port,
        "alice",
        password(),
        Some(probe.fingerprint),
        None
    )
    .await
    .is_err());
    std::fs::write(&path, b"broken")?;
    assert!(
        connect(&state, "127.0.0.1", port, "alice", password(), None, None)
            .await
            .is_err()
    );
    assert_eq!(std::fs::read(&path)?, b"broken");
    assert_eq!(attempts.load(Ordering::SeqCst), 2);
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

fn terminal() -> (Terminal, mpsc::UnboundedReceiver<PtyEvent>) {
    let (tx, rx) = mpsc::unbounded_channel();
    let terminal = Terminal {
        x11: None,
        cols: 100,
        rows: 30,
        utf8: Utf8Stream::default(),
        events: Channel::new(move |msg| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = msg {
                tx.send(serde_json::from_str::<PtyEvent>(&json).unwrap())
                    .unwrap();
            }
            Ok(())
        }),
    };
    (terminal, rx)
}

#[tokio::test]
async fn shell_and_local_tunnel_operate_concurrently() -> Result<()> {
    let (port, _) = server().await;
    let state = temp_state();
    let probe = connect(&state, "localhost", port, "alice", password(), None, None).await?;
    let (terminal, mut rx) = terminal();
    let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519)?;
    let credentials = Credentials {
        private_key: Some(key.to_openssh(ssh_key::LineEnding::LF)?),
        ..Default::default()
    };
    let opened = connect(
        &state,
        "localhost",
        port,
        "alice",
        credentials,
        Some(probe.fingerprint),
        Some(Output::Shell(terminal)),
    )
    .await?;
    let session = session(&state, &opened.id).unwrap();
    let input = session.input().unwrap().lock().await;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let task = tokio::spawn(tunnel::serve(
        listener,
        Arc::downgrade(&session),
        tunnel::LocalTarget::Fixed("echo.test".into(), 7),
        Arc::new(tunnel::Traffic::default()),
    ));
    timeout(Duration::from_secs(5), async {
        let mut socket = TcpStream::connect(addr).await?;
        socket.write_all(b"echo").await?;
        input.window_change(112, 37, 0, 0).await?;
        assert!(matches!(rx.recv().await, Some(PtyEvent::Data { data }) if data == "112x37"));
        input.data_bytes("grüße".as_bytes()).await?;
        assert!(matches!(rx.recv().await, Some(PtyEvent::Data { data }) if data == "grüße"));
        let mut echo = [0; 4];
        socket.read_exact(&mut echo).await?;
        assert_eq!(&echo, b"echo");
        input.data_bytes("quit".as_bytes()).await?;
        assert!(matches!(rx.recv().await, Some(PtyEvent::Exit { code: 19 })));
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    task.abort();
    assert!(state.ssh_sessions.lock().is_empty());
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

#[tokio::test]
async fn vault_login_respects_lock_and_uses_native_keys() -> Result<()> {
    use crate::vault::{Vault, VaultEntry};
    let (port, attempts) = server().await;
    let state = temp_state();
    let probe = connect(&state, "localhost", port, "alice", password(), None, None).await?;
    let from_vault = |id: &str| Credentials {
        vault_id: Some(id.into()),
        ..Default::default()
    };
    let locked = connect(
        &state,
        "localhost",
        port,
        "alice",
        from_vault("pw"),
        Some(probe.fingerprint),
        None,
    )
    .await;
    assert!(locked.is_err());
    assert_eq!(attempts.load(Ordering::SeqCst), 0);
    let mut vault = Vault::create(&state.vault_path(), "test-only")?;
    vault.put(VaultEntry {
        id: "pw".into(),
        label: "Test".into(),
        kind: "password".into(),
        username: Some("alice".into()),
        secret: "local-test".into(),
        public_key: None,
    })?;
    let generated = serde_json::to_value(vault.generate_key("Test key".into(), None)?)?;
    *state.vault.lock() = Some(vault);
    for id in ["pw", generated["id"].as_str().unwrap()] {
        let login = connect(
            &state,
            "localhost",
            port,
            "alice",
            from_vault(id),
            None,
            None,
        )
        .await?;
        disconnect(&state.ssh_sessions, &login.id).await;
    }
    assert_eq!(attempts.load(Ordering::SeqCst), 2);
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[tokio::test]
async fn test_only_openssh_agent_can_sign() -> Result<()> {
    use std::{os::unix::fs::DirBuilderExt, process::Stdio};
    let (port, attempts) = server().await;
    let state = temp_state();
    let probe = connect(&state, "localhost", port, "alice", password(), None, None).await?;
    // Never connect to the user's agent or change the parent environment.
    let dir = PathBuf::from("/tmp").join(format!("alpty-{}", uuid::Uuid::new_v4()));
    std::fs::DirBuilder::new().mode(0o700).create(&dir)?;
    let socket = dir.join("agent");
    let mut process = tokio::process::Command::new("/usr/bin/ssh-agent")
        .arg("-D")
        .arg("-a")
        .arg(&socket)
        .stdout(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let mut agent = timeout(Duration::from_secs(3), async {
        loop {
            if let Ok(agent) = AgentClient::connect_uds(&socket).await {
                return agent;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await?;
    let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519)?;
    agent.add_identity(&key, &[]).await?;
    let credentials = Credentials {
        agent: Some(socket),
        ..Default::default()
    };
    let result = connect(
        &state,
        "localhost",
        port,
        "alice",
        credentials,
        Some(probe.fingerprint),
        None,
    )
    .await;
    process.kill().await?;
    std::fs::remove_dir_all(dir)?;
    let login = result?;
    disconnect(&state.ssh_sessions, &login.id).await;
    assert_eq!(attempts.load(Ordering::SeqCst), 1);
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

fn interactive_login() -> (Credentials, mpsc::UnboundedReceiver<serde_json::Value>) {
    let (tx, rx) = mpsc::unbounded_channel();
    let interactive = Channel::new(move |message| {
        if let tauri::ipc::InvokeResponseBody::Json(json) = message {
            tx.send(serde_json::from_str(&json).unwrap()).unwrap();
        }
        Ok(())
    });
    (
        Credentials {
            interactive: Some(interactive),
            ..Default::default()
        },
        rx,
    )
}

#[tokio::test]
async fn interactive_auth_waits_for_trust_and_collects_separate_rounds() -> Result<()> {
    let (port, attempts) = server().await;
    let state = temp_state();
    let (probe, mut early) = interactive_login();
    let result = connect(&state, "localhost", port, "alice", probe, None, None).await?;
    assert_eq!(result.host_key_status, HostKeyStatus::Unknown);
    assert!(early.recv().await.is_none());
    assert_eq!(attempts.load(Ordering::SeqCst), 0);

    let (credentials, mut prompts) = interactive_login();
    let login = connect(
        &state,
        "localhost",
        port,
        "alice",
        credentials,
        Some(result.fingerprint),
        None,
    );
    let answer = async {
        let first = prompts.recv().await.unwrap();
        assert_eq!(first["name"], "Identity");
        assert_eq!(first["instructions"], "Enter both fields");
        assert_eq!(first["prompts"][0]["echo"], true);
        assert_eq!(first["prompts"][1]["echo"], false);
        let first_id = first["requestId"].as_str().unwrap();
        state
            .ssh_auth
            .reply(first_id, Some(vec!["test".into(), "local-test".into()]))
            .unwrap();
        assert!(state.ssh_auth.reply(first_id, None).is_err());
        let next = prompts.recv().await.unwrap();
        let next_id = next["requestId"].as_str().unwrap();
        assert_ne!(first_id, next_id);
        assert_eq!(next["prompts"][0]["prompt"], "One-time code");
        state
            .ssh_auth
            .reply(next_id, Some(vec!["sample".into()]))
            .unwrap();
        assert!(prompts.recv().await.is_none());
    };
    let (opened, ()) = timeout(Duration::from_secs(5), async {
        tokio::join!(login, answer)
    })
    .await?;
    let session = opened?;
    assert_eq!(attempts.load(Ordering::SeqCst), 4);
    disconnect(&state.ssh_sessions, &session.id).await;
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

#[tokio::test]
async fn interactive_auth_cancel_never_sends_answers_or_opens_session() -> Result<()> {
    let (port, attempts) = server().await;
    let state = temp_state();
    let probe = connect(&state, "localhost", port, "alice", password(), None, None).await?;
    let (credentials, mut prompts) = interactive_login();
    let login = connect(
        &state,
        "localhost",
        port,
        "alice",
        credentials,
        Some(probe.fingerprint),
        None,
    );
    let cancel = async {
        let question = prompts.recv().await.unwrap();
        state
            .ssh_auth
            .reply(question["requestId"].as_str().unwrap(), None)
            .unwrap();
    };
    let (result, ()) = timeout(Duration::from_secs(5), async {
        tokio::join!(login, cancel)
    })
    .await?;
    assert!(result.err().unwrap().to_string().contains("abgebrochen"));
    assert_eq!(attempts.load(Ordering::SeqCst), 1);
    assert!(state.ssh_sessions.lock().is_empty());
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

mod jump;

#[tokio::test]
async fn explicit_channel_close_and_exit_255_do_not_retry() -> Result<()> {
    let (port, _) = server().await;
    let state = temp_state();
    let probe = connect(&state, "127.0.0.1", port, "alice", password(), None, None).await?;
    for command in ["close", "quit-255", "manual"] {
        let (term, mut rx) = terminal();
        let opened = connect(
            &state,
            "127.0.0.1",
            port,
            "alice",
            password(),
            Some(probe.fingerprint.clone()),
            Some(Output::Shell(term)),
        )
        .await?;
        let shell = session(&state, &opened.id).unwrap();
        if command == "manual" {
            disconnect(&state.ssh_sessions, &opened.id).await;
            assert!(timeout(Duration::from_secs(3), rx.recv()).await?.is_none());
        } else {
            shell
                .input()
                .unwrap()
                .lock()
                .await
                .data_bytes(command.as_bytes().to_vec())
                .await?;
            assert!(matches!(
                timeout(Duration::from_secs(3), rx.recv()).await?,
                Some(PtyEvent::Exit { code: 255 })
            ));
        }
        assert!(state.ssh_sessions.lock().is_empty());
    }
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

#[tokio::test]
async fn x11_uses_the_negotiated_cookie_without_sending_it_to_the_webview() -> Result<()> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let (port, _) = server().await;
    let state = temp_state();
    let probe = connect(&state, "127.0.0.1", port, "alice", password(), None, None).await?;
    let (mut term, _events) = terminal();
    let (tx, mut rx) = mpsc::unbounded_channel();
    term.x11 = Some(Channel::new(move |event| {
        if let tauri::ipc::InvokeResponseBody::Json(json) = event {
            let _ = tx.send(serde_json::from_str::<serde_json::Value>(&json).unwrap());
        }
        Ok(())
    }));
    let opened = connect(
        &state,
        "127.0.0.1",
        port,
        "alice",
        password(),
        Some(probe.fingerprint),
        Some(Output::Shell(term)),
    )
    .await?;
    let first = timeout(Duration::from_secs(3), rx.recv()).await?.unwrap();
    assert_eq!(first["type"], "data");
    assert_eq!(
        STANDARD.decode(first["data"].as_str().unwrap())?,
        [b'l', 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    );
    disconnect(&state.ssh_sessions, &opened.id).await;
    let last = timeout(Duration::from_secs(3), rx.recv()).await?.unwrap();
    assert_eq!(last["type"], "close");
    assert_eq!(last["id"], first["id"]);
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

#[tokio::test]
async fn sftp_treats_a_server_logout_as_exit_without_opening_a_shell() -> Result<()> {
    struct SftpPeer(mpsc::UnboundedSender<server::Handle>);
    impl server::Handler for SftpPeer {
        type Error = russh::Error;
        async fn auth_password(&mut self, _: &str, _: &str) -> Result<Auth, Self::Error> {
            Ok(Auth::Accept)
        }
        async fn auth_succeeded(&mut self, session: &mut Session) -> Result<(), Self::Error> {
            self.0.send(session.handle()).unwrap();
            Ok(())
        }
    }
    let (tx, mut rx) = mpsc::unbounded_channel();
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519)?;
    let fingerprint = key
        .public_key()
        .fingerprint(russh::keys::HashAlg::Sha256)
        .to_string();
    tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let config = Arc::new(server::Config {
            keys: vec![key],
            ..Default::default()
        });
        let _ = server::run_stream(config, socket, SftpPeer(tx))
            .await
            .unwrap()
            .await;
    });
    let state = temp_state();
    let (observer, mut events) = terminal();
    let opened = connect(
        &state,
        "127.0.0.1",
        port,
        "alice",
        password(),
        Some(fingerprint),
        Some(Output::Sftp(observer.events)),
    )
    .await?;
    assert!(session(&state, &opened.id).unwrap().input.is_none());
    let handle = timeout(Duration::from_secs(3), rx.recv()).await?.unwrap();
    handle
        .disconnect(Disconnect::ByApplication, "logout".into(), "en".into())
        .await?;
    assert!(matches!(
        timeout(Duration::from_secs(3), events.recv()).await?,
        Some(PtyEvent::Exit { code: 0 })
    ));
    assert!(state.ssh_sessions.lock().is_empty());
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}
