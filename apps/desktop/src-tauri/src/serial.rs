//! A serial port lives on one worker. Its finite read timeout bounds close
//! latency even on quiet devices. The map owns only a bounded input queue.

use crate::macro_io::Input;
use std::collections::HashMap;
use std::io::{ErrorKind, Read};
use std::sync::{mpsc, Arc};
use std::thread::JoinHandle;
use std::time::Duration;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serialport::{
    DataBits, FlowControl, Parity, SerialPort, SerialPortBuilder, SerialPortType, StopBits,
};
use tauri::{ipc::Channel, State};

use crate::{
    pty::{output, PtyEvent, Utf8Stream},
    AppState,
};

type Devices = Arc<Mutex<HashMap<String, SerialSession>>>;

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum LineEnding {
    #[default]
    Cr,
    Lf,
    Crlf,
}

// Preserve Input's cancellation boundary between the command and Enter.
// A logical CR emitted by xterm can produce either one or two device bytes.
struct SerialWriter<'a, W>(&'a mut W, LineEnding);
impl<W: std::io::Write> std::io::Write for SerialWriter<'_, W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if matches!(self.1, LineEnding::Cr) {
            return self.0.write(buf);
        }
        match buf.iter().position(|&b| b == b'\r') {
            Some(0) => {
                if matches!(self.1, LineEnding::Crlf) {
                    self.0.write_all(b"\r\n")?;
                } else {
                    self.0.write_all(b"\n")?;
                }
                Ok(if buf.get(1) == Some(&b'\n') { 2 } else { 1 })
            }
            Some(n) => self.0.write(&buf[..n]),
            None => self.0.write(buf),
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.0.flush()
    }
}

enum Action {
    Data(Input),
    Break(tokio::sync::oneshot::Sender<Result<(), String>>),
}

pub struct SerialSession {
    input: mpsc::SyncSender<Action>,
    worker: JoinHandle<()>,
}

#[derive(Serialize)]
pub struct SerialPortInfo {
    port_name: String,
    description: Option<String>,
}

#[tauri::command]
pub fn serial_list_ports() -> Result<Vec<SerialPortInfo>, String> {
    let ports = serialport::available_ports().map_err(|e| e.to_string())?;
    Ok(ports
        .into_iter()
        .map(|p| {
            let description = match p.port_type {
                SerialPortType::UsbPort(info) => Some(
                    info.product
                        .unwrap_or_else(|| format!("USB {:04x}:{:04x}", info.vid, info.pid)),
                ),
                SerialPortType::BluetoothPort => Some("Bluetooth".into()),
                SerialPortType::PciPort => Some("PCI".into()),
                _ => None,
            };
            SerialPortInfo {
                port_name: p.port_name,
                description,
            }
        })
        .collect())
}

#[derive(Deserialize)]
pub struct SerialConfig {
    #[serde(default)]
    eol: LineEnding,
    port: String,
    baud_rate: u32,
    data_bits: Option<u8>,
    stop_bits: Option<String>,
    parity: Option<String>,
    flow_control: Option<String>,
}

impl SerialConfig {
    fn builder(self) -> Result<SerialPortBuilder, String> {
        if !(300..=4_000_000).contains(&self.baud_rate) {
            return Err("Die Baudrate muss zwischen 300 und 4 000 000 liegen.".into());
        }
        let data_bits =
            DataBits::try_from(self.data_bits.unwrap_or(8)).map_err(|_| "Ungültige Datenbits")?;
        let stop_bits = match self.stop_bits.as_deref().unwrap_or("1") {
            "1" => StopBits::One,
            "2" => StopBits::Two,
            _ => return Err("Ungültige Stoppbits".into()),
        };
        let parity = match self.parity.as_deref().unwrap_or("none") {
            "none" => Parity::None,
            "even" => Parity::Even,
            "odd" => Parity::Odd,
            _ => return Err("Ungültige Parität".into()),
        };
        let flow = match self.flow_control.as_deref().unwrap_or("none") {
            "none" => FlowControl::None,
            "software" => FlowControl::Software,
            "hardware" => FlowControl::Hardware,
            _ => return Err("Ungültige Flusssteuerung".into()),
        };
        Ok(serialport::new(self.port, self.baud_rate)
            .data_bits(data_bits)
            .stop_bits(stop_bits)
            .parity(parity)
            .flow_control(flow)
            .timeout(Duration::from_millis(16)))
    }
}

fn serial_open_error(error: serialport::Error) -> String {
    #[cfg(target_os = "linux")]
    if error.kind == serialport::ErrorKind::Io(ErrorKind::PermissionDenied) {
        return crate::ui_text(
            "Access denied. Check your account's permissions for this serial device (often the dialout or uucp group).",
            "Zugriff verweigert. Prüfe die Berechtigungen für den seriellen Anschluss (oft die Gruppe dialout oder uucp).",
        ).into();
    }
    format!("Anschluss nicht verfügbar: {error}")
}

#[tauri::command]
pub async fn serial_open(
    state: State<'_, AppState>,
    config: SerialConfig,
    on_event: Channel<PtyEvent>,
) -> Result<String, String> {
    let devices = state.serial_sessions.clone();
    tokio::task::spawn_blocking(move || {
        // Imported profiles must never turn this into an arbitrary file open.
        if !serial_list_ports()?
            .iter()
            .any(|p| p.port_name == config.port)
        {
            return Err(
                "Anschluss nicht verfügbar. Bitte die Geräteliste aktualisieren.".to_owned(),
            );
        }
        let eol = config.eol;
        let port = config.builder()?.open().map_err(serial_open_error)?;
        register(port, &devices, on_event, eol)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn register(
    mut port: Box<dyn SerialPort>,
    devices: &Devices,
    events: Channel<PtyEvent>,
    eol: LineEnding,
) -> Result<String, String> {
    let id = uuid::Uuid::new_v4().to_string();
    let key = id.clone();
    let (input, rx) = mpsc::sync_channel::<Action>(512);
    let mut guard = devices.lock();
    let registry = Arc::downgrade(devices);
    let worker = std::thread::Builder::new()
        .name("alpty-serial".into())
        .spawn(move || {
            let mut utf8 = Utf8Stream::default();
            let mut buf = [0; 4096];
            let result = 'pump: loop {
                loop {
                    match rx.try_recv() {
                        Ok(Action::Break(reply)) => {
                            if reply.is_closed() {
                                continue;
                            }
                            if let Err(e) = port.set_break() {
                                let _ = reply.send(Err(e.to_string()));
                                continue;
                            }
                            std::thread::sleep(Duration::from_millis(250));
                            if let Err(e) = port.clear_break() {
                                let _ = reply.send(Err(e.to_string()));
                                break 'pump Err(std::io::Error::other(e));
                            }
                            let _ = reply.send(Ok(()));
                        }
                        Ok(Action::Data(data)) => {
                            if let Err(e) = data.write(&mut SerialWriter(&mut port, eol)) {
                                break 'pump Err(e);
                            }
                        }
                        Err(mpsc::TryRecvError::Disconnected) => break 'pump Ok(()),
                        Err(mpsc::TryRecvError::Empty) => break,
                    }
                }
                match port.read(&mut buf) {
                    Ok(0) => break Ok(()),
                    Ok(n) => {
                        if !output(&events, utf8.push(&buf[..n])) {
                            break Ok(());
                        }
                    }
                    Err(e) if matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::Interrupted) => {}
                    Err(e) => break Err(e),
                }
            };
            drop(port);
            if let Some(registry) = registry.upgrade() {
                registry.lock().remove(&key);
            }
            output(&events, utf8.finish());
            let code = i32::from(result.is_err());
            if let Err(e) = result {
                let _ = events.send(PtyEvent::Error {
                    message: e.to_string(),
                });
            }
            let _ = events.send(PtyEvent::Exit { code });
        })
        .map_err(|e| e.to_string())?;
    guard.insert(id.clone(), SerialSession { input, worker });
    Ok(id)
}

#[tauri::command]
pub fn serial_write(state: State<'_, AppState>, id: String, data: String) -> Result<(), String> {
    enqueue(&state, &id, data.into())
}

pub(crate) fn enqueue(state: &AppState, id: &str, data: Input) -> Result<(), String> {
    state
        .serial_sessions
        .lock()
        .get(id)
        .ok_or("Anschluss geschlossen")?
        .input
        .try_send(Action::Data(data))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn serial_break(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let (reply, result) = tokio::sync::oneshot::channel();
    state
        .serial_sessions
        .lock()
        .get(&id)
        .ok_or("Anschluss geschlossen")?
        .input
        .try_send(Action::Break(reply))
        .map_err(|e| e.to_string())?;
    tokio::time::timeout(Duration::from_secs(3), result)
        .await
        .map_err(|_| crate::ui_text("Break timed out.", "Zeitüberschreitung beim Break-Signal."))?
        .map_err(|_| "Anschluss geschlossen")?
}

#[tauri::command]
pub async fn serial_close(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.macro_writes.close(&id);
    let session = state.serial_sessions.lock().remove(&id);
    if let Some(SerialSession { input, worker }) = session {
        drop(input);
        tokio::task::spawn_blocking(move || worker.join())
            .await
            .map_err(|e| e.to_string())?
            .map_err(|_| "Fehler beim Schliessen des Anschlusses")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::io::Write;

    #[test]
    fn serial_enter_translation_preserves_commands_and_existing_crlf() {
        for (eol, expected) in [
            (LineEnding::Cr, "a\rb\r\n"),
            (LineEnding::Lf, "a\nb\n"),
            (LineEnding::Crlf, "a\r\nb\r\n"),
        ] {
            let mut out = Vec::new();
            Input::from("a\rb\r\n")
                .write(&mut SerialWriter(&mut out, eol))
                .unwrap();
            assert_eq!(out, expected.as_bytes());
        }
    }
    #[test]
    fn rejects_unsupported_options() {
        for invalid in [
            r#"{"port":"one","baud_rate":0}"#,
            r#"{"port":"one","baud_rate":9600,"stop_bits":"3"}"#,
            r#"{"port":"one","baud_rate":9600,"flow_control":"always"}"#,
        ] {
            let config: SerialConfig = serde_json::from_str(invalid).unwrap();
            assert!(config.builder().is_err());
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn access_errors_explain_linux_serial_permissions_only_when_relevant() {
        let permission = serialport::Error::new(
            serialport::ErrorKind::Io(ErrorKind::PermissionDenied),
            "denied",
        );
        assert!(serial_open_error(permission).contains("dialout"));
        let missing = serialport::Error::new(serialport::ErrorKind::NoDevice, "missing");
        assert!(!serial_open_error(missing).contains("dialout"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn group_input_uses_each_serial_ports_line_ending_and_rejects_a_closed_target() {
        use crate::macro_io::{write, Kind};
        let state = AppState::new(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let attach = |ending| {
            let (mut peer, mut port) = serialport::TTYPort::pair().unwrap();
            peer.set_timeout(Duration::from_secs(2)).unwrap();
            port.set_timeout(Duration::from_millis(16)).unwrap();
            let (channel, events) = crate::pty::test_channel();
            let id = register(Box::new(port), &state.serial_sessions, channel, ending).unwrap();
            (id, peer, events)
        };
        let (a, mut first, first_rx) = attach(LineEnding::Crlf);
        let (b, mut second, second_rx) = attach(LineEnding::Lf);
        let send = |id| {
            write(
                &state,
                id,
                Kind::Serial,
                "status\r".into(),
                uuid::Uuid::new_v4(),
            )
        };
        let (one, two) = tokio::join!(send(&a), send(&b));
        one.unwrap();
        two.unwrap();
        let mut buf = [0; 8];
        first.read_exact(&mut buf).unwrap();
        assert_eq!(&buf, b"status\r\n");
        second.read_exact(&mut buf[..7]).unwrap();
        assert_eq!(&buf[..7], b"status\n");
        let close = |id: &str| {
            state.macro_writes.close(id);
            let session = state.serial_sessions.lock().remove(id).unwrap();
            drop(session.input);
            session.worker.join().unwrap();
        };
        close(&a);
        assert!(matches!(
            first_rx.try_recv(),
            Ok(PtyEvent::Exit { code: 0 })
        ));
        assert!(send(&a).await.is_err());
        second.write_all(b"still here").unwrap();
        let mut output = String::new();
        while output.len() < 10 {
            match second_rx.recv_timeout(Duration::from_secs(2)).unwrap() {
                PtyEvent::Data { data } => output.push_str(&data),
                _ => panic!("second device was closed with the first"),
            }
        }
        assert_eq!(output, "still here");
        close(&b);
        assert!(state.serial_sessions.lock().is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn serial_round_trip_and_close_using_pseudoterminal() {
        let (mut peer, mut port) = serialport::TTYPort::pair().unwrap();
        peer.set_timeout(Duration::from_secs(2)).unwrap();
        port.set_timeout(Duration::from_millis(16)).unwrap();
        let state = AppState::new(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let devices = state.serial_sessions.clone();
        let (events, rx) = crate::pty::test_channel();
        let id = register(Box::new(port), &devices, events, LineEnding::Cr).unwrap();
        devices
            .lock()
            .get(&id)
            .unwrap()
            .input
            .send(Action::Data("hello".into()))
            .unwrap();
        let mut data = [0; 5];
        peer.read_exact(&mut data).unwrap();
        assert_eq!(&data, b"hello");
        crate::macro_io::write(
            &state,
            &id,
            crate::macro_io::Kind::Serial,
            "check".into(),
            uuid::Uuid::new_v4(),
        )
        .await
        .unwrap();
        peer.read_exact(&mut data).unwrap();
        assert_eq!(&data, b"check");
        peer.write_all(b"ok").unwrap();
        assert!(
            matches!(rx.recv_timeout(Duration::from_secs(2)), Ok(PtyEvent::Data { data }) if data == "ok")
        );
        let SerialSession { input, worker } = devices.lock().remove(&id).unwrap();
        drop(input);
        worker.join().unwrap();
        assert!(matches!(rx.try_recv(), Ok(PtyEvent::Exit { code: 0 })));
    }
}
