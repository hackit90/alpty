//! Explicit, non-recursive chmod for the entries the user reviewed. Only the
//! nine ordinary permission bits can change. Never add or clear special bits.
use std::collections::HashSet;

use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use tauri::State;

use super::{error, open, AppState, FileAttributes, SftpSession};
use crate::ui_text;

#[derive(Deserialize)]
pub struct Target {
    path: String,
    #[serde(flatten)]
    expected: Expected,
}

#[derive(Deserialize)]
pub struct Expected {
    permissions: Option<u32>,
    size: Option<u64>,
    uid: Option<u32>,
    gid: Option<u32>,
    modified: Option<u32>,
}

#[derive(Serialize)]
pub struct Failure {
    path: String,
    reason: String,
}

fn changed() -> &'static str {
    ui_text(
        "The entry changed. Refresh the folder and review the selection.",
        "Der Eintrag wurde geändert. Bitte Ordner aktualisieren und Auswahl prüfen.",
    )
}

fn validate(targets: &[Target], mode: u32) -> Result<()> {
    ensure!(
        mode <= 0o777 && (1..=256).contains(&targets.len()),
        ui_text(
            "Choose 1 to 256 items and an octal mode between 000 and 777.",
            "Wähle 1 bis 256 Einträge und einen Oktalwert von 000 bis 777.",
        )
    );
    let mut seen = HashSet::new();
    for item in targets {
        let path = &item.path;
        ensure!(
            path.starts_with('/')
                && path.len() <= 4096
                && path[1..].split('/').all(|s| !matches!(s, "" | "." | ".."))
                && !path.contains(char::is_control)
                && seen.insert(path),
            ui_text(
                "Invalid or duplicate path.",
                "Ungültiger oder doppelter Pfad."
            )
        );
    }
    Ok(())
}

impl Expected {
    // Also guard destructive batch operations against stale directory rows.
    pub(super) fn verify(&self, meta: &FileAttributes) -> Result<()> {
        ensure!(
            meta.permissions == self.permissions
                && meta.uid == self.uid
                && meta.gid == self.gid
                && meta.mtime == self.modified
                && meta.size == self.size,
            changed()
        );
        Ok(())
    }
}

impl Target {
    fn check(&self, meta: &FileAttributes) -> Result<()> {
        ensure!(
            (meta.is_regular() || meta.is_dir()) && meta.permissions.is_some_and(|p| p & 0o7000 == 0),
            ui_text(
                "Select ordinary files and folders without special mode bits. Links are excluded.",
                "Nur reguläre Dateien und Ordner ohne Sonderrechte auswählen. Links sind ausgeschlossen.",
            )
        );
        self.expected.verify(meta)
    }

    async fn apply(&self, sftp: &SftpSession, mode: u32) -> Result<()> {
        let before = sftp.symlink_metadata(&self.path).await?;
        self.check(&before)?;
        let original = before
            .permissions
            .ok_or_else(|| anyhow::anyhow!(changed()))?;
        if original & 0o777 == mode {
            return Ok(());
        }
        let attrs = FileAttributes {
            permissions: Some(mode),
            ..Default::default()
        };
        let after = if before.is_regular() {
            // FSETSTAT binds the change to an open handle. Re-check both the
            // handle and link metadata because SFTP v3 has no O_NOFOLLOW.
            let file = sftp.open(&self.path).await?;
            self.check(&file.metadata().await?)?;
            self.check(&sftp.symlink_metadata(&self.path).await?)?;
            file.set_metadata(attrs).await?;
            let result = file.metadata().await?;
            file.close().await?;
            result
        } else {
            // OpenSSH does not support FSETSTAT on directory handles. Resolve
            // the parent, validate the exact leaf, then apply SETSTAT.
            let (parent, name) = self
                .path
                .rsplit_once('/')
                .ok_or_else(|| anyhow::anyhow!(changed()))?;
            let dir = sftp
                .canonicalize(if parent.is_empty() { "/" } else { parent })
                .await?;
            let path = format!("{}/{name}", dir.trim_end_matches('/'));
            self.check(&sftp.symlink_metadata(&path).await?)?;
            sftp.set_metadata(&path, attrs).await?;
            sftp.symlink_metadata(&path).await?
        };
        let expected = (original & !0o777) | mode;
        ensure!(
            after.permissions == Some(expected)
                && sftp.symlink_metadata(&self.path).await?.permissions == Some(expected),
            ui_text(
                "Could not verify the new permissions.",
                "Neue Rechte konnten nicht bestätigt werden."
            )
        );
        Ok(())
    }
}

async fn apply_all(sftp: &SftpSession, targets: Vec<Target>, mode: u32) -> Vec<Failure> {
    let mut failed = Vec::new();
    for target in targets {
        if let Err(err) = target.apply(sftp, mode).await {
            failed.push(Failure {
                path: target.path,
                reason: format!("{err:#}"),
            });
        }
    }
    failed
}

#[tauri::command]
pub async fn sftp_chmod(
    state: State<'_, AppState>,
    ssh_id: String,
    targets: Vec<Target>,
    mode: u32,
) -> Result<Vec<Failure>, String> {
    validate(&targets, mode).map_err(error)?;
    let sftp = open(&state, &ssh_id).await?;
    Ok(apply_all(&sftp, targets, mode).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn target(path: &str, attrs: FileAttributes) -> Target {
        Target {
            path: path.to_owned(),
            expected: Expected {
                permissions: attrs.permissions,
                size: attrs.size,
                uid: attrs.uid,
                gid: attrs.gid,
                modified: attrs.mtime,
            },
        }
    }
    #[test]
    fn rejects_unscoped_names_duplicates_and_special_modes() {
        let item = |path| target(path, FileAttributes::default());
        for path in ["/", "", "x", "/./x", "/../file", "/bad\nname", "/x//y"] {
            assert!(validate(&[item(path)], 0o700).is_err());
        }
        assert!(validate(&[item("/a"), item("/a")], 0o600).is_err());
        assert!(validate(&[item("/a")], 0o4755).is_err());
        assert!(validate(&[item("/a")], 0o000).is_ok());
        for mode in [0o104755, 0o041777, 0o120777, 0o010600] {
            let attrs = FileAttributes {
                permissions: Some(mode),
                ..Default::default()
            };
            assert!(target("/x", attrs.clone()).check(&attrs).is_err());
        }
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn chmod_on_openssh_scopes_files_folders_and_reports_stale_targets() -> Result<()> {
        use std::{os::unix::fs::PermissionsExt, process::Stdio};
        use tokio::fs;
        let dir = std::env::temp_dir().join(format!("alpty-mode-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("folder")).await?;
        for name in ["file", "stale", "folder/nested"] {
            fs::write(dir.join(name), b"same").await?;
            fs::set_permissions(dir.join(name), std::fs::Permissions::from_mode(0o640)).await?;
        }
        fs::symlink(dir.join("folder/nested"), dir.join("link")).await?;
        let mut server = tokio::process::Command::new("/usr/libexec/sftp-server")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        let pipes = tokio::io::join(server.stdout.take().unwrap(), server.stdin.take().unwrap());
        let sftp = SftpSession::new(pipes).await?;
        let current = sftp
            .symlink_metadata(dir.join("file").to_str().unwrap())
            .await?;
        let reviewed = target("/file", current.clone()).expected;
        reviewed.verify(&current)?;
        assert!(reviewed
            .verify(&FileAttributes {
                size: Some(42),
                ..current
            })
            .is_err());
        let mut targets = vec![];
        for name in ["file", "stale", "link", "folder"] {
            let path = dir.join(name);
            let path = path.to_str().unwrap();
            targets.push(target(path, sftp.symlink_metadata(path).await?));
        }
        fs::set_permissions(dir.join("stale"), std::fs::Permissions::from_mode(0o600)).await?;
        validate(&targets, 0o750)?;
        let failures = apply_all(&sftp, targets, 0o750).await;
        assert_eq!(
            failures
                .iter()
                .map(|f| f.path.split('/').next_back().unwrap())
                .collect::<Vec<_>>(),
            vec!["stale", "link"]
        );
        for (name, mode) in [
            ("file", 0o750),
            ("folder", 0o750),
            ("stale", 0o600),
            ("folder/nested", 0o640),
        ] {
            assert_eq!(
                fs::metadata(dir.join(name)).await?.permissions().mode() & 0o777,
                mode
            );
        }
        assert_eq!(fs::read(dir.join("file")).await?, b"same");
        fs::remove_dir_all(dir).await?;
        Ok(())
    }
}
