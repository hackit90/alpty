//! Hash the bytes sent, then independently re-read the staged payload. No
//! server extension or command execution. A dishonest server is out of scope.
use super::{ui_text, Progress, CHUNK};
use anyhow::{ensure, Result};
use russh_sftp::client::SftpSession;
use sha2::{Digest, Sha256};
use tauri::ipc::Channel;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt};

fn mismatch() -> &'static str {
    ui_text(
        "SHA-256 verification failed. The file was not published.",
        "SHA-256-Prüfung fehlgeschlagen. Die Zieldatei wurde nicht freigegeben.",
    )
}
pub(super) fn notify(progress: &Channel<Progress>, bytes: u64) -> Result<()> {
    progress.send(Progress {
        bytes,
        total: Some(bytes),
        request: 0,
        tree: None,
        verifying: true,
    })?;
    Ok(())
}
async fn verify(reader: &mut (impl AsyncRead + Unpin), size: u64, source: Sha256) -> Result<()> {
    let mut actual = Sha256::new();
    let mut left = size;
    let mut bytes = vec![0; CHUNK];
    loop {
        let n = reader.read(&mut bytes).await?;
        if n == 0 {
            break;
        }
        ensure!((n as u64) <= left, mismatch());
        left -= n as u64;
        actual.update(&bytes[..n]);
    }
    ensure!(
        left == 0 && source.finalize() == actual.finalize(),
        mismatch()
    );
    Ok(())
}

pub(super) async fn local(file: &mut tokio::fs::File, size: u64, source: Sha256) -> Result<()> {
    // Rewind the same exclusively opened, flushed staging handle.
    file.rewind().await?;
    verify(file, size, source).await
}

pub(super) async fn remote(
    sftp: &SftpSession,
    path: &str,
    size: u64,
    source: Sha256,
) -> Result<()> {
    let attrs = sftp.symlink_metadata(path).await?;
    ensure!(attrs.is_regular() && attrs.size == Some(size), mismatch());
    let mut reader = sftp.open(path).await?;
    let actual = reader.metadata().await?;
    ensure!(actual.is_regular() && actual.size == Some(size), mismatch());
    verify(&mut reader, size, source).await?;
    reader.close().await?;
    let final_attrs = sftp.symlink_metadata(path).await?;
    ensure!(
        final_attrs.is_regular()
            && final_attrs.size == Some(size)
            && attrs.mtime == final_attrs.mtime,
        mismatch()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn rejects_changed_truncated_and_oversized_staging_data() -> Result<()> {
        let source = Sha256::new().chain_update(b"okay");
        verify(&mut &b"okay"[..], 4, source.clone()).await?;
        for mut bytes in [&b"oops"[..], &b"oka"[..], &b"okay!"[..]] {
            assert!(verify(&mut bytes, 4, source.clone()).await.is_err());
        }
        verify(&mut &b""[..], 0, Sha256::new()).await?;
        Ok(())
    }
}
