//! Editing is entirely over SFTP. Never open the original for writing.

use super::{ensure_absent, error, open, stage, AppState};
use crate::ui_text;
use anyhow::{bail, ensure, Context, Result};
use russh_sftp::{client::SftpSession, protocol::FileAttributes};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::State;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const MAX_BYTES: u64 = 1024 * 1024;

#[derive(Serialize)]
pub struct TextFile {
    text: String,
    digest: String,
}

fn size_limit() -> &'static str {
    ui_text(
        "The editor supports files up to 1 MiB.",
        "Der Editor unterstützt Dateien bis 1 MiB.",
    )
}

fn invalid_text() -> &'static str {
    ui_text(
        "Open a UTF-8 text file without binary data.",
        "Öffne eine UTF-8-Textdatei ohne Binärdaten.",
    )
}

fn changed() -> &'static str {
    ui_text(
        "The file changed on the server. Save your edits as a copy.",
        "Die Datei wurde auf dem Server geändert. Speichere deine Änderungen als Kopie.",
    )
}

fn permissions_error() -> &'static str {
    ui_text(
        "Cannot safely preserve the file's owner or permissions. Save a copy instead.",
        "Eigentümer oder Dateirechte können nicht sicher beibehalten werden. Speichere eine Kopie.",
    )
}

fn validate(text: &str) -> Result<()> {
    ensure!(text.len() as u64 <= MAX_BYTES, size_limit());
    ensure!(
        !text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r')),
        invalid_text()
    );
    Ok(())
}

fn digest(text: &str, attrs: &FileAttributes) -> String {
    // Reading the file may change its access time. Ignore atime only.
    let mut hash = Sha256::new();
    for value in [attrs.uid, attrs.gid, attrs.permissions, attrs.mtime] {
        hash.update([value.is_some() as u8]);
        hash.update(value.unwrap_or_default().to_be_bytes());
    }
    hash.update(text.as_bytes());
    hex::encode(hash.finalize())
}

fn check_file(attrs: &FileAttributes) -> Result<()> {
    ensure!(
        attrs.is_regular(),
        ui_text(
            "Only regular files can be edited. Symbolic links are unsupported.",
            "Nur reguläre Dateien können bearbeitet werden. Symbolische Links werden nicht unterstützt.",
        )
    );
    ensure!(attrs.size.unwrap_or(0) <= MAX_BYTES, size_limit());
    Ok(())
}

// SFTP v3 has neither O_NOFOLLOW nor compare-and-swap. Check both the path
// and the open handle. Recheck the path just before publishing a replacement.
fn verify_attrs(expected: &FileAttributes, actual: &FileAttributes) -> Result<()> {
    ensure!(
        expected.permissions == actual.permissions
            && expected.uid == actual.uid
            && expected.gid == actual.gid
            && expected.mtime == actual.mtime
            && expected.size == actual.size,
        changed()
    );
    Ok(())
}

async fn read(sftp: &SftpSession, path: &str) -> Result<(TextFile, FileAttributes)> {
    let attrs = sftp.symlink_metadata(path).await?;
    check_file(&attrs)?;
    let mut file = sftp.open(path).await?;
    verify_attrs(&attrs, &file.metadata().await?)?;
    let mut bytes = Vec::new();
    (&mut file)
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .await?;
    file.close().await?;
    ensure!(bytes.len() as u64 <= MAX_BYTES, size_limit());
    ensure!(attrs.size == Some(bytes.len() as u64), changed());
    verify_attrs(&attrs, &sftp.symlink_metadata(path).await?)?;
    let text = String::from_utf8(bytes).map_err(|_| anyhow::anyhow!(invalid_text()))?;
    validate(&text)?;
    let digest = digest(&text, &attrs);
    Ok((TextFile { text, digest }, attrs))
}

#[tauri::command]
pub async fn sftp_read_text(
    state: State<'_, AppState>,
    ssh_id: String,
    path: String,
) -> Result<TextFile, String> {
    let sftp = open(&state, &ssh_id).await?;
    read(&sftp, &path)
        .await
        .map(|(file, _)| file)
        .map_err(error)
}

fn replacement_mode(original: &FileAttributes, temp: &FileAttributes) -> Result<u32> {
    let mode = original.permissions.context(permissions_error())?;
    // Refuse to change ownership, bypass a read-only owner, or reinstate
    // special bits (in particular setuid/setgid) after changing the contents.
    ensure!(
        mode & 0o7000 == 0
            && mode & 0o200 != 0
            && original.uid.is_some()
            && original.uid == temp.uid
            && original.gid.is_some()
            && original.gid == temp.gid,
        permissions_error()
    );
    Ok(mode & 0o777)
}

fn copy_path(dir: &str, name: &str) -> Result<String> {
    ensure!(
        !name.trim().is_empty()
            && !matches!(name, "." | "..")
            && !name.contains(['/', '\\'])
            && !name.contains(char::is_control),
        "Ungültiger Dateiname."
    );
    Ok(format!("{dir}/{name}"))
}

async fn save(
    sftp: &SftpSession,
    path: &str,
    text: &str,
    expected: &str,
    copy_to: Option<&str>,
) -> Result<String> {
    validate(text)?;
    let (dir, _) = path.rsplit_once('/').context("Ungültiger Dateiname.")?;
    let copy = copy_to.map(|name| copy_path(dir, name)).transpose()?;
    if let Some(target) = &copy {
        ensure_absent(sftp, target).await?;
    }
    let (temp, mut output) = stage(sftp, dir).await?;
    let result: Result<String> = async {
        let staged = output.metadata().await?;
        ensure!(
            staged.is_regular() && staged.permissions.unwrap_or(0) & 0o7777 == 0o600,
            permissions_error()
        );
        output.write_all(text.as_bytes()).await?;
        output.flush().await?;

        // Compare the original after the transfer, including changes that
        // would be invisible to a size/mtime check. Never force an overwrite.
        let original = if copy.is_none() {
            let (current, attrs) = read(sftp, path).await?;
            ensure!(current.digest == expected, changed());
            let mode = replacement_mode(&attrs, &staged)?;
            if mode != 0o600 {
                output
                    .set_metadata(FileAttributes {
                        permissions: Some(mode),
                        ..Default::default()
                    })
                    .await?;
            }
            Some(attrs)
        } else {
            None
        };
        output.close().await?;
        let ready = sftp.symlink_metadata(&temp).await?;
        let wanted = original.as_ref().unwrap_or(&staged);
        ensure!(
            ready.permissions == wanted.permissions
                && ready.uid == wanted.uid
                && ready.gid == wanted.gid,
            permissions_error()
        );
        ensure!(
            ready.size == Some(text.len() as u64),
            "Die Datei wurde nicht vollständig übertragen."
        );
        if let Some(target) = copy {
            sftp.rename(&temp, target).await?;
        } else if let Some(original) = original {
            verify_attrs(&original, &sftp.symlink_metadata(path).await?)?;
            ensure!(
                sftp.posix_rename(&temp, path).await?,
                ui_text(
                    "This server cannot replace files atomically. Save a copy instead.",
                    "Dieser Server kann Dateien nicht atomar ersetzen. Speichere eine Kopie.",
                )
            );
        }
        Ok(digest(text, &ready))
    }
    .await;
    if let Err(e) = result {
        if let Err(cleanup) = sftp.remove_file(&temp).await {
            let msg = ui_text("Check temporary file", "Temporäre Datei prüfen");
            bail!("{e:#} {msg} {temp} ({cleanup})");
        }
        return Err(e);
    }
    result
}

#[tauri::command]
pub async fn sftp_save_text(
    state: State<'_, AppState>,
    ssh_id: String,
    path: String,
    text: String,
    digest: String,
    copy_to: Option<String>,
) -> Result<String, String> {
    let sftp = open(&state, &ssh_id).await?;
    save(&sftp, &path, &text, &digest, copy_to.as_deref())
        .await
        .map_err(error)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn regular() -> FileAttributes {
        FileAttributes {
            permissions: Some(0o100640),
            uid: Some(10),
            gid: Some(20),
            size: Some(4),
            mtime: Some(42),
            ..Default::default()
        }
    }

    #[test]
    fn bounds_and_file_types() {
        assert!(validate("\u{feff}ä\t😀\r\n").is_ok());
        assert!(validate("abc\0def").is_err());
        assert!(validate("abc\u{1b}").is_err());
        let full = "ü".repeat(MAX_BYTES as usize / 2);
        assert!(validate(&full).is_ok());
        assert!(validate(&(full + "!")).is_err());
        assert!(check_file(&regular()).is_ok());
        let mut attrs = regular();
        attrs.size = Some(MAX_BYTES + 1);
        assert!(check_file(&attrs).is_err());
        for mode in [
            None,
            Some(0o120777),
            Some(0o040700),
            Some(0o010600),
            Some(0o020600),
        ] {
            assert!(check_file(&FileAttributes {
                permissions: mode,
                ..regular()
            })
            .is_err());
        }
        for name in ["", ".", "..", "../new", "a/b", "a\\b", "a\0b"] {
            assert!(copy_path("/tmp", name).is_err());
        }
    }

    #[test]
    fn version_covers_contents_mode_identity_and_modification_time() {
        let attrs = regular();
        let version = digest("text", &attrs);
        assert_ne!(digest("test", &attrs), version);
        assert_eq!(
            digest(
                "text",
                &FileAttributes {
                    atime: Some(55),
                    ..regular()
                }
            ),
            version
        );
        for other in [
            FileAttributes {
                permissions: Some(0o100600),
                ..regular()
            },
            FileAttributes {
                uid: Some(11),
                ..regular()
            },
            FileAttributes {
                gid: Some(21),
                ..regular()
            },
            FileAttributes {
                mtime: Some(43),
                ..regular()
            },
        ] {
            assert_ne!(digest("text", &other), version);
            assert!(verify_attrs(&attrs, &other).is_err());
        }
    }

    #[test]
    fn refuse_unsafe_permission_changes() {
        assert_eq!(replacement_mode(&regular(), &regular()).unwrap(), 0o640);
        for original in [
            FileAttributes {
                permissions: Some(0o104755),
                ..regular()
            },
            FileAttributes {
                permissions: Some(0o100444),
                ..regular()
            },
            FileAttributes {
                uid: None,
                ..regular()
            },
            FileAttributes {
                uid: Some(11),
                ..regular()
            },
            FileAttributes {
                gid: None,
                ..regular()
            },
            FileAttributes {
                gid: Some(21),
                ..regular()
            },
        ] {
            assert!(replacement_mode(&original, &regular()).is_err());
        }
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn edit_with_openssh() -> Result<()> {
        use std::{os::unix::fs::PermissionsExt, process::Stdio};
        use tokio::{fs, io, process::Command};
        let dir = std::env::temp_dir().join(format!("alpty-edit-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).await?;
        let server = |args: &[&str]| -> Result<_> {
            let mut server = Command::new("/usr/libexec/sftp-server")
                .args(args)
                .current_dir(&dir)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .kill_on_drop(true)
                .spawn()?;
            let pipes = io::join(server.stdout.take().unwrap(), server.stdin.take().unwrap());
            Ok((server, pipes))
        };
        let (_child, pipes) = server(&[])?;
        let sftp = SftpSession::new(pipes).await?;
        let target = dir.join("Grüße");
        let path = target.to_str().unwrap();
        fs::write(path, [0xff, 0xfe]).await?;
        assert!(read(&sftp, path).await.is_err());
        fs::write(path, "first").await?;
        fs::set_permissions(path, std::fs::Permissions::from_mode(0o750)).await?;
        let before = read(&sftp, path).await?.0;
        fs::write(path, "other").await?;
        assert!(save(&sftp, path, "new", &before.digest, None)
            .await
            .is_err());
        assert_eq!(fs::read(path).await?, b"other");
        assert_eq!(sftp.read_dir(".").await?.count(), 1);
        let current = read(&sftp, path).await?.0;
        let text = "\u{feff}Grüße\r\n";
        let next = save(&sftp, path, text, &current.digest, None).await?;
        let (saved, attrs) = read(&sftp, path).await?;
        assert_eq!(saved.text, text);
        assert_eq!(saved.digest, next);
        assert_eq!(attrs.permissions.unwrap() & 0o7777, 0o750);
        save(&sftp, path, "new", &before.digest, Some("copy")).await?;
        assert!(save(&sftp, path, "bad", &next, Some("copy")).await.is_err());
        assert_eq!(fs::read(dir.join("copy")).await?, b"new");
        assert_eq!(fs::read(path).await?, text.as_bytes());
        fs::symlink(path, dir.join("link")).await?;
        let link = dir.join("link");
        let link = link.to_str().unwrap();
        assert!(read(&sftp, link).await.is_err());
        assert!(save(&sftp, link, "bad", &next, None).await.is_err());
        assert!(save(&sftp, path, "bad", &next, Some("link")).await.is_err());
        assert_eq!(fs::read(path).await?, text.as_bytes());
        assert_eq!(sftp.read_dir(".").await?.count(), 3);
        sftp.close().await?;

        // A server without atomic replacements still permits new copies.
        let (_restricted, pipes) = server(&["-P", "posix-rename"])?;
        let sftp = SftpSession::new(pipes).await?;
        assert!(save(&sftp, path, "bad", &next, None).await.is_err());
        assert_eq!(fs::read(path).await?, text.as_bytes());
        assert_eq!(sftp.read_dir(".").await?.count(), 3);
        save(&sftp, path, "draft", &next, Some("draft")).await?;
        assert_eq!(fs::read(dir.join("draft")).await?, b"draft");
        sftp.close().await?;
        fs::remove_dir_all(dir).await?;
        Ok(())
    }
}
