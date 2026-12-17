//! Native pickers issue single-use transfer IDs. A renderer can start or
//! cancel a ticket, but cannot choose a local path or retarget a picked file.
mod integrity;
pub mod local;
mod tree;

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use anyhow::{bail, ensure, Context, Result};
use parking_lot::Mutex;
use russh_sftp::client::SftpSession;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{
    ipc::{Channel, InvokeBody, Request},
    State,
};
use tokio::{
    fs,
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::{mpsc, oneshot},
    time::timeout,
};
use uuid::Uuid;

use super::{ensure_absent, error, open, session, stage, AppState, EXISTS};
use crate::ui_text;

const CHUNK: usize = 256 * 1024;
const INVALID: &str = "Ungültiger Dateiname.";
const INCOMPLETE: &str = "Die Datei wurde nicht vollständig übertragen.";
const FILES_ONLY: &str = "Nur reguläre Dateien können übertragen werden.";

#[derive(Deserialize)]
pub struct DroppedFile {
    name: String,
    size: u64,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Selection {
    Upload,
    UploadFolder,
    Pane {
        grant: Uuid,
        download: bool,
        names: Vec<String>,
        folders: std::collections::HashSet<String>,
    },
    Drop {
        files: Vec<DroppedFile>,
    },
    Download {
        names: Vec<String>,
        #[serde(default)]
        folders: std::collections::HashSet<String>,
    },
}

#[derive(Serialize)]
pub struct Ticket {
    verify: bool,
    id: Uuid,
    name: String,
    folder: bool,
    // Only a display name crosses IPC, never the selected local path.
    parent: Option<String>,
}

enum Local {
    File(PathBuf),
    Dropped(u64),
    Folder(PathBuf),
    UploadFolder(PathBuf),
    DownloadFolder(PathBuf),
}

struct Job {
    verify: bool,
    ssh_id: String,
    directory: String,
    name: String,
    local: Local,
    bound: Option<local::Bound>,
}

enum Transfer {
    Queued(Job),
    Active {
        // Dropping the entry interrupts the copy, including a blocked read.
        _cancel: oneshot::Sender<()>,
        chunks: Option<mpsc::Sender<Vec<u8>>>,
    },
}

#[derive(Default)]
pub struct Transfers {
    jobs: Mutex<HashMap<Uuid, Transfer>>,
    folders: local::Folders,
}

#[tauri::command]
pub async fn sftp_prepare(
    state: State<'_, AppState>,
    transfers: State<'_, Transfers>,
    ssh_id: String,
    path: String,
    selection: Selection,
    verify: Option<bool>,
) -> Result<Vec<Ticket>, String> {
    session(&state, &ssh_id)?;
    let mut scope = None;
    let verify = verify.unwrap_or(false);
    let selected: Vec<_> = match selection {
        Selection::Pane {
            grant,
            download,
            names,
            folders,
        } => {
            let view = transfers.folders.get(&ssh_id, grant).map_err(error)?;
            let selection = view
                .selection(download, names, folders)
                .await
                .map_err(error)?;
            scope = Some(view);
            selection
        }
        Selection::Upload => {
            let files = rfd::AsyncFileDialog::new()
                .set_title(ui_text("Upload files", "Dateien hochladen"))
                .pick_files()
                .await
                .unwrap_or_default();
            files
                .into_iter()
                .map(|file| (file.file_name(), Local::File(file.path().to_owned())))
                .collect()
        }
        Selection::UploadFolder => {
            let Some(folder) = rfd::AsyncFileDialog::new()
                .set_title(ui_text("Upload folder", "Ordner hochladen"))
                .pick_folder()
                .await
            else {
                return Ok(Vec::new());
            };
            let name = folder
                .path()
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or(INVALID)?;
            vec![(
                name.to_owned(),
                Local::UploadFolder(folder.path().to_owned()),
            )]
        }
        Selection::Download { names, folders } => {
            let Some(folder) = rfd::AsyncFileDialog::new()
                .set_title(ui_text("Download to folder", "In Ordner herunterladen"))
                .pick_folder()
                .await
            else {
                return Ok(Vec::new());
            };
            names
                .into_iter()
                .map(|name| {
                    let destination = folder.path().to_owned();
                    let local = if folders.contains(&name) {
                        Local::DownloadFolder(destination)
                    } else {
                        Local::Folder(destination)
                    };
                    (name, local)
                })
                .collect()
        }
        Selection::Drop { files } => files
            .into_iter()
            .map(|file| (file.name, Local::Dropped(file.size)))
            .collect(),
    };
    // Bind selected items before the renderer displays the confirmation. No
    // path can be supplied later when the reviewed ticket starts.
    let mut prepared = Vec::with_capacity(selected.len());
    for (name, local) in selected {
        let bound = match &scope {
            Some(view) => Some(view.bound(&local).await.map_err(error)?),
            None => None,
        };
        prepared.push((name, local, bound));
    }
    // The connection could have closed while the native dialog was up.
    session(&state, &ssh_id)?;
    if let Some(view) = scope {
        transfers.folders.get(&ssh_id, view.id()).map_err(error)?;
    }
    let mut queue = transfers.jobs.lock();
    Ok(prepared
        .into_iter()
        .map(|(name, local, bound)| {
            let id = Uuid::new_v4();
            let folder = matches!(local, Local::UploadFolder(_) | Local::DownloadFolder(_));
            let parent = match &local {
                Local::DownloadFolder(path) => {
                    path.file_name().and_then(|s| s.to_str()).map(str::to_owned)
                }
                _ => None,
            };
            queue.insert(
                id,
                Transfer::Queued(Job {
                    verify,
                    ssh_id: ssh_id.clone(),
                    directory: path.clone(),
                    name: name.clone(),
                    bound,
                    local,
                }),
            );
            Ticket {
                verify,
                id,
                name,
                folder,
                parent,
            }
        })
        .collect())
}

#[tauri::command]
pub fn sftp_transfer_cancel(transfers: State<'_, Transfers>, id: Uuid) {
    transfers.jobs.lock().remove(&id);
}

// One chunk per request. Neither the webview nor Rust needs to buffer a whole
// dropped file. Binary IPC can fall back to a JSON byte array on postMessage.
#[tauri::command]
pub fn sftp_transfer_chunk(
    transfers: State<'_, Transfers>,
    request: Request<'_>,
) -> Result<(), String> {
    let id: Uuid = request
        .headers()
        .get("x-transfer-id")
        .and_then(|value| value.to_str().ok()?.parse().ok())
        .ok_or(INCOMPLETE)?;
    let bytes = match request.body() {
        InvokeBody::Raw(data) if data.len() <= CHUNK => data.clone(),
        InvokeBody::Json(data) if data.as_array().is_some_and(|arr| arr.len() <= CHUNK) => {
            Vec::<u8>::deserialize(data).map_err(error)?
        }
        _ => return Err(INCOMPLETE.into()),
    };
    match transfers.jobs.lock().get(&id) {
        Some(Transfer::Active {
            chunks: Some(tx), ..
        }) => tx.try_send(bytes).map_err(|_| INCOMPLETE.into()),
        _ => Err(INCOMPLETE.into()),
    }
}

#[derive(Serialize)]
pub struct Progress {
    verifying: bool,
    bytes: u64,
    total: Option<u64>,
    request: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    tree: Option<tree::Details>,
}

#[tauri::command]
pub async fn sftp_transfer(
    state: State<'_, AppState>,
    transfers: State<'_, Transfers>,
    id: Uuid,
    on_progress: Channel<Progress>,
) -> Result<u64, String> {
    let (cancel, mut cancelled) = oneshot::channel();
    let (tx, mut chunks) = mpsc::channel(1);
    let job = {
        let mut queue = transfers.jobs.lock();
        let Some(entry @ Transfer::Queued(_)) = queue.get_mut(&id) else {
            return Err(INCOMPLETE.into());
        };
        let dropped = matches!(
            entry,
            Transfer::Queued(Job {
                local: Local::Dropped(_),
                ..
            })
        );
        let active = Transfer::Active {
            _cancel: cancel,
            chunks: dropped.then_some(tx),
        };
        let Transfer::Queued(job) = std::mem::replace(entry, active) else {
            unreachable!()
        };
        job
    };
    let result = async {
        if matches!(job.local, Local::UploadFolder(_) | Local::DownloadFolder(_)) {
            return tree::run(&job, &state, &on_progress, &mut cancelled)
                .await
                .map_err(error);
        }
        let sftp = tokio::select! {
            result = open(&state, &job.ssh_id) => result?,
            _ = &mut cancelled => return Err(INCOMPLETE.into()),
        };
        job.run(&sftp, &mut chunks, &on_progress, &mut cancelled)
            .await
            .map_err(error)
    }
    .await;
    transfers.jobs.lock().remove(&id);
    result
}

// Reject path components, alternate data streams and Windows device names
// before joining a name supplied by the server to a local folder.
fn valid_local_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let device = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|n| {
            matches!(
                n,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        });
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name.contains(['/', '\\', ':', '<', '>', '"', '|', '?', '*'])
        && !name.contains(char::is_control)
        && !device
}

impl Job {
    async fn check_scope(&self) -> Result<()> {
        if let Some(bound) = &self.bound {
            bound.check().await?;
        }
        Ok(())
    }
    async fn run(
        &self,
        sftp: &SftpSession,
        chunks: &mut mpsc::Receiver<Vec<u8>>,
        progress: &Channel<Progress>,
        cancelled: &mut oneshot::Receiver<()>,
    ) -> Result<u64> {
        self.check_scope().await?;
        let name = self.name.as_str();
        ensure!(
            !matches!(name, "" | "." | "..")
                && !name.contains(['/', '\\'])
                && !name.contains(char::is_control),
            INVALID
        );
        let dir = self.directory.trim_end_matches('/');
        let remote = format!("{dir}/{name}");
        if let Local::Folder(folder) = &self.local {
            ensure!(valid_local_name(name), INVALID);
            let part = format!(".alpty-{}.part", Uuid::new_v4());
            return download(
                sftp,
                &remote,
                &folder.join(name),
                &folder.join(part),
                self,
                progress,
                cancelled,
            )
            .await;
        }

        ensure_absent(sftp, &remote).await?;
        let mut source;
        let (input, total) = match &self.local {
            Local::File(path) => {
                ensure!(
                    path.file_name().and_then(|s| s.to_str()) == Some(name),
                    INVALID
                );
                // Resolve only the parent. Native pickers can return an OS
                // alias such as /var on macOS. Leave the file itself for lstat.
                let original = path.parent().context(INVALID)?;
                let parent = fs::canonicalize(original).await?;
                ensure!(self.bound.is_none() || parent == original, INVALID);
                self.check_scope().await?;
                source = tree::open_local(&parent.join(name)).await?;
                if let Some(bound) = &self.bound {
                    bound.check_open(&source).await?;
                }
                let meta = source.metadata().await?;
                ensure!(meta.is_file(), FILES_ONLY);
                (Input::Reader(&mut source), meta.len())
            }
            Local::Dropped(size) => (Input::Drop(chunks), *size),
            _ => unreachable!(),
        };
        let (temp, mut output) = stage(sftp, dir).await?;
        let write = async {
            let mut hash = self.verify.then(Sha256::new);
            let bytes = copy(input, &mut output, Some(total), progress, hash.as_mut()).await?;
            output.close().await?;
            if let Some(hash) = hash {
                integrity::notify(progress, bytes)?;
                integrity::remote(sftp, &temp, bytes, hash).await?;
            }
            Ok::<_, anyhow::Error>(bytes)
        };
        // Always clean up staging files on cancellation. Once publishing has
        // started, let it finish so the UI can report the actual outcome.
        let result = async {
            let bytes = tokio::select! {
                biased;
                _ = &mut *cancelled => bail!(INCOMPLETE),
                result = write => result?,
            };
            ensure!(
                cancelled.try_recv() == Err(oneshot::error::TryRecvError::Empty),
                INCOMPLETE
            );
            // Standard SFTP v3 RENAME fails if the destination already exists.
            sftp.rename(&temp, remote).await?;
            Ok(bytes)
        }
        .await;
        if result.is_err() {
            let _ = sftp.remove_file(temp).await;
        }
        result
    }
}

async fn download(
    sftp: &SftpSession,
    remote: &str,
    destination: &Path,
    temp: &Path,
    job: &Job,
    progress: &Channel<Progress>,
    cancelled: &mut oneshot::Receiver<()>,
) -> Result<u64> {
    match fs::symlink_metadata(destination).await {
        Ok(_) => bail!(EXISTS),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    // Reject devices and FIFOs before OPEN, then check the actual handle.
    // Some SFTP implementations omit Unix type bits.
    let regular = |mode: Option<u32>| matches!(mode.unwrap_or(0) & 0o170000, 0 | 0o100000);
    ensure!(
        regular(sftp.symlink_metadata(remote).await?.permissions),
        FILES_ONLY
    );
    let mut source = sftp.open(remote).await?;
    let meta = source.metadata().await?;
    ensure!(regular(meta.permissions), FILES_ONLY);
    let mut options = fs::OpenOptions::new();
    options.create_new(true).write(true).read(job.verify);
    #[cfg(unix)]
    options.mode(0o600);
    #[cfg(target_os = "macos")]
    if job.bound.is_some() {
        options.custom_flags(0x20000000); // O_NOFOLLOW_ANY for the canonical picked directory
    }
    job.check_scope().await?;
    let mut output = options.open(temp).await?;
    let owned = if job.bound.is_some() {
        Some(tree::staging::identity(&output).await?)
    } else {
        None
    };
    let verify = || async {
        job.check_scope().await?;
        if let Some(expected) = &owned {
            ensure!(
                &tree::staging::identify(temp).await? == expected,
                INCOMPLETE
            );
        }
        Ok::<_, anyhow::Error>(())
    };
    let write = async {
        verify().await?;
        let mut hash = job.verify.then(Sha256::new);
        let bytes = copy(
            Input::Reader(&mut source),
            &mut output,
            meta.size,
            progress,
            hash.as_mut(),
        )
        .await?;
        source.close().await?;
        output.flush().await?;
        output.sync_all().await?;
        if let Some(hash) = hash {
            integrity::notify(progress, bytes)?;
            integrity::local(&mut output, bytes, hash).await?;
        }
        drop(output);
        Ok::<_, anyhow::Error>(bytes)
    };
    let result = async {
        let bytes = tokio::select! {
            biased;
            _ = &mut *cancelled => bail!(INCOMPLETE),
            result = write => result?,
        };
        verify().await?;
        ensure!(cancelled.try_recv()==Err(oneshot::error::TryRecvError::Empty),INCOMPLETE);
        // Hard-link publication is atomic and cannot replace a file created
        // during the copy. A rename would overwrite it on macOS and Windows.
        match fs::hard_link(temp, destination).await {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => bail!(EXISTS),
            Err(e) => return Err(e).context(ui_text(
                "Could not finish the download. Choose a writable folder on a drive that supports hard links.",
                "Download fehlgeschlagen. Wähle einen beschreibbaren Ordner auf einem Laufwerk mit Hardlink-Unterstützung.",
            )),
        }
        Ok(bytes)
    }
    .await;
    if verify().await.is_ok() {
        let _ = fs::remove_file(temp).await;
    }
    result
}

enum Input<'a> {
    Reader(&'a mut (dyn AsyncRead + Send + Unpin)),
    Drop(&'a mut mpsc::Receiver<Vec<u8>>),
}

async fn copy(
    input: Input<'_>,
    output: &mut (impl AsyncWrite + Unpin),
    total: Option<u64>,
    progress: &Channel<Progress>,
    hash: Option<&mut Sha256>,
) -> Result<u64> {
    stream(input, output, total, hash, |bytes, request| {
        progress.send(Progress {
            verifying: false,
            bytes,
            total,
            request,
            tree: None,
        })?;
        Ok(())
    })
    .await
}

async fn stream(
    mut input: Input<'_>,
    output: &mut (impl AsyncWrite + Unpin),
    total: Option<u64>,
    mut hash: Option<&mut Sha256>,
    mut report: impl FnMut(u64, usize) -> Result<()>,
) -> Result<u64> {
    let mut bytes = 0;
    let mut last = Instant::now();
    let mut buffer = vec![0; CHUNK];
    loop {
        let count = match &mut input {
            Input::Reader(source) => {
                if bytes == 0 || last.elapsed() >= Duration::from_millis(80) {
                    report(bytes, 0)?;
                    last = Instant::now();
                }
                source.read(&mut buffer).await?
            }
            Input::Drop(chunks) => {
                let request = (total.context(INCOMPLETE)? - bytes).min(CHUNK as u64) as usize;
                if request == 0 {
                    break;
                }
                report(bytes, request)?;
                buffer = timeout(Duration::from_secs(30), chunks.recv())
                    .await
                    .context(INCOMPLETE)?
                    .context(INCOMPLETE)?;
                ensure!(buffer.len() == request, INCOMPLETE);
                request
            }
        };
        if count == 0 {
            break;
        }
        bytes += count as u64;
        ensure!(!total.is_some_and(|size| bytes > size), INCOMPLETE);
        if let Some(digest) = hash.as_mut() {
            digest.update(&buffer[..count]);
        }
        output.write_all(&buffer[..count]).await?;
    }
    ensure!(!total.is_some_and(|size| bytes != size), INCOMPLETE);
    report(bytes, 0)?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::ipc::InvokeResponseBody;

    #[test]
    fn server_cannot_inject_a_path_or_windows_device() {
        assert!(valid_local_name("Grüße 1.bin"));
        assert!(valid_local_name("COM10.txt"));
        assert!(valid_local_name(".profile"));
        for name in [
            "",
            ".",
            "..",
            "/tmp/x",
            "dir/file",
            "..\\x",
            "C:\\file",
            "bad\nname",
            "x:stream",
            "nul.txt",
            "cOn",
            "aux .doc",
            "prn.",
            "COM1.exe",
            "lpt²",
            "file ",
        ] {
            assert!(!valid_local_name(name), "{name:?}");
        }
    }

    fn events() -> (
        Channel<Progress>,
        mpsc::UnboundedReceiver<serde_json::Value>,
    ) {
        let (tx, rx) = mpsc::unbounded_channel();
        (
            Channel::new(move |body| {
                let InvokeResponseBody::Json(data) = body else {
                    panic!("missing progress")
                };
                tx.send(serde_json::from_str(&data).unwrap()).unwrap();
                Ok(())
            }),
            rx,
        )
    }

    #[tokio::test]
    async fn dropped_bytes_are_requested_in_bounded_slices() -> Result<()> {
        let (progress, mut rx) = events();
        let (tx, mut chunks) = mpsc::channel(1);
        let mut output = Vec::new();
        let size = CHUNK as u64 + 3;
        let produce = async {
            for (bytes, count) in [(0, CHUNK), (CHUNK, 3)] {
                let event = rx.recv().await.unwrap();
                assert_eq!(event["bytes"], bytes);
                assert_eq!(event["total"], size);
                assert_eq!(event["request"], count);
                tx.send(vec![count as u8; count]).await.unwrap();
            }
            let last = rx.recv().await.unwrap();
            assert_eq!(last["bytes"], size);
            assert_eq!(last["request"], 0);
        };
        let (result, ()) = tokio::join!(
            copy(
                Input::Drop(&mut chunks),
                &mut output,
                Some(size),
                &progress,
                None
            ),
            produce
        );
        assert_eq!(result?, size);
        assert_eq!(&output[CHUNK..], &[3, 3, 3]);
        tx.send(vec![1]).await?;
        assert!(copy(
            Input::Drop(&mut chunks),
            &mut output,
            Some(3),
            &progress,
            None
        )
        .await
        .is_err());
        Ok(())
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn transfer_with_local_openssh_sftp_server() -> Result<()> {
        // No sshd, credentials or network access. The system SFTP subsystem
        // speaks directly to the client over a pair of pipes.
        use std::process::Stdio;
        let dir = std::env::temp_dir().join(format!("alpty-sftp-{}", Uuid::new_v4()));
        let remote = dir.join("remote");
        let saved = dir.join("saved");
        fs::create_dir_all(&remote).await?;
        fs::create_dir(&saved).await?;
        let mut server = tokio::process::Command::new("/usr/libexec/sftp-server")
            .current_dir(&remote)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        let pipes = tokio::io::join(server.stdout.take().unwrap(), server.stdin.take().unwrap());
        let sftp = SftpSession::new(pipes).await?;
        let name = "Grüße 1.bin";
        let file = dir.join(name);
        let bytes = (0u8..=255).cycle().take(512_007).collect::<Vec<_>>();
        let job = |name: &str, local| Job {
            verify: true,
            ssh_id: String::new(),
            directory: ".".into(),
            name: name.into(),
            bound: None,
            local,
        };
        let upload = job(name, Local::File(file.clone()));
        let download = job(name, Local::Folder(saved.clone()));
        let (_stop, mut running) = oneshot::channel();
        let (send, mut chunks) = mpsc::channel(1);
        let (progress, mut rx) = events();

        fs::write(&file, &bytes).await?;
        // Change a staged file after the last write and before SHA-256
        // readback, preserving its length. Neither side may publish it.
        let corrupt = |dir: PathBuf| {
            Channel::<Progress>::new(move |body| {
                use std::io::Write;
                if let InvokeResponseBody::Json(json) = body {
                    let event: serde_json::Value = serde_json::from_str(&json).unwrap();
                    if event["verifying"] == true {
                        let part = std::fs::read_dir(&dir)
                            .unwrap()
                            .flatten()
                            .find(|e| e.file_name().to_string_lossy().ends_with(".part"))
                            .unwrap();
                        let mut f = std::fs::OpenOptions::new()
                            .write(true)
                            .open(part.path())
                            .unwrap();
                        f.write_all(&[123]).unwrap();
                    }
                }
                Ok(())
            })
        };
        let mismatch = upload
            .run(&sftp, &mut chunks, &corrupt(remote.clone()), &mut running)
            .await
            .unwrap_err();
        assert!(format!("{mismatch:#}").contains("SHA-256"));
        assert_eq!(std::fs::read_dir(&remote)?.count(), 0);
        let (abort, mut cancelled) = oneshot::channel::<()>();
        let abort = Mutex::new(Some(abort));
        let stop_readback = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                let event: serde_json::Value = serde_json::from_str(&json).unwrap();
                if event["verifying"] == true {
                    drop(abort.lock().take());
                }
            }
            Ok(())
        });
        assert!(upload
            .run(&sftp, &mut chunks, &stop_readback, &mut cancelled)
            .await
            .is_err());
        assert_eq!(std::fs::read_dir(&remote)?.count(), 0);
        assert_eq!(
            upload
                .run(&sftp, &mut chunks, &progress, &mut running)
                .await?,
            bytes.len() as u64
        );
        assert_eq!(rx.recv().await.unwrap()["bytes"], 0);
        let mismatch = download
            .run(&sftp, &mut chunks, &corrupt(saved.clone()), &mut running)
            .await
            .unwrap_err();
        assert!(format!("{mismatch:#}").contains("SHA-256"));
        assert_eq!(std::fs::read_dir(&saved)?.count(), 0);
        fs::write(&file, "safe").await?;
        assert!(upload
            .run(&sftp, &mut chunks, &progress, &mut running)
            .await
            .is_err());
        assert_eq!(
            download
                .run(&sftp, &mut chunks, &progress, &mut running)
                .await?,
            bytes.len() as u64
        );
        assert_eq!(fs::read(saved.join(name)).await?, bytes);
        fs::write(saved.join(name), "previous data").await?;
        assert!(download
            .run(&sftp, &mut chunks, &progress, &mut running)
            .await
            .is_err());
        assert_eq!(fs::read(saved.join(name)).await?, b"previous data");

        // Create a competing destination after copying starts.
        fs::remove_file(saved.join(name)).await?;
        let competitor = |dest: PathBuf| {
            Channel::new(move |_| {
                std::fs::write(&dest, b"other writer").unwrap();
                Ok(())
            })
        };
        assert!(download
            .run(
                &sftp,
                &mut chunks,
                &competitor(saved.join(name)),
                &mut running
            )
            .await
            .is_err());
        assert_eq!(fs::read(saved.join(name)).await?, b"other writer");
        assert_eq!(std::fs::read_dir(&saved)?.count(), 1);
        assert!(job("race.bin", Local::Dropped(0))
            .run(
                &sftp,
                &mut chunks,
                &competitor(remote.join("race.bin")),
                &mut running
            )
            .await
            .is_err());
        assert_eq!(fs::read(remote.join("race.bin")).await?, b"other writer");
        fs::remove_file(remote.join("race.bin")).await?;

        // Cancel while the copy is blocked waiting on the webview.
        let (cancel, mut cancelled) = oneshot::channel();
        let (progress, mut rx) = events();
        let drop_job = job("drop.bin", Local::Dropped(4));
        let interrupt = async {
            assert_eq!(rx.recv().await.unwrap()["request"], 4);
            drop(cancel);
        };
        let (result, ()) = tokio::join!(
            drop_job.run(&sftp, &mut chunks, &progress, &mut cancelled),
            interrupt
        );
        assert!(result.is_err());
        assert_eq!(sftp.read_dir(".").await?.count(), 1);
        send.send(vec![0, 128, 255, 1]).await?;
        assert_eq!(
            drop_job
                .run(&sftp, &mut chunks, &progress, &mut running)
                .await?,
            4
        );
        assert_eq!(fs::read(remote.join("drop.bin")).await?, &[0, 128, 255, 1]);
        assert_eq!(sftp.read_dir(".").await?.count(), 2);
        sftp.close().await?;
        fs::remove_dir_all(dir).await?;
        Ok(())
    }
}
