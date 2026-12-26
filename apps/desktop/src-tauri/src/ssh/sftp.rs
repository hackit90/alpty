//! Paths shown to the user are POSIX paths on the remote host. The browser
//! cannot specify a local transfer path; native file choosers supply those.

pub mod access;
pub mod editor;
pub mod monitor;
pub mod transfers;

use anyhow::{bail, Result};
use russh_sftp::{
    client::{error::Error, fs::File, SftpSession},
    protocol::{FileAttributes, OpenFlags, StatusCode},
};
use serde::Serialize;
use tauri::State;
use tokio::time::timeout;

use super::{session, AppState, CONNECT_TIMEOUT};

#[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
fn test_server(
    dir: &std::path::Path,
    args: &[&str],
) -> Result<(
    tokio::process::Child,
    impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
)> {
    use std::process::Stdio;
    let executable = [
        "/usr/libexec/sftp-server",
        "/usr/lib/openssh/sftp-server",
        "/usr/libexec/openssh/sftp-server",
        "/usr/lib/ssh/sftp-server",
        "/usr/lib/misc/sftp-server",
    ]
    .into_iter()
    .find(|path| std::path::Path::new(path).is_file())
    .expect("Install the OpenSSH SFTP server to run the SFTP tests");
    let mut child = tokio::process::Command::new(executable)
        .current_dir(dir)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let pipes = tokio::io::join(child.stdout.take().unwrap(), child.stdin.take().unwrap());
    Ok((child, pipes))
}

#[derive(Serialize)]
pub struct SftpEntry {
    name: String,
    path: String,
    is_dir: bool,
    is_link: bool,
    uid: Option<u32>,
    gid: Option<u32>,
    size: Option<u64>,
    permissions: Option<u32>,
    modified: Option<u64>,
}

fn error(e: impl std::fmt::Display) -> String {
    format!("SFTP: {e:#}")
}

const EXISTS: &str = "Die Zieldatei existiert bereits. Bitte zuerst umbenennen.";

// Include dangling links. Publish new files with SFTP v3 RENAME so a target
// created after this initial check is also protected.
async fn ensure_absent(sftp: &SftpSession, target: &str) -> Result<()> {
    match sftp.symlink_metadata(target).await {
        Ok(_) => bail!(EXISTS),
        Err(Error::Status(status)) if status.status_code == StatusCode::NoSuchFile => Ok(()),
        Err(e) => Err(e.into()),
    }
}

async fn stage(sftp: &SftpSession, dir: &str) -> Result<(String, File)> {
    let temp = format!("{dir}/.alpty-{}.part", uuid::Uuid::new_v4());
    let output = sftp
        .open_with_flags_and_attributes(
            &temp,
            OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
            FileAttributes {
                permissions: Some(0o600),
                ..Default::default()
            },
        )
        .await?;
    Ok((temp, output))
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
            is_link: metadata.is_symlink(),
            uid: metadata.uid,
            gid: metadata.gid,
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
    expected: access::Expected,
) -> Result<(), String> {
    let sftp = open(&state, &ssh_id).await?;
    let current = sftp.symlink_metadata(&path).await.map_err(error)?;
    expected.verify(&current).map_err(error)?;
    // Unlink symbolic links themselves, never traverse a directory recursively.
    if current.is_dir() {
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
    expected: access::Expected,
) -> Result<(), String> {
    let sftp = open(&state, &ssh_id).await?;
    ensure_absent(&sftp, &to).await.map_err(error)?;
    expected
        .verify(&sftp.symlink_metadata(&from).await.map_err(error)?)
        .map_err(error)?;
    sftp.rename(from, to).await.map_err(error)
}
