//! Interactive plain-text Telnet. No shell, credentials or environment
//! forwarding. Negotiate terminal type, window size, suppression of go-ahead
//! and server-side echo. Unknown subnegotiations take constant memory.

use crate::pty::{output, PtyEvent, PtySession, Sessions, Utf8Stream};
use portable_pty::PtySize;
use std::{io, sync::Arc, time::Duration};
use tauri::ipc::Channel;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    sync::mpsc,
    time::timeout,
};

const IAC: u8 = 255;
const DONT: u8 = 254;
const DO: u8 = 253;
const WONT: u8 = 252;
const WILL: u8 = 251;
const SB: u8 = 250;
const SE: u8 = 240;
const ECHO: u8 = 1;
const SGA: u8 = 3;
const TTYPE: u8 = 24;
const NAWS: u8 = 31;
const DEADLINE: Duration = Duration::from_secs(12);

pub enum Input {
    Text(String),
    Resize(PtySize),
}

#[derive(Clone, Copy, Default)]
enum State {
    #[default]
    Data,
    Command,
    Option(u8),
    Sub,
    SubCommand,
}

struct Parser {
    state: State,
    size: PtySize,
    local: [bool; 256],
    peer: [bool; 256],
    sub: [u8; 2],
    sub_len: usize,
}

impl Parser {
    fn new(size: PtySize) -> Self {
        Self {
            state: State::Data,
            size,
            local: [false; 256],
            peer: [false; 256],
            sub: [0; 2],
            sub_len: 0,
        }
    }

    fn resize(&mut self, size: PtySize, reply: &mut Vec<u8>) {
        self.size = size;
        if self.local[NAWS as usize] {
            reply.extend([IAC, SB, NAWS]);
            for byte in size
                .cols
                .to_be_bytes()
                .into_iter()
                .chain(size.rows.to_be_bytes())
            {
                reply.push(byte);
                if byte == IAC {
                    reply.push(IAC);
                }
            }
            reply.extend([IAC, SE]);
        }
    }

    fn negotiate(&mut self, action: u8, option: u8, reply: &mut Vec<u8>) {
        let i = option as usize;
        match action {
            DO if !matches!(option, NAWS | TTYPE | SGA) => reply.extend([IAC, WONT, option]),
            WILL if !matches!(option, ECHO | SGA) => reply.extend([IAC, DONT, option]),
            DO if !self.local[i] => {
                self.local[i] = true;
                reply.extend([IAC, WILL, option]);
                if option == NAWS {
                    self.resize(self.size, reply);
                }
            }
            DONT if self.local[i] => {
                self.local[i] = false;
                reply.extend([IAC, WONT, option]);
            }
            WILL if !self.peer[i] => {
                self.peer[i] = true;
                reply.extend([IAC, DO, option]);
            }
            WONT if self.peer[i] => {
                self.peer[i] = false;
                reply.extend([IAC, DONT, option]);
            }
            _ => {}
        }
    }

    fn decode(&mut self, bytes: &[u8], reply: &mut Vec<u8>) -> Vec<u8> {
        use State::*;
        let mut screen = Vec::with_capacity(bytes.len());
        for &byte in bytes {
            self.state = match (self.state, byte) {
                (Data, IAC) => Command,
                (Data, _) | (Command, IAC) => {
                    screen.push(byte);
                    Data
                }
                (Command, WILL | WONT | DO | DONT) => Option(byte),
                (Command, SB) => {
                    self.sub_len = 0;
                    Sub
                }
                (Command, _) => Data,
                (Option(action), _) => {
                    self.negotiate(action, byte, reply);
                    Data
                }
                (Sub, IAC) => SubCommand,
                (SubCommand, SE) => {
                    if self.sub_len == 2 && self.sub == [TTYPE, 1] && self.local[TTYPE as usize] {
                        reply.extend([IAC, SB, TTYPE, 0]);
                        reply.extend_from_slice(b"XTERM-256COLOR");
                        reply.extend([IAC, SE]);
                    }
                    Data
                }
                (Sub | SubCommand, _) => {
                    if let Some(slot) = self.sub.get_mut(self.sub_len) {
                        *slot = byte;
                    }
                    self.sub_len = self.sub_len.saturating_add(1);
                    Sub
                }
            };
        }
        screen
    }
}

pub(crate) async fn connect(
    host: &str,
    port: u16,
    size: PtySize,
    events: Channel<PtyEvent>,
    sessions: Arc<Sessions>,
) -> Result<String, String> {
    let socket = timeout(DEADLINE, TcpStream::connect((host, port)))
        .await
        .map_err(|_| "Zeitüberschreitung beim Verbindungsaufbau")?
        .map_err(|e| e.to_string())?;
    let _ = socket.set_nodelay(true);
    let id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = mpsc::channel(512);
    sessions.lock().insert(id.clone(), PtySession::Telnet(tx));
    let key = id.clone();
    let sessions = Arc::downgrade(&sessions);
    tokio::spawn(async move {
        let result = stream(socket, size, &events, rx).await;
        if let Some(all) = sessions.upgrade() {
            all.lock().remove(&key);
        }
        let code = i32::from(result.is_err());
        if let Err(error) = result {
            let _ = events.send(PtyEvent::Error {
                message: error.to_string(),
            });
        }
        let _ = events.send(PtyEvent::Exit { code });
    });
    Ok(id)
}

async fn stream(
    mut socket: TcpStream,
    size: PtySize,
    events: &Channel<PtyEvent>,
    mut keys: mpsc::Receiver<Input>,
) -> io::Result<()> {
    let mut parser = Parser::new(size);
    let mut utf8 = Utf8Stream::default();
    let mut buf = [0; 8192];
    let mut reply = Vec::new();
    loop {
        reply.clear();
        tokio::select! {
            received = socket.read(&mut buf) => {
                let n = received?;
                if n == 0 { break; }
                let screen = parser.decode(&buf[..n], &mut reply);
                if !output(events, utf8.push(&screen)) { break; }
            }
            input = keys.recv() => match input {
                None => break,
                Some(Input::Text(s)) => {
                    // Keyboard input is UTF-8, so it cannot contain a raw IAC.
                    let lines = s.replace("\r\n", "\n").replace('\r', "\n").replace('\n', "\r\n");
                    reply.extend_from_slice(lines.as_bytes());
                }
                Some(Input::Resize(size)) => parser.resize(size, &mut reply),
            }
        }
        if !reply.is_empty() {
            timeout(DEADLINE, socket.write_all(&reply)).await??;
        }
    }
    output(events, utf8.finish());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pty::{dimensions, pty_write_impl, test_channel};
    #[test]
    fn fragmented_options_resize_and_subnegotiation() {
        let mut parser = Parser::new(dimensions(255, 24));
        let mut reply = Vec::new();
        let bytes = [
            IAC, DO, NAWS, IAC, DO, NAWS, IAC, WILL, ECHO, IAC, DO, 99, b'x', IAC, IAC,
        ];
        let data: Vec<u8> = bytes
            .iter()
            .flat_map(|b| parser.decode(&[*b], &mut reply))
            .collect();
        assert_eq!(data, [b'x', IAC]);
        assert_eq!(
            reply,
            [
                IAC, WILL, NAWS, IAC, SB, NAWS, 0, IAC, IAC, 0, 24, IAC, SE, IAC, DO, ECHO, IAC,
                WONT, 99
            ]
        );
        reply.clear();
        parser.decode(&[IAC, DO, TTYPE, IAC, SB, TTYPE, 1, IAC, SE], &mut reply);
        assert!(reply.windows(5).any(|s| s == b"XTERM"));
    }

    #[tokio::test]
    async fn loopback_traffic_and_eof() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let sessions = Arc::new(Sessions::default());
        let (tx, rx) = test_channel();
        let id = connect(
            "127.0.0.1",
            listener.local_addr().unwrap().port(),
            dimensions(80, 24),
            tx,
            sessions.clone(),
        )
        .await
        .unwrap();
        let (mut peer, _) = listener.accept().await.unwrap();
        peer.write_all(b"welcome").await.unwrap();
        pty_write_impl(&id, "abc\r", &sessions).unwrap();
        let mut input = [0; 5];
        timeout(Duration::from_secs(3), peer.read_exact(&mut input))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(&input, b"abc\r\n");
        drop(peer);
        timeout(Duration::from_secs(3), async {
            while !sessions.lock().is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert!(matches!(rx.try_recv(), Ok(PtyEvent::Data { data }) if data == "welcome"));
        assert!(matches!(rx.try_recv(), Ok(PtyEvent::Exit { code: 0 })));
    }
}
