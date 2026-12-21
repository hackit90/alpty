//! One reviewed input per ticket. A successful write acknowledges the local
//! transport, never execution on a remote host. Stop can prevent queued work
//! and further partial writes, but cannot recall bytes already handed to the OS.
use crate::{pty, serial, ssh, ui_text, AppState};
use parking_lot::Mutex;
use serde::Deserialize;
use std::{
    collections::{HashMap, VecDeque},
    io::{self, Write},
    time::Duration,
};
use tauri::State;
use tokio::sync::{oneshot, watch};
use uuid::Uuid;

type Outcome = Result<(), String>;
const HISTORY: usize = 4096;
const MAX_PENDING: usize = 64;
const DEADLINE: Duration = Duration::from_secs(30);

fn stopped() -> String {
    ui_text("Macro input stopped.", "Makroeingabe gestoppt.").into()
}
fn closed() -> String {
    ui_text(
        "Terminal closed before the write completed.",
        "Terminal vor Abschluss der Eingabe geschlossen.",
    )
    .into()
}

#[derive(Default)]
pub(crate) struct Tickets(Mutex<Registry>);

#[derive(Default)]
struct Registry {
    pending: HashMap<Uuid, (String, watch::Sender<bool>)>,
    // Cancel may arrive before an async Tauri invocation starts. Keep a
    // bounded replay window for late, duplicate and pre-cancelled tickets.
    recent: VecDeque<Uuid>,
    // PTY process termination is asynchronous. Deny registrations between
    // the close request and removal of the exact backend session id.
    closing: VecDeque<Uuid>,
}

impl Registry {
    fn remember(&mut self, ticket: Uuid) {
        if self.recent.len() == HISTORY {
            self.recent.pop_front();
        }
        self.recent.push_back(ticket);
    }
}

struct Registration<'a> {
    store: &'a Tickets,
    ticket: Uuid,
    stop: watch::Receiver<bool>,
}

impl Drop for Registration<'_> {
    fn drop(&mut self) {
        let mut registry = self.store.0.lock();
        if let Some((_, stop)) = registry.pending.remove(&self.ticket) {
            stop.send_replace(true);
        }
        registry.remember(self.ticket);
    }
}

impl Tickets {
    fn register(&self, id: &str, ticket: Uuid) -> Result<Registration<'_>, String> {
        let mut registry = self.0.lock();
        if Uuid::parse_str(id).is_ok_and(|key| registry.closing.contains(&key)) {
            return Err(closed());
        }
        if registry.recent.contains(&ticket) || registry.pending.contains_key(&ticket) {
            return Err(stopped());
        }
        if registry.pending.len() >= MAX_PENDING
            || registry.pending.values().any(|(session, _)| session == id)
        {
            registry.remember(ticket);
            return Err(ui_text(
                "Another macro input is pending.",
                "Eine Makroeingabe ist noch ausstehend.",
            )
            .into());
        }
        let (signal, stop) = watch::channel(false);
        registry.pending.insert(ticket, (id.into(), signal));
        Ok(Registration {
            store: self,
            ticket,
            stop,
        })
    }

    fn cancel(&self, ticket: Uuid) {
        let mut registry = self.0.lock();
        if let Some((_, signal)) = registry.pending.get(&ticket) {
            signal.send_replace(true);
        } else if !registry.recent.contains(&ticket) {
            registry.remember(ticket);
        }
    }

    pub(crate) fn close(&self, id: &str) {
        let mut registry = self.0.lock();
        if let Ok(key) = Uuid::parse_str(id) {
            if registry.closing.len() == HISTORY {
                registry.closing.pop_front();
            }
            registry.closing.push_back(key);
        }
        for (session, signal) in registry.pending.values() {
            if session == id {
                signal.send_replace(true);
            }
        }
    }
}

// Ordinary keyboard writes keep their existing queue semantics and do not
// allocate an acknowledgement channel.
pub struct Input {
    text: String,
    completion: Option<Completion>,
}
struct Completion {
    stop: watch::Receiver<bool>,
    ack: oneshot::Sender<Outcome>,
}

impl From<String> for Input {
    fn from(text: String) -> Self {
        Self {
            text,
            completion: None,
        }
    }
}
impl From<&str> for Input {
    fn from(text: &str) -> Self {
        text.to_owned().into()
    }
}

impl Input {
    fn tracked(text: String, stop: watch::Receiver<bool>) -> (Self, oneshot::Receiver<Outcome>) {
        let (ack, rx) = oneshot::channel();
        (
            Self {
                text,
                completion: Some(Completion { stop, ack }),
            },
            rx,
        )
    }

    pub(crate) fn write(self, writer: &mut impl Write) -> io::Result<()> {
        let Some(guard) = self.completion else {
            return writer.write_all(self.text.as_bytes());
        };
        // Recheck cancellation between partial writes on a slow device.
        let mut remaining = self.text.as_bytes();
        while !remaining.is_empty() {
            if *guard.stop.borrow() || guard.ack.is_closed() {
                return Ok(());
            }
            // Keep Enter separate. A stop while the preceding text is
            // blocked must not submit that text when the device recovers.
            let chunk = if remaining.len() > 1 && remaining.ends_with(b"\r") {
                &remaining[..remaining.len() - 1]
            } else {
                remaining
            };
            match writer.write(chunk) {
                Ok(0) => {
                    let _ = guard.ack.send(Err(closed()));
                    return Ok(());
                }
                Ok(count) => remaining = &remaining[count..],
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => {
                    let _ = guard.ack.send(Err(e.to_string()));
                    return Ok(());
                }
            }
        }
        let _ = guard.ack.send(Ok(()));
        Ok(())
    }

    pub(crate) async fn telnet(
        self,
        socket: &mut (impl tokio::io::AsyncWrite + Unpin),
        deadline: Duration,
    ) -> io::Result<()> {
        use tokio::io::AsyncWriteExt;
        // UTF-8 keyboard input cannot contain a raw Telnet IAC.
        let lines = self
            .text
            .replace("\r\n", "\n")
            .replace('\r', "\n")
            .replace('\n', "\r\n");
        let send = tokio::time::timeout(deadline, socket.write_all(lines.as_bytes()));
        if let Some(mut guard) = self.completion {
            if *guard.stop.borrow() || guard.ack.is_closed() {
                return Ok(());
            }
            let result = tokio::select! {
                biased;
                _ = guard.stop.changed() => return Ok(()),
                result = send => result
                    .map_err(|e| e.to_string())
                    .and_then(|r| r.map_err(|e| e.to_string())),
            };
            let _ = guard.ack.send(result);
        } else {
            send.await??;
        }
        Ok(())
    }
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Pty,
    Serial,
    Ssh,
}

pub(crate) async fn write(
    state: &AppState,
    id: &str,
    kind: Kind,
    data: String,
    ticket: Uuid,
) -> Outcome {
    let line = data.strip_suffix('\r').unwrap_or(&data);
    if id.len() > 128
        || id.is_empty()
        || data.is_empty()
        || line.len() > 4096
        || !crate::macros::valid_text(line)
    {
        return Err(ui_text("Invalid macro input.", "Ungültige Makroeingabe.").into());
    }
    let mut pending = state.macro_writes.register(id, ticket)?;
    let stop = pending.stop.clone();
    let send = async move {
        if *stop.borrow() {
            return Err(stopped());
        }
        if matches!(kind, Kind::Ssh) {
            return ssh::write_macro(state, id, data).await;
        }
        let (input, ack) = Input::tracked(data, stop);
        match kind {
            Kind::Pty => pty::enqueue(id, input, &state.pty_sessions)?,
            Kind::Serial => serial::enqueue(state, id, input)?,
            Kind::Ssh => unreachable!(),
        }
        ack.await.map_err(|_| closed())?
    };
    tokio::select! {
        biased;
        _ = pending.stop.changed() => Err(stopped()),
        _ = tokio::time::sleep(DEADLINE) => Err(ui_text(
            "Macro input timed out. Check the terminal before retrying.",
            "Zeitüberschreitung bei Makroeingabe. Prüfe vor dem erneuten Versuch das Terminal.",
        ).into()),
        result = send => result,
    }
}

#[tauri::command]
pub(crate) async fn macro_write(
    state: State<'_, AppState>,
    id: String,
    kind: Kind,
    data: String,
    ticket: Uuid,
) -> Outcome {
    write(&state, &id, kind, data, ticket).await
}

#[tauri::command]
pub(crate) fn macro_cancel(state: State<'_, AppState>, ticket: Uuid) {
    state.macro_writes.cancel(ticket);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::telnet;
    use tokio::io::AsyncReadExt;

    fn state() -> AppState {
        AppState::new(std::env::temp_dir().join(Uuid::new_v4().to_string()))
    }

    #[test]
    fn early_cancel_duplicate_and_disconnect_are_scoped_and_bounded() {
        let tickets = Tickets::default();
        let id = Uuid::new_v4();
        tickets.cancel(id);
        assert!(tickets.register("first", id).is_err());
        let active = Uuid::new_v4();
        let a = tickets.register("first", active).unwrap();
        assert!(tickets.register("second", active).is_err());
        assert!(tickets.register("first", Uuid::new_v4()).is_err());
        let b = tickets.register("second", Uuid::new_v4()).unwrap();
        tickets.close("first");
        assert!(*a.stop.borrow() && !*b.stop.borrow());
        drop(a);
        assert!(tickets.register("first", active).is_err());
        drop(b);
        let closing = Uuid::new_v4().to_string();
        tickets.close(&closing);
        assert!(tickets.register(&closing, Uuid::new_v4()).is_err());
        for _ in 0..HISTORY + 10 {
            tickets.cancel(Uuid::new_v4());
        }
        let registry = tickets.0.lock();
        assert_eq!(registry.recent.len(), HISTORY);
        assert!(registry.pending.is_empty());
    }

    #[tokio::test]
    async fn stalled_queue_cancel_discards_pending_input_without_closing_worker() {
        let app = state();
        let (tx, mut rx) = tokio::sync::mpsc::channel(1);
        app.pty_sessions
            .lock()
            .insert("tty".into(), pty::PtySession::Telnet(tx));
        let ticket = Uuid::new_v4();
        let first = write(&app, "tty", Kind::Pty, "queued\r".into(), ticket);
        tokio::pin!(first);
        let Some(telnet::Input::Text(input)) = tokio::select!(
            _ = &mut first => panic!("queue admission is not write acknowledgement"),
            input = rx.recv() => input,
        ) else {
            panic!()
        };
        // The worker is blocked and cannot acknowledge yet.
        assert!(
            write(&app, "tty", Kind::Pty, "later".into(), Uuid::new_v4())
                .await
                .is_err()
        );
        app.macro_writes.cancel(ticket);
        assert_eq!(first.await.unwrap_err(), stopped());
        let (mut local, mut peer) = tokio::io::duplex(32);
        input.telnet(&mut local, DEADLINE).await.unwrap();
        pty::pty_write_impl("tty", "ok\r", &app.pty_sessions).unwrap();
        let Some(telnet::Input::Text(key)) = rx.recv().await else {
            panic!()
        };
        key.telnet(&mut local, DEADLINE).await.unwrap();
        drop(local);
        let mut received = Vec::new();
        peer.read_to_end(&mut received).await.unwrap();
        assert_eq!(received, b"ok\r\n");
    }

    #[test]
    fn stop_during_blocked_write_does_not_submit_enter() {
        struct Stalled {
            cancel: watch::Sender<bool>,
            bytes: Vec<u8>,
        }
        impl Write for Stalled {
            fn write(&mut self, data: &[u8]) -> io::Result<usize> {
                self.bytes.extend_from_slice(data);
                self.cancel.send_replace(true);
                Ok(data.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let (cancel, stop) = watch::channel(false);
        let (input, mut ack) = Input::tracked("reviewed\r".into(), stop);
        let mut output = Stalled {
            cancel,
            bytes: vec![],
        };
        input.write(&mut output).unwrap();
        assert_eq!(output.bytes, b"reviewed");
        assert!(ack.try_recv().is_err());
        Input::from("typed").write(&mut output).unwrap();
        assert_eq!(output.bytes, b"reviewedtyped");
    }

    #[tokio::test]
    async fn blocking_worker_only_acknowledges_complete_writes() {
        let (cancel, stop) = watch::channel(false);
        let (input, mut ack) = Input::tracked("written\r".into(), stop.clone());
        let mut output = Vec::new();
        assert!(matches!(
            ack.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
        input.write(&mut output).unwrap();
        ack.await.unwrap().unwrap();
        assert_eq!(output, b"written\r");
        let (failed, ack) = Input::tracked("too long".into(), stop.clone());
        let mut short = [0u8; 2];
        failed.write(&mut short.as_mut_slice()).unwrap();
        assert!(ack.await.unwrap().is_err());
        let (queued, ack) = Input::tracked("not sent".into(), stop);
        cancel.send_replace(true);
        queued.write(&mut output).unwrap();
        assert!(ack.await.is_err());
        assert_eq!(output, b"written\r");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn independent_pty_tickets_reach_only_the_two_addressed_shells() {
        let app = state();
        let spawn = || {
            let (observer, events) = pty::test_channel();
            let mut command = portable_pty::CommandBuilder::new("/bin/sh");
            command.args([
                "-c",
                r#"IFS= read -r first; IFS= read -r second; printf '<%s|%s>' "$first" "$second""#,
            ]);
            let id = pty::spawn_command(
                command,
                pty::dimensions(80, 24),
                observer,
                app.pty_sessions.clone(),
            )
            .unwrap();
            (id, events)
        };
        let shells = [spawn(), spawn(), spawn()];
        for line in ["Grüsse", "done"] {
            let send = |n: usize, value: &str| {
                write(
                    &app,
                    &shells[n].0,
                    Kind::Pty,
                    format!("{value}\r"),
                    Uuid::new_v4(),
                )
            };
            tokio::try_join!(send(0, line), send(2, line)).unwrap();
            // Give the unselected shell its own input so we can prove what
            // its process actually read without relying on a quiet interval.
            send(1, "other").await.unwrap();
        }
        for (i, (id, events)) in shells.into_iter().enumerate() {
            let mut output = String::new();
            loop {
                match events.recv_timeout(Duration::from_secs(5)).unwrap() {
                    pty::PtyEvent::Data { data } => output.push_str(&data),
                    pty::PtyEvent::Exit { code } => {
                        assert_eq!(code, 0);
                        break;
                    }
                    pty::PtyEvent::Error { message } => panic!("{message}"),
                }
            }
            pty::pty_kill_impl(&id, &app.pty_sessions).unwrap();
            let expected = if i == 1 {
                "<other|other>"
            } else {
                "<Grüsse|done>"
            };
            assert!(output.contains(expected), "{output:?}");
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn real_pty_accepts_one_reviewed_line_and_does_not_replay_it() {
        let app = state();
        let (observer, events) = pty::test_channel();
        let id = pty::spawn_command(
            portable_pty::CommandBuilder::new("/bin/cat"),
            pty::dimensions(80, 24),
            observer,
            app.pty_sessions.clone(),
        )
        .unwrap();
        let ticket = Uuid::new_v4();
        write(&app, &id, Kind::Pty, "reviewed\r".into(), ticket)
            .await
            .unwrap();
        assert!(write(&app, &id, Kind::Pty, "reviewed\r".into(), ticket)
            .await
            .is_err());
        assert!(write(&app, &id, Kind::Pty, "a\nb".into(), Uuid::new_v4())
            .await
            .is_err());
        let mut output = String::new();
        while let Ok(pty::PtyEvent::Data { data }) = events.recv_timeout(Duration::from_secs(3)) {
            output.push_str(&data);
            if output.contains("reviewed") {
                break;
            }
        }
        pty::pty_kill_impl(&id, &app.pty_sessions).unwrap();
        assert!(output.contains("reviewed"));
    }
}
