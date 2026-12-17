//! Embedded RDP. Each connection owns its transport, keyboard state and image.
//! The webview receives bounded RGBA frames, status events and explicitly requested text.
mod screen;
#[cfg(test)]
mod tests;
mod tools;
mod transport;

use crate::{remote::host_name, ui_text};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
    time::Duration,
};
use tauri::{
    ipc::{Channel, Response},
    State,
};
use tokio::sync::{mpsc, oneshot};
use zeroize::Zeroizing;

const SESSION_LIMIT: usize = 8;
const RECONNECT_SECONDS: [u64; 3] = [2, 4, 8];

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Event {
    Certificate {
        fingerprint: String,
        reason: String,
    },
    Ready {
        width: u16,
        height: u16,
    },
    Tools {
        epoch: String,
        clipboard: bool,
        text: bool,
        resize: bool,
        offered: bool,
        reading: bool,
    },
    Clipboard {
        epoch: String,
        status: tools::Status,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        request: Option<u32>,
    },
    Reconnecting {
        attempt: usize,
        seconds: u64,
    },
    Closed {
        message: &'static str,
        retryable: bool,
    },
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Input {
    Move {
        x: u16,
        y: u16,
    },
    Button {
        button: u8,
        down: bool,
    },
    Wheel {
        delta: i16,
        horizontal: bool,
    },
    Key {
        scancode: u16,
        down: bool,
    },
    Text {
        text: String,
    },
    Release,
    Tool {
        epoch: String,
        action: tools::Action,
    },
}

struct Endpoint {
    host: String,
    port: u16,
    username: String,
    password: Zeroizing<String>,
    vault: Option<(Arc<crate::vault::VaultSlot>, String)>,
    auto_reconnect: bool,
    keyboard_layout: u32,
    width: u16,
    height: u16,
}

// Never forward protocol error chains to the renderer. Some include server
// supplied text, names, or authentication state.
#[derive(Debug)]
struct Failure {
    message: &'static str,
    retryable: bool,
}

impl Failure {
    fn stop(message: &'static str) -> Self {
        Self {
            message,
            retryable: false,
        }
    }

    fn network() -> Self {
        Self {
            message: ui_text(
                "RDP server unreachable or connection lost.",
                "RDP-Server nicht erreichbar oder Verbindung unterbrochen.",
            ),
            retryable: true,
        }
    }

    fn closed() -> Self {
        Self::stop(ui_text("RDP session ended.", "RDP-Sitzung beendet."))
    }
}

type Registry = Mutex<HashMap<String, Handle>>;

#[derive(Default, Clone)]
pub struct Sessions(Arc<Registry>);

// Revocation cannot wait behind pointer motion, keyboard data or a queued offer.
type Revoke = (String, oneshot::Sender<()>);

struct Handle {
    token: Arc<()>,
    // Dropping this sender interrupts even DNS, TLS and pending trust dialogs.
    _cancel: oneshot::Sender<()>,
    trust: Option<(String, oneshot::Sender<()>)>,
    input: mpsc::Sender<Vec<Input>>,
    revoke: mpsc::Sender<Revoke>,
    ack: mpsc::Sender<()>,
}

struct Client {
    sessions: Weak<Registry>,
    id: String,
    token: Arc<()>,
    events: Channel<Event>,
    frames: Channel<Response>,
    input: mpsc::Receiver<Vec<Input>>,
    revoke: mpsc::Receiver<Revoke>,
    ack: mpsc::Receiver<()>,
}

impl Client {
    fn unregister(&self) -> bool {
        self.sessions.upgrade().is_some_and(|sessions| {
            let mut sessions = sessions.lock();
            if sessions
                .get(&self.id)
                .is_some_and(|entry| Arc::ptr_eq(&entry.token, &self.token))
            {
                sessions.remove(&self.id);
                true
            } else {
                false
            }
        })
    }

    async fn request_trust(&self, fingerprint: String, reason: String) -> Result<(), Failure> {
        let (tx, rx) = oneshot::channel();
        {
            let sessions = self.sessions.upgrade().ok_or_else(Failure::closed)?;
            let mut sessions = sessions.lock();
            let entry = sessions
                .get_mut(&self.id)
                .filter(|entry| Arc::ptr_eq(&entry.token, &self.token))
                .ok_or_else(Failure::closed)?;
            entry.trust = Some((fingerprint.clone(), tx));
        }
        self.events
            .send(Event::Certificate {
                fingerprint,
                reason,
            })
            .map_err(|_| Failure::closed())?;
        tokio::time::timeout(Duration::from_secs(120), rx)
            .await
            .map_err(|_| {
                Failure::stop(ui_text(
                    "Certificate confirmation timed out.",
                    "Zeit für die Zertifikatsbestätigung abgelaufen.",
                ))
            })?
            .map_err(|_| Failure::closed())
    }

    async fn run(&mut self, mut endpoint: Endpoint) -> Result<(), Failure> {
        let mut peer = None;
        let mut delays = RECONNECT_SECONDS.into_iter().enumerate();
        loop {
            let failure = match transport::connect(self, &mut endpoint, peer.as_deref()).await {
                Ok((stream, connection, digest)) => {
                    peer = Some(digest);
                    // Input from a previous desktop must never be replayed.
                    while self.input.try_recv().is_ok() {}
                    let _ = self.ack.try_recv();
                    match screen::run(self, stream, connection).await {
                        Ok(()) => return Ok(()),
                        Err(error) => error,
                    }
                }
                Err(error) => error,
            };
            // Only transient network errors after a successful NLA session.
            // Never retry failed credentials, protocol errors or redirects.
            if !endpoint.auto_reconnect || peer.is_none() || !failure.retryable {
                return Err(failure);
            }
            let Some((index, seconds)) = delays.next() else {
                return Err(failure);
            };
            self.events
                .send(Event::Reconnecting {
                    attempt: index + 1,
                    seconds,
                })
                .map_err(|_| Failure::closed())?;
            tokio::time::sleep(Duration::from_secs(seconds)).await;
        }
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        if self.unregister() {
            let _ = self.events.send(Event::Closed {
                message: ui_text("RDP client stopped.", "RDP-Client beendet."),
                retryable: false,
            });
        }
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn rdp_open(
    app: State<'_, crate::AppState>,
    state: State<'_, Sessions>,
    id: String,
    host: String,
    port: u16,
    username: String,
    password: Option<String>,
    vault_id: Option<String>,
    auto_reconnect: Option<bool>,
    keyboard_layout: Option<u32>,
    width: u16,
    height: u16,
    on_event: Channel<Event>,
    on_frame: Channel<Response>,
) -> Result<(), String> {
    if password.is_some() == vault_id.is_some() {
        return Err(ui_text(
            "Choose a single RDP password source.",
            "Wähle eine einzelne RDP-Passwortquelle.",
        )
        .into());
    }
    let password = Zeroizing::new(password.unwrap_or_default());
    let host = host_name(host.trim(), port)
        .map_err(|_| ui_text("Invalid RDP address.", "Ungültige RDP-Adresse."))?
        .to_owned();
    let username = username.trim().to_owned();
    let keyboard_layout = keyboard_layout.unwrap_or(0);
    if !matches!(
        keyboard_layout,
        0 | 0x0807 | 0x100c | 0x0407 | 0x0409 | 0x0809
    ) || id.is_empty()
        || id.len() > 128
        || username.is_empty()
        || username.len() > 256
        || username.chars().any(char::is_control)
        || username.starts_with('\\')
        || username.ends_with('\\')
        || (vault_id.is_none() && password.is_empty())
        || password.len() > 4096
        || password.contains('\0')
    {
        return Err(ui_text(
            "Invalid RDP session or credentials.",
            "Ungültige RDP-Sitzung oder Anmeldedaten.",
        )
        .into());
    }
    let endpoint = Endpoint {
        host,
        port,
        username,
        password,
        vault: vault_id.map(|id| (app.vault.clone(), id)),
        auto_reconnect: auto_reconnect.unwrap_or(false),
        keyboard_layout,
        width: width.clamp(800, 2560) & !3,
        height: height.clamp(600, 1600),
    };
    let (cancel, closed) = oneshot::channel();
    let (input, input_rx) = mpsc::channel(128);
    let (revoke, revoke_rx) = mpsc::channel(1);
    let (ack, ack_rx) = mpsc::channel(1);
    let token = Arc::new(());
    {
        let mut sessions = state.0.lock();
        if sessions.len() >= SESSION_LIMIT || sessions.contains_key(&id) {
            return Err(ui_text(
                "RDP session already exists or session limit reached.",
                "RDP-Sitzung existiert bereits oder Sitzungslimit erreicht.",
            )
            .into());
        }
        sessions.insert(
            id.clone(),
            Handle {
                token: token.clone(),
                _cancel: cancel,
                trust: None,
                input,
                revoke,
                ack,
            },
        );
    }
    let mut client = Client {
        sessions: Arc::downgrade(&state.0),
        id,
        token,
        events: on_event,
        frames: on_frame,
        input: input_rx,
        revoke: revoke_rx,
        ack: ack_rx,
    };
    tauri::async_runtime::spawn(async move {
        let result = tokio::select! {
            biased;
            _ = closed => return,
            result = Box::pin(client.run(endpoint)) => result,
        };
        if client.unregister() {
            let Failure { message, retryable } = result.err().unwrap_or_else(Failure::closed);
            let _ = client.events.send(Event::Closed { message, retryable });
        }
    });
    Ok(())
}

#[tauri::command]
pub fn rdp_close(state: State<'_, Sessions>, id: String) {
    state.0.lock().remove(&id);
}

#[tauri::command]
pub fn rdp_trust(
    state: State<'_, Sessions>,
    id: String,
    fingerprint: String,
) -> Result<(), String> {
    approve(&state, &id, &fingerprint)
}

fn approve(state: &Sessions, id: &str, fingerprint: &str) -> Result<(), String> {
    let mut sessions = state.0.lock();
    let pending = sessions.get_mut(id).and_then(|entry| entry.trust.take());
    match pending {
        Some((expected, tx)) if expected == fingerprint => {
            tx.send(()).map_err(|_| Failure::closed().message.into())
        }
        _ => Err(ui_text(
            "RDP certificate confirmation is no longer valid.",
            "RDP-Zertifikatsbestätigung ist nicht mehr gültig.",
        )
        .into()),
    }
}

#[tauri::command]
pub fn rdp_ack(state: State<'_, Sessions>, id: String) {
    if let Some(handle) = state.0.lock().get(&id) {
        let _ = handle.ack.try_send(());
    }
}

fn valid_batch(events: &[Input]) -> bool {
    events.len() <= 64
        && events.iter().all(|event| match event {
            Input::Key { scancode, .. } => matches!(scancode, 1..=0x7f | 0xe001..=0xe07f),
            Input::Tool { epoch, action } => {
                events.len() == 1 && epoch.len() == 36 && action.valid()
            }
            Input::Button { button, .. } => *button <= 4,
            Input::Wheel { delta, .. } => (-255..=255).contains(delta),
            Input::Text { text } => text.len() <= 256 && text.chars().count() <= 64,
            _ => true,
        })
}

#[tauri::command]
pub async fn rdp_input(
    state: State<'_, Sessions>,
    id: String,
    events: Vec<Input>,
) -> Result<(), String> {
    dispatch(&state, &id, events).await
}

async fn dispatch(state: &Sessions, id: &str, events: Vec<Input>) -> Result<(), String> {
    if !valid_batch(&events) {
        return Err(ui_text("Invalid RDP input.", "Ungültige RDP-Eingabe.").into());
    }
    let unavailable = || {
        ui_text(
            "RDP input queue unavailable.",
            "RDP-Eingabe momentan nicht verfügbar.",
        )
        .to_owned()
    };
    let confirmed = {
        let sessions = state.0.lock();
        let handle = sessions.get(id).ok_or_else(|| Failure::closed().message)?;
        if let [Input::Tool {
            epoch,
            action: tools::Action::Clear,
        }] = events.as_slice()
        {
            let (ack, confirmed) = oneshot::channel();
            handle
                .revoke
                .try_send((epoch.clone(), ack))
                .map_err(|_| unavailable())?;
            confirmed
        } else {
            return handle.input.try_send(events).map_err(|_| unavailable());
        }
    };
    // A successful IPC reply means the desktop task has actually dropped the
    // grant. A dropped session or stalled transport must not report success.
    tokio::time::timeout(Duration::from_secs(3), confirmed)
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())
}
