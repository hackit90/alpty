//! X11 forwarding for the isolated display in an SSH tab (RFC 4254 §6.3.1).
//! No listener, host display or ~/.Xauthority access. Each SSH transport has
//! its own short-lived cookie. Only verified streams reach the webview.

use std::{
    collections::HashMap,
    sync::{Arc, LazyLock},
    time::Duration,
};

use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use parking_lot::Mutex;
use russh::client;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::{mpsc, watch, Semaphore},
    time::{sleep_until, timeout, Instant},
};
use uuid::Uuid;
use zeroize::Zeroizing;

const PROTOCOL: &[u8] = b"MIT-MAGIC-COOKIE-1";
const CHUNK: usize = 32 * 1024;
const DEADLINE: Duration = Duration::from_secs(15);
const MAX_CLIENTS: usize = 16;

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum XEvent {
    Data { id: Uuid, data: String },
    Close { id: Uuid },
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Reply {
    Data { data: String },
    Ack,
    Close,
}

// Each ID is an unguessable, single-use capability sent to precisely one
// display. Entries exist only for the lifetime of verified SSH X11 streams.
static CLIENTS: LazyLock<Mutex<HashMap<Uuid, mpsc::Sender<Reply>>>> = LazyLock::new(Mutex::default);

#[tauri::command]
pub async fn x11_send(id: Uuid, message: Reply) -> Result<(), String> {
    if matches!(&message, Reply::Data { data } if data.len() > CHUNK.div_ceil(3) * 4) {
        return Err("X11 packet too large".into());
    }
    let sender = CLIENTS.lock().get(&id).cloned();
    if let Some(sender) = sender {
        sender
            .send(message)
            .await
            .map_err(|_| "X11 client closed")?;
    }
    Ok(())
}

pub struct XServer {
    events: Channel<XEvent>,
    secret: Zeroizing<[u8; 16]>,
    cookie: Zeroizing<String>,
    capacity: Arc<Semaphore>,
    lifetime: watch::Sender<()>,
}

impl XServer {
    pub fn new(events: Channel<XEvent>) -> Result<Arc<Self>> {
        let mut secret = Zeroizing::new([0; 16]);
        getrandom::fill(&mut *secret)
            .map_err(|_| anyhow::anyhow!("X11: random source unavailable"))?;
        Ok(Arc::new(Self {
            events,
            cookie: Zeroizing::new(hex::encode(&secret[..])),
            secret,
            capacity: Arc::new(Semaphore::new(MAX_CLIENTS)),
            lifetime: watch::channel(()).0,
        }))
    }

    pub fn cookie(&self) -> &str {
        &self.cookie
    }

    pub fn accept(&self, channel: russh::Channel<client::Msg>, reply: client::ChannelOpenHandle) {
        let Ok(permit) = self.capacity.clone().try_acquire_owned() else {
            // russh rejects unopened channels when the reply handle drops.
            return;
        };
        let secret = self.secret.clone();
        let events = self.events.clone();
        let mut lifetime = self.lifetime.subscribe();
        // Never block russh's event loop waiting for data from the same transport.
        tokio::spawn(async move {
            let _permit = permit;
            reply.accept().await;
            let mut stream = channel.into_stream();
            let Ok(Ok(setup)) = timeout(DEADLINE, authenticate(&mut stream, &secret)).await else {
                return;
            };
            drop(secret);
            let id = Uuid::new_v4();
            let (sender, receiver) = mpsc::channel(4);
            CLIENTS.lock().insert(id, sender);
            tokio::select! {
                _ = lifetime.changed() => {},
                _ = relay(stream, setup, receiver, |data| {
                    Ok(events.send(XEvent::Data { id, data: STANDARD.encode(data) })?)
                }) => {},
            }
            CLIENTS.lock().remove(&id);
            let _ = events.send(XEvent::Close { id });
        });
    }
}

// The only permitted setup is X11.0 + MIT-MAGIC-COOKIE-1 + 16-byte cookie.
// Read the fixed lengths, including the two protocol padding bytes, without
// allocating based on client input. Forward an anonymous header exclusively
// inside the private VM. The cookie never crosses the webview boundary.
async fn authenticate(
    reader: &mut (impl AsyncRead + Unpin),
    secret: &[u8; 16],
) -> Result<[u8; 12]> {
    let mut header = [0; 12];
    reader.read_exact(&mut header).await?;
    let read_u16 = match header[0] {
        b'l' => u16::from_le_bytes,
        b'B' => u16::from_be_bytes,
        _ => anyhow::bail!("Invalid X11 byte order"),
    };
    ensure!(
        read_u16([header[2], header[3]]) == 11
            && read_u16([header[4], header[5]]) == 0
            && read_u16([header[6], header[7]]) == PROTOCOL.len() as u16
            && read_u16([header[8], header[9]]) == 16,
        "Unexpected X11 setup"
    );
    let mut auth = Zeroizing::new([0; 36]);
    reader.read_exact(&mut *auth).await?;
    ensure!(
        &auth[..PROTOCOL.len()] == PROTOCOL,
        "Unsupported X11 authentication"
    );
    let difference = auth[20..]
        .iter()
        .zip(secret)
        .fold(0u8, |diff, (a, b)| diff | (a ^ b));
    ensure!(difference == 0, "X11 authentication failed");
    header[1] = 0;
    header[6..].fill(0);
    Ok(header)
}

// One outstanding webview event per X client. Backpressure then propagates
// through russh's channel window, even when a tab is hidden or unmounted.
async fn relay(
    mut stream: impl AsyncRead + AsyncWrite + Unpin,
    setup: [u8; 12],
    mut replies: mpsc::Receiver<Reply>,
    send: impl Fn(&[u8]) -> Result<()>,
) -> Result<()> {
    send(&setup)?;
    let mut deadline = Instant::now() + DEADLINE;
    let mut waiting = true;
    let mut buffer = vec![0; CHUNK];
    loop {
        tokio::select! {
            _ = sleep_until(deadline), if waiting => return Ok(()),
            reply = replies.recv() => match reply {
                Some(Reply::Ack) => waiting = false,
                Some(Reply::Data { data }) => {
                    let bytes = STANDARD.decode(data).context("Invalid X11 frame")?;
                    ensure!(bytes.len() <= CHUNK, "X11 packet too large");
                    timeout(DEADLINE, stream.write_all(&bytes)).await??;
                }
                Some(Reply::Close) | None => return Ok(()),
            },
            read = stream.read(&mut buffer), if !waiting => {
                let len = read?;
                if len == 0 { return Ok(()); }
                send(&buffer[..len])?;
                deadline = Instant::now() + DEADLINE;
                waiting = true;
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(order: u8) -> Vec<u8> {
        let mut data = vec![order, 0];
        for field in [11u16, 0, 18, 16, 0] {
            data.extend(if order == b'l' {
                field.to_le_bytes()
            } else {
                field.to_be_bytes()
            });
        }
        data.extend(PROTOCOL);
        data.extend([0, 0]);
        data.extend([42; 16]);
        data
    }

    #[tokio::test]
    async fn strips_cookie_and_preserves_endianness_and_following_requests() {
        for &order in b"lB" {
            let mut bytes = request(order);
            bytes.extend([43, 0, 1, 0]);
            let mut input = bytes.as_slice();
            let setup = authenticate(&mut input, &[42; 16]).await.unwrap();
            assert_eq!(&setup[..6], &bytes[..6]);
            assert_eq!(setup[6..], [0; 6]);
            assert_eq!(input, &[43, 0, 1, 0]);
        }
    }

    #[tokio::test]
    async fn denies_missing_or_different_cookie_protocol_or_corrupt_header() {
        for offset in [0, 2, 4, 6, 8, 12, 32, 47] {
            let mut packet = request(b'l');
            packet[offset] ^= 0xff;
            assert!(authenticate(&mut packet.as_slice(), &[42; 16])
                .await
                .is_err());
        }
        assert!(authenticate(&mut &request(b'l')[..47], &[42; 16])
            .await
            .is_err());
        assert!(authenticate(&mut request(b'B').as_slice(), &[41; 16])
            .await
            .is_err());
    }

    #[tokio::test]
    async fn duplex_relay_preserves_bytes_and_waits_for_each_ack() {
        let (server, mut client) = tokio::io::duplex(1024);
        let (sender, receiver) = mpsc::channel(4);
        let (tx, mut rx) = mpsc::channel(4);
        let task = tokio::spawn(relay(server, [0; 12], receiver, move |data| {
            Ok(tx.try_send(data.to_vec())?)
        }));
        client.write_all(&[43, 0, 1, 0]).await.unwrap();
        assert_eq!(rx.recv().await.unwrap(), [0; 12]);
        sender
            .send(Reply::Data {
                data: STANDARD.encode([0xff, 0, 42]),
            })
            .await
            .unwrap();
        let mut reply = [0; 3];
        client.read_exact(&mut reply).await.unwrap();
        assert_eq!(reply, [0xff, 0, 42]);
        assert!(rx.try_recv().is_err());
        sender.send(Reply::Ack).await.unwrap();
        assert_eq!(rx.recv().await.unwrap(), [43, 0, 1, 0]);
        sender.send(Reply::Close).await.unwrap();
        task.await.unwrap().unwrap();
    }
}
