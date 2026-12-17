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
use tokio::io::{AsyncReadExt, AsyncWriteExt};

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
        received.write_all(b"xyz").await?;
        remote.read_exact(&mut data).await?;
        assert_eq!(&data, b"xyz");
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
