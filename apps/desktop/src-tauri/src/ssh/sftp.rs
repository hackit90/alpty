//! Paths shown to the user are POSIX paths on the remote host. The browser
//! cannot specify a local transfer path; native file choosers supply those.

use anyhow::{bail, Context, Result};
use russh_sftp::{client::SftpSession, protocol::OpenFlags};
use serde::Serialize;
use std::path::Path;
use tauri::State;
use tokio::{
    fs,
    io::{self, AsyncWriteExt},
    time::timeout,
};

use super::{session, AppState, CONNECT_TIMEOUT};

#[derive(Serialize)]
pub struct SftpEntry {
    name: String,
    path: String,
    is_dir: bool,
    size: Option<u64>,
    permissions: Option<u32>,
    modified: Option<u64>,
}

fn error(e: impl std::fmt::Display) -> String {
    format!("SFTP: {e:#}")
}

async fn open(state: &AppState, id: &str) -> Result<SftpSession, String> {
    let session = session(state, id)?;
    timeout(CONNECT_TIMEOUT, async {
        let channel = session.handle.channel_open_session().await.map_err(error)?;
        channel
            .request_subsystem(true, "sftp")
            .await
            .map_err(error)?;
        SftpSession::new(channel.into_stream()).await.map_err(error)
    })
    .await
    .map_err(|_| "Der SFTP-Server antwortet nicht.".to_string())?
}

#[tauri::command]
pub async fn sftp_home(state: State<'_, AppState>, ssh_id: String) -> Result<String, String> {
    open(&state, &ssh_id)
        .await?
        .canonicalize(".")
        .await
        .map_err(error)
}

#[tauri::command]
pub async fn sftp_list(
    state: State<'_, AppState>,
    ssh_id: String,
    path: String,
) -> Result<Vec<SftpEntry>, String> {
    let sftp = open(&state, &ssh_id).await?;
    let dir = sftp.read_dir(&path).await.map_err(error)?;
    let mut entries = Vec::new();
    for item in dir {
        let name = item.file_name();
        if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\0']) {
            continue;
        }
        let metadata = item.metadata();
        entries.push(SftpEntry {
            path: item.path(),
            name,
            is_dir: metadata.is_dir(),
            size: metadata.size,
            permissions: metadata.permissions,
            modified: metadata.mtime.map(u64::from),
        });
    }
    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
    Ok(entries)
}

#[tauri::command]
pub async fn sftp_mkdir_cmd(
    state: State<'_, AppState>,
    ssh_id: String,
    path: String,
) -> Result<(), String> {
    open(&state, &ssh_id)
        .await?
        .create_dir(path)
        .await
        .map_err(error)
}

#[tauri::command]
pub async fn sftp_delete(
    state: State<'_, AppState>,
    ssh_id: String,
    path: String,
) -> Result<(), String> {
    let sftp = open(&state, &ssh_id).await?;
    // Unlink symbolic links themselves, never traverse a directory recursively.
    if sftp.symlink_metadata(&path).await.map_err(error)?.is_dir() {
        sftp.remove_dir(path).await.map_err(error)
    } else {
        sftp.remove_file(path).await.map_err(error)
    }
}

#[tauri::command]
pub async fn sftp_rename_cmd(
    state: State<'_, AppState>,
    ssh_id: String,
    from: String,
    to: String,
) -> Result<(), String> {
    open(&state, &ssh_id)
        .await?
        .rename(from, to)
        .await
        .map_err(error)
}

async fn upload(sftp: &SftpSession, local: &Path, directory: &str) -> Result<u64> {
    let name = local
        .file_name()
        .and_then(|s| s.to_str())
        .context("Ungültiger Dateiname.")?;
    let dir = directory.trim_end_matches('/');
    let destination = format!("{dir}/{name}");
    let mut source = fs::File::open(local).await?;
    let meta = source.metadata().await?;
    if !meta.is_file() {
        bail!("Nur reguläre Dateien können übertragen werden.");
    }
    if sftp.try_exists(&destination).await? {
        bail!("Die Zieldatei existiert bereits. Bitte zuerst umbenennen.");
    }

    // Stage the remote write, check the final acknowledgements, then publish
    // with SFTP v3 RENAME (no overwrite). Never truncate an existing file.
    let temp = format!("{dir}/.alpty-{}.part", uuid::Uuid::new_v4());
    let mut output = sftp
        .open_with_flags(
            &temp,
            OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
        )
        .await?;
    let result = async {
        let bytes = io::copy(&mut source, &mut output).await?;
        output.close().await?;
        if bytes != meta.len() {
            bail!("Lokale Dateigröße hat sich während der Übertragung geändert.");
        }
        sftp.rename(&temp, destination).await?;
        Ok(bytes)
    }
    .await;
    if result.is_err() {
        let _ = sftp.remove_file(temp).await;
    }
    result
}

#[tauri::command]
pub async fn sftp_upload(
    state: State<'_, AppState>,
    ssh_id: String,
    path: String,
) -> Result<Option<u64>, String> {
    let selected = rfd::AsyncFileDialog::new()
        .set_title(crate::ui_text("Upload file", "Datei hochladen"))
        .pick_file()
        .await;
    let Some(file) = selected else {
        return Ok(None);
    };
    let sftp = open(&state, &ssh_id).await?;
    upload(&sftp, file.path(), &path)
        .await
        .map(Some)
        .map_err(error)
}

// A remote server must never be able to inject a local path into the dialog.
fn suggested_name(remote: &str) -> &str {
    remote
        .rsplit('/')
        .next()
        .filter(|s| {
            !s.is_empty()
                && *s != "."
                && *s != ".."
                && !s.contains(['\\', ':'])
                && !s.contains(char::is_control)
        })
        .unwrap_or("download")
}

async fn download(sftp: &SftpSession, remote: &str, destination: &Path) -> Result<u64> {
    let mut source = sftp.open(remote).await?;
    let size = source.metadata().await?.size;
    let temp = destination.with_file_name(format!(".alpty-{}.part", uuid::Uuid::new_v4()));
    let mut options = fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut output = options.open(&temp).await?;
    let result = async {
        let bytes = io::copy(&mut source, &mut output).await?;
        source.close().await?;
        if size.is_some_and(|n| n != bytes) {
            bail!("Die Datei wurde nicht vollständig übertragen.");
        }
        output.flush().await?;
        output.sync_all().await?;
        drop(output);
        fs::rename(&temp, destination).await?;
        Ok(bytes)
    }
    .await;
    if result.is_err() {
        let _ = fs::remove_file(temp).await;
    }
    result
}

#[tauri::command]
pub async fn sftp_download(
    state: State<'_, AppState>,
    ssh_id: String,
    path: String,
) -> Result<Option<u64>, String> {
    let selected = rfd::AsyncFileDialog::new()
        .set_title(crate::ui_text("Download file", "Datei herunterladen"))
        .set_file_name(suggested_name(&path))
        .save_file()
        .await;
    let Some(file) = selected else {
        return Ok(None);
    };
    let sftp = open(&state, &ssh_id).await?;
    download(&sftp, &path, file.path())
        .await
        .map(Some)
        .map_err(error)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn remote_name_is_only_a_local_filename_suggestion() {
        assert_eq!(suggested_name("/a/b/report.txt"), "report.txt");
        for path in ["/", "/..", ".", "C:\\file", "../bad\nname", "dir\\file"] {
            assert_eq!(suggested_name(path), "download");
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
#[tokio::test]
async fn transfer_with_local_openssh_sftp_server() -> Result<()> {
    // The system SFTP subsystem speaks over pipes. This needs no sshd,
    // credentials, network access or pre-existing files.
    use std::process::Stdio;
    let dir = std::env::temp_dir().join(format!("alpty-sftp-{}", uuid::Uuid::new_v4()));
    let remote = dir.join("remote");
    fs::create_dir_all(&remote).await?;
    let mut server = tokio::process::Command::new("/usr/libexec/sftp-server")
        .current_dir(&remote)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let pipes = io::join(server.stdout.take().unwrap(), server.stdin.take().unwrap());
    let sftp = SftpSession::new(pipes).await?;
    let file = dir.join("Grüße 1.bin");
    let saved = dir.join("saved.bin");
    let bytes = (0u8..=255).cycle().take(512_007).collect::<Vec<_>>();
    fs::write(&file, &bytes).await?;
    assert_eq!(upload(&sftp, &file, ".").await?, bytes.len() as u64);
    fs::write(&file, "safe").await?;
    assert!(upload(&sftp, &file, ".").await.is_err());
    fs::write(&saved, "previous data").await?;
    assert!(download(&sftp, "missing", &saved).await.is_err());
    assert_eq!(fs::read(&saved).await?, b"previous data");
    assert_eq!(
        download(&sftp, "Grüße 1.bin", &saved).await?,
        bytes.len() as u64
    );
    assert_eq!(fs::read(&saved).await?, bytes);
    assert_eq!(sftp.read_dir(".").await?.count(), 1);
    sftp.close().await?;
    fs::remove_dir_all(dir).await?;
    Ok(())
}
