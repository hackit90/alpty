//! Read a Linux snapshot through the existing SSH connection. The caller
//! supplies only the session id. No remote shell or user-selected paths.

use super::{open, AppState};
use anyhow::{ensure, Result};
use russh_sftp::client::SftpSession;
use serde::Serialize;
use std::time::Duration;
use tauri::State;
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    time::timeout,
};

#[derive(Serialize)]
pub struct LinuxStatus {
    load: [f64; 3],
    used_kib: u64,
    total_kib: u64,
    uptime_secs: u64,
}

// A procfs file can report a size of zero. Limit the stream itself and
// reject an overlong response instead of parsing a truncated snapshot.
async fn bounded(reader: impl AsyncRead + Unpin, limit: u64) -> Result<String> {
    let mut text = String::new();
    reader.take(limit + 1).read_to_string(&mut text).await?;
    ensure!(text.len() as u64 <= limit, "Oversized procfs response");
    Ok(text)
}

async fn read(sftp: &SftpSession, path: &'static str, limit: u64) -> Result<String> {
    let mut file = sftp.open(path).await?;
    let text = bounded(&mut file, limit).await?;
    file.close().await?;
    Ok(text)
}

fn decimal(field: &str) -> Option<f64> {
    if !field.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return None;
    }
    let value = field.parse::<f64>().ok()?;
    value.is_finite().then_some(value)
}

fn memory_kib(meminfo: &str, name: &str) -> Option<u64> {
    let mut values = meminfo.lines().filter_map(|line| line.strip_prefix(name));
    let mut fields = values.next()?.split_ascii_whitespace();
    let value = fields.next()?.parse().ok()?;
    (fields.next()? == "kB" && fields.next().is_none() && values.next().is_none()).then_some(value)
}

fn parse(loadavg: &str, meminfo: &str, uptime: &str) -> Option<LinuxStatus> {
    let mut averages = loadavg.split_ascii_whitespace();
    let load = [
        decimal(averages.next()?)?,
        decimal(averages.next()?)?,
        decimal(averages.next()?)?,
    ];
    let total_kib = memory_kib(meminfo, "MemTotal:")?;
    let available = memory_kib(meminfo, "MemAvailable:")?;
    let uptime_secs = decimal(uptime.split_ascii_whitespace().next()?)? as u64;
    // Keep integer fields exactly representable by the webview.
    if total_kib == 0 || total_kib >= 1 << 53 || uptime_secs >= 1 << 53 {
        return None;
    }
    Some(LinuxStatus {
        load,
        used_kib: total_kib.checked_sub(available)?,
        total_kib,
        uptime_secs,
    })
}

fn unavailable() -> String {
    crate::ui_text(
        "Linux status unavailable over SFTP.",
        "Linux-Status über SFTP nicht verfügbar.",
    )
    .to_string()
}

#[tauri::command]
pub async fn sftp_linux_status(
    state: State<'_, AppState>,
    ssh_id: String,
) -> Result<LinuxStatus, String> {
    timeout(Duration::from_secs(8), async {
        let sftp = open(&state, &ssh_id).await.map_err(|_| unavailable())?;
        let (load, memory, uptime) = tokio::try_join!(
            read(&sftp, "/proc/loadavg", 1024),
            read(&sftp, "/proc/meminfo", 16 * 1024),
            read(&sftp, "/proc/uptime", 1024),
        )
        .map_err(|_| unavailable())?;
        parse(&load, &memory, &uptime).ok_or_else(unavailable)
    })
    .await
    .map_err(|_| unavailable())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOAD: &str = "0.11 1.53 2.05 2/327 19371\n";
    const MEMORY: &str =
        "MemTotal:        8192000 kB\nMemFree: 1024 kB\nMemAvailable:   3072000 kB\n";
    const UPTIME: &str = "93612.72 50629.13\n";

    #[test]
    fn linux_snapshot_uses_available_memory_and_elapsed_seconds() {
        let status = parse(LOAD, MEMORY, UPTIME).unwrap();
        assert_eq!(status.load, [0.11, 1.53, 2.05]);
        assert_eq!(status.total_kib, 8192000);
        assert_eq!(status.used_kib, 5120000);
        assert_eq!(status.uptime_secs, 93612);
    }

    #[test]
    fn incomplete_or_invalid_snapshots_fail_closed() {
        for load in ["", "1.00 2.00", "-1 2 3", "NaN 2 3", "1 inf 3"] {
            assert!(parse(load, MEMORY, UPTIME).is_none());
        }
        for memory in [
            "MemTotal: 4 kB\nMemFree: 1 kB",
            "MemTotal: 4 MB\nMemAvailable: 1 kB",
            "MemTotal: 0 kB\nMemAvailable: 0 kB",
            "MemTotal: 4 kB\nMemAvailable: 5 kB",
            "MemTotal: 4 kB\nMemTotal: 5 kB\nMemAvailable: 1 kB",
        ] {
            assert!(parse(LOAD, memory, UPTIME).is_none());
        }
        for uptime in ["", "-3.20", "NaN", "999999999999999999999999"] {
            assert!(parse(LOAD, MEMORY, uptime).is_none());
        }
    }

    #[tokio::test]
    async fn rejects_oversize_without_reading_unbounded_data() {
        assert_eq!(
            bounded(LOAD.as_bytes(), LOAD.len() as u64).await.unwrap(),
            LOAD
        );
        let mut stream = LOAD.as_bytes();
        assert!(bounded(&mut stream, 8).await.is_err());
        assert_eq!(stream.len(), LOAD.len() - 9);
        assert!(bounded(&[0xff][..], 8).await.is_err());
    }
}
