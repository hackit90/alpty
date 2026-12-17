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

use crate::ssh::{
    connect, disconnect,
    tests::{password, server, temp_state},
};
use anyhow::Result;
use russh::{
    keys::{Algorithm, PrivateKey},
    server::{self, Auth},
};
use std::time::Duration;
use tokio::io::{copy_bidirectional, AsyncReadExt, AsyncWriteExt};

fn config(id: &str, mode: Mode) -> TunnelConfig {
    TunnelConfig {
        id: uuid::Uuid::new_v4().to_string(),
        ssh_session_id: id.to_owned(),
        mode,
        bind_host: "127.0.0.1".into(),
        bind_port: 0,
        target_host: String::new(),
        target_port: 0,
        active: true,
        saved_id: None,
        bytes_forward: 0,
        bytes_return: 0,
    }
}

async fn login(state: &AppState, port: u16) -> Result<String> {
    let probe = connect(state, "127.0.0.1", port, "alice", password(), None, None).await?;
    let opened = connect(
        state,
        "127.0.0.1",
        port,
        "alice",
        password(),
        Some(probe.fingerprint),
        None,
    )
    .await?;
    Ok(opened.id)
}

const SECRET: &str = "example-test-secret";

async fn authenticate(port: u16, secret: &str, expected: u8) -> Result<TcpStream> {
    let mut socket = TcpStream::connect(("127.0.0.1", port)).await?;
    socket.write_all(&[5, 2, 0, 2]).await?;
    let mut result = [0; 2];
    socket.read_exact(&mut result).await?;
    assert_eq!(result, [5, 2]);
    socket.write_all(b"\x01\x05alpty").await?;
    socket.write_u8(secret.len() as u8).await?;
    socket.write_all(secret.as_bytes()).await?;
    socket.read_exact(&mut result).await?;
    assert_eq!(result, [1, expected]);
    Ok(socket)
}

#[tokio::test]
async fn dynamic_forward_requires_auth_and_resolves_names_only_on_the_ssh_server() -> Result<()> {
    let state = temp_state();
    let (port, _) = server().await;
    let id = login(&state, port).await?;
    for invalid in [None, Some("short".to_owned()), Some("a".repeat(256))] {
        assert!(open(
            &state,
            config(&id, Mode::Dynamic),
            invalid.map(Zeroizing::new)
        )
        .await
        .is_err());
    }
    let tunnel_id = open(
        &state,
        config(&id, Mode::Dynamic),
        Some(Zeroizing::new(SECRET.into())),
    )
    .await
    .unwrap();
    let ssh = session(&state, &id).unwrap();
    let tunnel = ssh.tunnels.lock()[0].config.clone();
    let serialized = serde_json::to_string(&tunnel)?;
    assert!(!serialized.contains(SECRET));
    assert!(serialized.contains("dynamic"));
    timeout(Duration::from_secs(5), async {
        let port = tunnel.bind_port;
        let mut anonymous = TcpStream::connect(("127.0.0.1", port)).await?;
        anonymous.write_all(&[5, 1, 0]).await?;
        let mut method = [0; 2];
        anonymous.read_exact(&mut method).await?;
        assert_eq!(method, [5, 0xff]);
        authenticate(port, "another-test-secret", 1).await?;
        let mut unsupported = authenticate(port, SECRET, 0).await?;
        unsupported.write_all(&[5, 3, 0, 1]).await?;
        let mut response = [0; 10];
        unsupported.read_exact(&mut response).await?;
        assert_eq!(response[1], 7);
        let mut echo = authenticate(port, SECRET, 0).await?;
        echo.write_all(b"\x05\x01\x00\x03\x09echo.test\x00\x07")
            .await?;
        echo.read_exact(&mut response).await?;
        assert_eq!(&response[..4], &[5, 0, 0, 1]);
        echo.write_all(b"hello").await?;
        let mut data = [0; 5];
        echo.read_exact(&mut data).await?;
        assert_eq!(&data, b"hello");
        let snapshot = &list(&state)[0];
        assert_eq!((snapshot.bytes_forward, snapshot.bytes_return), (5, 5));
        close(&state, &tunnel_id).await.unwrap();
        assert_eq!(echo.read(&mut data).await?, 0);
        assert!(ssh.tunnels.lock().is_empty());
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    disconnect(&state.ssh_sessions, &id).await;
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

struct ReversePeer {
    status: mpsc::UnboundedSender<server::Handle>,
    listener: Option<(u32, JoinHandle<()>)>,
}

impl Drop for ReversePeer {
    fn drop(&mut self) {
        if let Some((_, task)) = self.listener.take() {
            task.abort();
        }
    }
}

impl server::Handler for ReversePeer {
    type Error = russh::Error;
    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        Ok(if user == "alice" && password == "local-test" {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }

    async fn tcpip_forward(
        &mut self,
        address: &str,
        port: &mut u32,
        session: &mut server::Session,
    ) -> Result<bool, Self::Error> {
        if address != "127.0.0.1" || *port != 0 || self.listener.is_some() {
            return Ok(false);
        }
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let assigned = u32::from(listener.local_addr()?.port());
        *port = assigned;
        let handle = session.handle();
        self.status.send(handle.clone()).unwrap();
        let task = tokio::spawn(async move {
            while let Ok((mut socket, peer)) = listener.accept().await {
                let Ok(channel) = handle
                    .channel_open_forwarded_tcpip(
                        "127.0.0.1",
                        assigned,
                        peer.ip().to_string(),
                        peer.port().into(),
                    )
                    .await
                else {
                    continue;
                };
                tokio::spawn(async move {
                    let _ = copy_bidirectional(&mut socket, &mut channel.into_stream()).await;
                });
            }
        });
        self.listener = Some((assigned, task));
        Ok(true)
    }

    async fn cancel_tcpip_forward(
        &mut self,
        address: &str,
        port: u32,
        _: &mut server::Session,
    ) -> Result<bool, Self::Error> {
        if let Some((assigned, task)) = self.listener.take() {
            task.abort();
            let _ = task.await;
            return Ok(assigned == port && address == "127.0.0.1");
        }
        Ok(false)
    }
}

async fn reverse_server() -> Result<(u16, mpsc::UnboundedReceiver<server::Handle>)> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let (status, rx) = mpsc::unbounded_channel();
    let config = Arc::new(server::Config {
        keys: vec![PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519)?],
        ..Default::default()
    });
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let peer = ReversePeer {
                status: status.clone(),
                listener: None,
            };
            let config = config.clone();
            tokio::spawn(async move {
                if let Ok(server) = server::run_stream(config, stream, peer).await {
                    let _ = server.await;
                }
            });
        }
    });
    Ok((port, rx))
}

#[tokio::test]
async fn remote_forward_accepts_only_requested_loopback_connections_until_cancelled() -> Result<()>
{
    let (port, mut status) = reverse_server().await?;
    let state = temp_state();
    let id = login(&state, port).await?;
    let local = TcpListener::bind("127.0.0.1:0").await?;
    let mut request = config(&id, Mode::Remote);
    request.target_port = local.local_addr()?.port();
    request.target_host = "192.0.2.1".into();
    assert!(open(&state, request.clone(), None).await.is_err());
    request.target_host = "localhost".into();
    let tunnel = open(&state, request, None).await.unwrap();
    let ssh = session(&state, &id).unwrap();
    let bound = ssh.tunnels.lock()[0].config.bind_port;
    timeout(Duration::from_secs(5), async {
        let handle = status.recv().await.unwrap();
        for (host, port, origin) in [
            ("127.0.0.1", u32::from(bound), "192.0.2.1"),
            ("0.0.0.0", u32::from(bound), "127.0.0.1"),
            ("127.0.0.1", 0, "127.0.0.1"),
        ] {
            assert!(handle
                .channel_open_forwarded_tcpip(host, port, origin, 1234)
                .await
                .is_err());
        }
        let mut remote = TcpStream::connect(("127.0.0.1", bound)).await?;
        remote.write_all(b"abc").await?;
        let (mut received, _) = local.accept().await?;
        let mut data = [0; 3];
        received.read_exact(&mut data).await?;
        assert_eq!(&data, b"abc");
        received.write_all(b"xyz!").await?;
        let mut reply = [0; 4];
        remote.read_exact(&mut reply).await?;
        assert_eq!(&reply, b"xyz!");
        let snapshot = &list(&state)[0];
        assert_eq!((snapshot.bytes_forward, snapshot.bytes_return), (3, 4));
        close(&state, &tunnel).await.unwrap();
        assert!(ssh.tunnels.lock().is_empty());
        assert!(TcpStream::connect(("127.0.0.1", bound)).await.is_err());
        assert!(handle
            .channel_open_forwarded_tcpip("127.0.0.1", bound.into(), "127.0.0.1", 1234)
            .await
            .is_err());
        assert_eq!(received.read(&mut data).await?, 0);
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    disconnect(&state.ssh_sessions, &id).await;
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

async fn profile_login(state: &AppState, port: u16, profile_id: &str) -> Result<String> {
    let profile: crate::SessionProfile = serde_json::from_value(serde_json::json!({
        "id":profile_id,"name":"SSH","icon_nr":0,"tags":[],"reconnect":true,
        "session":{"type":"ssh","host":"127.0.0.1","port":port,"username":"alice","auth_kind":"password"}
    }))?;
    state
        .profiles
        .update(|profiles| {
            if !profiles.iter().any(|p| p.id == profile_id) {
                profiles.push(profile)
            }
        })
        .unwrap();
    let credentials = || crate::ssh::Credentials {
        profile_id: Some(profile_id.into()),
        ..password()
    };
    let mut login = connect(state, "127.0.0.1", port, "alice", credentials(), None, None).await?;
    if login.id.is_empty() {
        login = connect(
            state,
            "127.0.0.1",
            port,
            "alice",
            credentials(),
            Some(login.fingerprint),
            None,
        )
        .await?;
    }
    Ok(login.id)
}

async fn save_local(state: &AppState, ssh: &str, restore: bool) -> String {
    let mut request = config(ssh, Mode::Local);
    request.target_host = "echo.test".into();
    request.target_port = 7;
    let tunnel = open(state, request, None).await.unwrap();
    saved::save(state, ssh, &tunnel, restore).unwrap();
    assert!(saved::save(state, ssh, &tunnel, restore).is_err());
    list(state)
        .into_iter()
        .find(|row| row.id == tunnel)
        .unwrap()
        .saved_id
        .unwrap()
}

#[tokio::test]
async fn reconnect_requires_exact_active_link_and_counts_payload_across_clients() -> Result<()> {
    let state = temp_state();
    let (port, _) = server().await;
    let first = profile_login(&state, port, "work").await?;
    let preset = save_local(&state, &first, true).await;
    let second = profile_login(&state, port, "work").await?;
    assert!(saved::restore(&state, &second, &first).await.is_empty());
    assert!(saved::start(&state, &second, &preset, None, None)
        .await
        .is_err());
    assert!(saved::forget(&state, &preset).is_err());
    assert_eq!(list(&state).len(), 1);
    disconnect(&state.ssh_sessions, &first).await;
    assert!(saved::restore(&state, &second, "other").await.is_empty());
    assert!(list(&state).is_empty());
    assert!(saved::restore(&state, &second, &first).await.is_empty());
    assert!(saved::restore(&state, &second, &first).await.is_empty());
    let active = list(&state);
    assert_eq!(active.len(), 1);
    assert_eq!(active[0].ssh_session_id, second);
    assert_eq!(active[0].bind_host, "127.0.0.1");
    let mut cumulative = 0;
    timeout(Duration::from_secs(5), async {
        for payload in [b"first".as_slice(), b"second"] {
            let mut client = TcpStream::connect(("127.0.0.1", active[0].bind_port)).await?;
            client.write_all(payload).await?;
            let mut buffer = vec![0; payload.len()];
            client.read_exact(&mut buffer).await?;
            assert_eq!(&buffer, payload);
            cumulative += payload.len() as u64;
            let row = &list(&state)[0];
            assert_eq!(
                (row.bytes_forward, row.bytes_return),
                (cumulative, cumulative)
            );
        }
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    close(&state, &active[0].id).await.unwrap();
    disconnect(&state.ssh_sessions, &second).await;
    let third = profile_login(&state, port, "work").await?;
    assert!(saved::restore(&state, &third, &second).await.is_empty());
    assert!(list(&state).is_empty());
    saved::forget(&state, &preset).unwrap();
    assert!(saved::start(&state, &third, &preset, None, None)
        .await
        .is_err());
    disconnect(&state.ssh_sessions, &third).await;
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

#[tokio::test]
async fn changed_profile_or_host_key_and_edited_destination_never_resume() -> Result<()> {
    let state = temp_state();
    let (port, _) = server().await;
    let first = profile_login(&state, port, "work").await?;
    let preset = save_local(&state, &first, true).await;
    disconnect(&state.ssh_sessions, &first).await;
    let other = profile_login(&state, port, "duplicate").await?;
    assert!(saved::start(&state, &other, &preset, None, None)
        .await
        .is_err());
    let next = profile_login(&state, port, "work").await?;
    let path = state.app_dir.join("tunnels.json");
    let data = std::fs::read(&path)?;
    let original: serde_json::Value = serde_json::from_slice(&data)?;
    let mut changes = Vec::new();
    for (field, value) in [("bind_host", "0.0.0.0"), ("target_host", "other.test")] {
        let mut edited = original.clone();
        edited[0][field] = value.into();
        changes.push(edited);
    }
    let mut edited = original.clone();
    edited[0]["route"][0]["fingerprint"] = "SHA256:changed".into();
    changes.push(edited);
    for edited in changes {
        std::fs::write(&path, serde_json::to_vec(&edited)?)?;
        assert!(saved::start(&state, &next, &preset, None, Some(&first))
            .await
            .is_err());
        if edited[0]["target_host"] == "echo.test" {
            assert!(saved::start(&state, &next, &preset, None, None)
                .await
                .is_err());
        }
        assert!(list(&state).is_empty());
    }
    std::fs::write(path, data)?;
    state
        .profiles
        .update(|profiles| {
            if let crate::SessionKind::Ssh { username, .. } = &mut profiles[0].session {
                *username = "someone-else".into();
            }
        })
        .unwrap();
    assert!(!saved::restore(&state, &next, &first).await.is_empty());
    assert!(list(&state).is_empty());
    disconnect(&state.ssh_sessions, &other).await;
    disconnect(&state.ssh_sessions, &next).await;
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

#[tokio::test]
async fn restart_and_manual_only_recipes_require_consent_and_fresh_socks_password() -> Result<()> {
    let state = temp_state();
    let (port, _) = server().await;
    let first = profile_login(&state, port, "work").await?;
    let local_recipe = save_local(&state, &first, false).await;
    let socks = open(
        &state,
        config(&first, Mode::Dynamic),
        Some(Zeroizing::new(SECRET.into())),
    )
    .await
    .unwrap();
    assert!(saved::save(&state, &first, &socks, true).is_err());
    saved::save(&state, &first, &socks, false).unwrap();
    let preset = list(&state)
        .into_iter()
        .find(|row| row.id == socks)
        .unwrap()
        .saved_id
        .unwrap();
    let data = std::fs::read_to_string(state.app_dir.join("tunnels.json"))?;
    assert!(!data.contains(SECRET) && !data.contains("local-test") && !data.contains(&first));
    disconnect(&state.ssh_sessions, &first).await;
    let next = profile_login(&state, port, "work").await?;
    assert!(saved::restore(&state, &next, &first).await.is_empty());
    assert!(list(&state).is_empty());
    disconnect(&state.ssh_sessions, &next).await;
    let restarted = AppState::new(state.app_dir);
    let id = profile_login(&restarted, port, "work").await?;
    assert!(list(&restarted).is_empty());
    assert!(saved::start(&restarted, &id, &preset, None, None)
        .await
        .is_err());
    saved::start(
        &restarted,
        &id,
        &preset,
        Some(Zeroizing::new(SECRET.into())),
        None,
    )
    .await
    .unwrap();
    saved::start(&restarted, &id, &local_recipe, None, None)
        .await
        .unwrap();
    assert_eq!(list(&restarted).len(), 2);
    disconnect(&restarted.ssh_sessions, &id).await;
    std::fs::remove_dir_all(restarted.app_dir)?;
    Ok(())
}

#[tokio::test]
async fn every_jump_key_and_destination_key_must_match_before_reopening() -> Result<()> {
    let state = temp_state();
    let (port, _) = server().await;
    let first = profile_login(&state, port, "work").await?;
    // The jump integration test checks the captured key order on real transports.
    // Replace each verified peer independently here to simulate key rotation.
    let hops = (0..5)
        .map(|i| crate::Gateway {
            host: format!("gw{i}.test"),
            port: 22,
            username: format!("user{i}"),
            auth_kind: "agent".into(),
            vault_id: None,
        })
        .collect::<Vec<_>>();
    state
        .profiles
        .update(|profiles| {
            profiles[0].gateway = Some(crate::ssh::JumpRoute(hops.clone()));
        })
        .unwrap();
    let mut route = hops
        .iter()
        .enumerate()
        .map(|(i, hop)| Peer {
            endpoint: format!("{}:22", hop.host),
            username: hop.username.clone(),
            fingerprint: format!("SHA256:gw{i}"),
        })
        .collect::<Vec<_>>();
    route.push(session(&state, &first).unwrap().route[0].clone());
    let replace_route = |id: &str, peers: Vec<Peer>| {
        let mut sessions = state.ssh_sessions.lock();
        Arc::get_mut(sessions.get_mut(id).unwrap()).unwrap().route = peers;
    };
    replace_route(&first, route.clone());
    let preset = save_local(&state, &first, true).await;
    disconnect(&state.ssh_sessions, &first).await;
    let second = profile_login(&state, port, "work").await?;
    for i in 0..route.len() {
        let mut altered = route.clone();
        altered[i].fingerprint = "SHA256:changed".into();
        replace_route(&second, altered);
        assert!(saved::start(&state, &second, &preset, None, Some(&first))
            .await
            .is_err());
        assert!(list(&state).is_empty());
    }
    replace_route(&second, route);
    assert!(saved::restore(&state, &second, &first).await.is_empty());
    assert_eq!(list(&state).len(), 1);
    disconnect(&state.ssh_sessions, &second).await;
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}

#[tokio::test]
async fn remote_auto_port_is_reallocated_once_on_reconnect() -> Result<()> {
    let state = temp_state();
    let (port, mut status) = reverse_server().await?;
    let first = profile_login(&state, port, "work").await?;
    let mut request = config(&first, Mode::Remote);
    request.target_host = "localhost".into();
    request.target_port = 9000;
    let id = open(&state, request, None).await.unwrap();
    status.try_recv().unwrap();
    saved::save(&state, &first, &id, true).unwrap();
    disconnect(&state.ssh_sessions, &first).await;
    let second = profile_login(&state, port, "work").await?;
    let (a, b) = tokio::join!(
        saved::restore(&state, &second, &first),
        saved::restore(&state, &second, &first)
    );
    assert!(a.is_empty() || b.is_empty());
    status.try_recv().unwrap();
    assert!(status.try_recv().is_err());
    let active = list(&state);
    assert_eq!(active.len(), 1);
    assert!(active[0].bind_port > 0);
    assert_eq!(active[0].bind_host, "127.0.0.1");
    assert_eq!(active[0].target_host, "127.0.0.1");
    close(&state, &active[0].id).await.unwrap();
    disconnect(&state.ssh_sessions, &second).await;
    std::fs::remove_dir_all(state.app_dir)?;
    Ok(())
}
