//! RFB byte transport. The renderer pulls one chunk at a time, so paused
//! webviews apply TCP backpressure. No websockify process or local listener.
use parking_lot::Mutex;
use std::{collections::HashMap, sync::Arc, time::Duration};
use tauri::{ipc::Response, State};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{
        tcp::{OwnedReadHalf, OwnedWriteHalf},
        TcpStream,
    },
    sync::{watch, Mutex as AsyncMutex},
    time::timeout,
};

const CHUNK: usize = 64 * 1024;
const TIMEOUT: Duration = Duration::from_secs(12);

struct Stream {
    reader: AsyncMutex<OwnedReadHalf>,
    writer: AsyncMutex<OwnedWriteHalf>,
    closed: watch::Sender<bool>,
}
#[derive(Default)]
pub(crate) struct Sessions(Mutex<HashMap<String, Arc<Stream>>>);

impl Sessions {
    fn get(&self, id: &str) -> Result<Arc<Stream>, String> {
        self.0
            .lock()
            .get(id)
            .cloned()
            .ok_or_else(|| "VNC disconnected".to_string())
    }
    fn close(&self, id: &str) {
        if let Some(stream) = self.0.lock().remove(id) {
            stream.closed.send_replace(true);
        }
    }
    async fn open(&self, id: String, host: String, port: u16) -> Result<Vec<u8>, String> {
        let host = crate::remote::host_name(&host, port)?;
        let (socket, banner) = timeout(TIMEOUT, async {
            let mut s = TcpStream::connect((host, port))
                .await
                .map_err(|e| e.to_string())?;
            crate::remote::desktop_socket(&s).map_err(|e| e.to_string())?;
            let mut b = [0u8; 12];
            s.read_exact(&mut b).await.map_err(|e| e.to_string())?;
            if &b[..4] != b"RFB "
                || b[7] != b'.'
                || b[11] != b'\n'
                || !b[4..7].iter().chain(&b[8..11]).all(u8::is_ascii_digit)
            {
                return Err("Invalid VNC server greeting".to_string());
            }
            Ok((s, b))
        })
        .await
        .map_err(|_| "VNC connection timed out")??;
        let (reader, writer) = socket.into_split();
        let mut streams = self.0.lock();
        if streams.contains_key(&id) {
            return Err("Duplicate VNC connection".into());
        }
        streams.insert(
            id,
            Arc::new(Stream {
                reader: AsyncMutex::new(reader),
                writer: AsyncMutex::new(writer),
                closed: watch::channel(false).0,
            }),
        );
        Ok(banner.to_vec())
    }
    async fn read(&self, id: &str) -> Result<Vec<u8>, String> {
        let stream = self.get(id)?;
        let mut closed = stream.closed.subscribe();
        let mut reader = stream
            .reader
            .try_lock()
            .map_err(|_| "Concurrent VNC read")?;
        let mut data = vec![0; CHUNK];
        let n = tokio::select! {
            _=closed.wait_for(|c|*c)=>0,
            r=reader.read(&mut data)=>r.map_err(|e|e.to_string())?,
        };
        data.truncate(n);
        Ok(data)
    }
    async fn write(&self, id: &str, data: &[u8]) -> Result<(), String> {
        if data.len() > CHUNK {
            return Err("VNC packet too large".into());
        }
        let stream = self.get(id)?;
        let mut closed = stream.closed.subscribe();
        let mut writer = stream
            .writer
            .try_lock()
            .map_err(|_| "Concurrent VNC write")?;
        tokio::select! {
            _=closed.wait_for(|c|*c)=>Err("VNC disconnected".into()),
            r=timeout(TIMEOUT,writer.write_all(data))=>r.map_err(|_| "VNC write timed out")?.map_err(|e|e.to_string()),
        }
    }
}

#[tauri::command]
pub(crate) async fn vnc_open(
    state: State<'_, Sessions>,
    app: State<'_, crate::AppState>,
    id: String,
    host: String,
    port: u16,
    tunnel_id: Option<String>,
    allow_direct: bool,
) -> Result<Response, String> {
    let valid = || match tunnel_id.as_deref() {
        Some(key) => crate::ssh::tunnel::active_forward(&app, key, &host, port),
        None => allow_direct,
    };
    let denied = crate::ui_text(
        "Confirm the connection or choose an active SSH tunnel.",
        "Verbindung bestätigen oder einen aktiven SSH-Tunnel wählen.",
    );
    if !valid() {
        return Err(denied.into());
    }
    let banner = state.open(id.clone(), host.clone(), port).await?;
    // A local listener can disappear while a server is sending its greeting.
    // Recheck before noVNC receives anything or can send authentication.
    if !valid() {
        state.close(&id);
        return Err(denied.into());
    }
    Ok(Response::new(banner))
}
#[tauri::command]
pub(crate) async fn vnc_read(state: State<'_, Sessions>, id: String) -> Result<Response, String> {
    state.read(&id).await.map(Response::new)
}
#[tauri::command]
pub(crate) async fn vnc_write(
    state: State<'_, Sessions>,
    id: String,
    data: Vec<u8>,
) -> Result<(), String> {
    state.write(&id, &data).await
}
#[tauri::command]
pub(crate) fn vnc_close(state: State<'_, Sessions>, id: String) {
    state.close(&id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;
    #[tokio::test]
    async fn validates_rfb_and_interrupts_blocked_read() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let peer = tokio::spawn(async move {
            let (mut bad, _) = listener.accept().await.unwrap();
            bad.write_all(b"HTTP/1.1 200").await.unwrap();
            let (mut s, _) = listener.accept().await.unwrap();
            s.write_all(b"RFB 003.008\n\x01\x01").await.unwrap();
            let mut response = [0; 12];
            s.read_exact(&mut response).await.unwrap();
            assert_eq!(&response, b"RFB 003.008\n");
            assert_eq!(s.read(&mut response).await.unwrap(), 0);
        });
        let sessions = Sessions::default();
        let open = || sessions.open("test".into(), "127.0.0.1".into(), port);
        assert!(open().await.is_err());
        assert_eq!(open().await.unwrap(), b"RFB 003.008\n");
        sessions.write("test", b"RFB 003.008\n").await.unwrap();
        assert_eq!(sessions.read("test").await.unwrap(), [1, 1]);
        let (r, ()) = tokio::join!(sessions.read("test"), async {
            tokio::task::yield_now().await;
            sessions.close("test")
        });
        assert!(r.unwrap().is_empty());
        timeout(Duration::from_secs(2), peer)
            .await
            .unwrap()
            .unwrap();
    }
}
