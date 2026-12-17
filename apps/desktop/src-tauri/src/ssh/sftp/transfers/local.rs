//! The picker is the only way to create a local scope. Each listing replaces
//! the previous token for that SSH session. Navigation only accepts a single
//! previously listed child, or an ancestor recorded by Rust.
use anyhow::{ensure, Context, Result};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::Arc,
};
use tauri::State;
use tokio::fs;
use uuid::Uuid;

use super::{
    error, session,
    tree::{
        is_link, local_dir,
        staging::{identify, identity, Identity},
    },
    ui_text, valid_local_name, AppState, Local, Transfers, INVALID,
};

fn stale() -> &'static str {
    ui_text(
        "Local folder changed. Choose the folder again.",
        "Der lokale Ordner wurde geändert. Bitte erneut auswählen.",
    )
}

#[derive(Clone)]
struct Directory {
    path: PathBuf,
    identity: Identity,
}
impl Directory {
    async fn open(path: PathBuf) -> Result<Self> {
        ensure!(local_dir(&path).await? == path, stale());
        let identity = identify(&path).await?;
        Ok(Self { path, identity })
    }
    async fn check(&self) -> Result<()> {
        ensure!(
            local_dir(&self.path).await? == self.path
                && identify(&self.path).await? == self.identity,
            stale()
        );
        Ok(())
    }
}

// Queued transfers remain pinned to the selected directory even as the
// user navigates elsewhere. A path replaced before execution is refused.
#[derive(Clone)]
pub(super) struct Bound {
    current: Arc<Directory>,
    source: Option<Arc<(PathBuf, Identity)>>,
}
impl Bound {
    pub(super) async fn check(&self) -> Result<()> {
        self.current.check().await?;
        if let Some(source) = &self.source {
            ensure!(identify(&source.0).await? == source.1, stale());
        }
        Ok(())
    }
    pub(super) async fn check_open(&self, file: &fs::File) -> Result<()> {
        self.current.check().await?;
        let source = self.source.as_ref().context(INVALID)?;
        ensure!(identity(file).await? == source.1, stale());
        Ok(())
    }
}

#[derive(Serialize)]
struct Item {
    name: String,
    is_dir: bool,
    size: u64,
}
#[derive(Serialize)]
pub struct Listing {
    grant: Uuid,
    label: String,
    parent: bool,
    entries: Vec<Item>,
    skipped: usize,
}

pub(super) struct View {
    grant: Uuid,
    parents: Vec<Arc<Directory>>,
    current: Arc<Directory>,
    items: HashMap<String, bool>,
}

impl View {
    pub(super) fn id(&self) -> Uuid {
        self.grant
    }
    async fn list(
        parents: Vec<Arc<Directory>>,
        current: Arc<Directory>,
    ) -> Result<(Self, Listing)> {
        current.check().await?;
        ensure!(
            parents.len() <= 64,
            ui_text("Too many nested folders.", "Zu viele Unterordner.")
        );
        let label = parents
            .iter()
            .chain([&current])
            .map(|d| d.path.file_name().and_then(|n| n.to_str()).context(INVALID))
            .collect::<Result<Vec<_>>>()?
            .join("/");
        let mut dir = fs::read_dir(&current.path).await?;
        let mut entries = Vec::new();
        let mut skipped = 0;
        while let Some(child) = dir.next_entry().await? {
            ensure!(
                entries.len() + skipped < 10_000,
                ui_text(
                    "This folder has over 10,000 entries.",
                    "Dieser Ordner enthält über 10 000 Einträge."
                )
            );
            let Ok(name) = child.file_name().into_string() else {
                skipped += 1;
                continue;
            };
            let Ok(meta) = fs::symlink_metadata(child.path()).await else {
                skipped += 1;
                continue;
            };
            if !valid_local_name(&name) || is_link(&meta) || !(meta.is_file() || meta.is_dir()) {
                skipped += 1;
                continue;
            }
            entries.push(Item {
                name,
                is_dir: meta.is_dir(),
                size: meta.len(),
            });
        }
        current.check().await?;
        entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
        let grant = Uuid::new_v4();
        let items = entries
            .iter()
            .map(|entry| (entry.name.clone(), entry.is_dir))
            .collect();
        let listing = Listing {
            grant,
            label,
            parent: !parents.is_empty(),
            entries,
            skipped,
        };
        Ok((
            Self {
                grant,
                parents,
                current,
                items,
            },
            listing,
        ))
    }

    async fn next(&self, action: Action) -> Result<(Self, Listing)> {
        self.current.check().await?;
        let mut parents = self.parents.clone();
        let dir = match action {
            Action::Parent => parents.pop().context(INVALID)?,
            Action::Enter { name } => {
                ensure!(
                    valid_local_name(&name) && self.items.get(&name) == Some(&true),
                    INVALID
                );
                parents.push(self.current.clone());
                Arc::new(Directory::open(self.current.path.join(name)).await?)
            }
            Action::Refresh => self.current.clone(),
            Action::Pick => anyhow::bail!(INVALID),
        };
        Self::list(parents, dir).await
    }

    pub(super) async fn bound(&self, local: &Local) -> Result<Bound> {
        let source = match local {
            Local::File(path) | Local::UploadFolder(path) => {
                ensure!(path.parent() == Some(self.current.path.as_path()), INVALID);
                Some(Arc::new((path.clone(), identify(path).await?)))
            }
            Local::Folder(path) | Local::DownloadFolder(path) if path == &self.current.path => None,
            _ => anyhow::bail!(INVALID),
        };
        Ok(Bound {
            current: self.current.clone(),
            source,
        })
    }

    pub(super) async fn selection(
        &self,
        download: bool,
        names: Vec<String>,
        folders: HashSet<String>,
    ) -> Result<Vec<(String, Local)>> {
        self.current.check().await?;
        ensure!(
            (1..=256).contains(&names.len()),
            ui_text("Choose 1 to 256 items.", "Wähle 1 bis 256 Einträge.")
        );
        let mut seen = HashSet::new();
        let mut jobs = vec![];
        for name in names {
            ensure!(
                valid_local_name(&name) && seen.insert(name.clone()),
                INVALID
            );
            let folder = folders.contains(&name);
            let local = if download {
                if folder {
                    Local::DownloadFolder(self.current.path.clone())
                } else {
                    Local::Folder(self.current.path.clone())
                }
            } else {
                ensure!(self.items.get(&name) == Some(&folder), stale());
                let path = self.current.path.join(&name);
                let attrs = fs::symlink_metadata(&path).await?;
                ensure!(
                    !is_link(&attrs)
                        && if folder {
                            attrs.is_dir()
                        } else {
                            attrs.is_file()
                        },
                    stale()
                );
                if folder {
                    Local::UploadFolder(path)
                } else {
                    Local::File(path)
                }
            };
            jobs.push((name, local));
        }
        Ok(jobs)
    }
}

#[derive(Default)]
pub(super) struct Folders(Mutex<HashMap<String, Arc<View>>>);
impl Folders {
    pub(super) fn get(&self, id: &str, grant: Uuid) -> Result<Arc<View>> {
        self.0
            .lock()
            .get(id)
            .filter(|view| view.grant == grant)
            .cloned()
            .context(stale())
    }
    fn forget(&self, id: &str, grant: Uuid) {
        let mut map = self.0.lock();
        if map.get(id).is_some_and(|view| view.grant == grant) {
            map.remove(id);
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Action {
    Pick,
    Refresh,
    Enter { name: String },
    Parent,
}

#[tauri::command]
pub async fn sftp_local_browse(
    state: State<'_, AppState>,
    transfers: State<'_, Transfers>,
    ssh_id: String,
    grant: Option<Uuid>,
    action: Action,
) -> Result<Option<Listing>, String> {
    session(&state, &ssh_id)?;
    let (view, listing) = if matches!(action, Action::Pick) {
        let Some(folder) = rfd::AsyncFileDialog::new()
            .set_title(ui_text(
                "Choose a folder for this SFTP session",
                "Ordner für diese SFTP-Sitzung auswählen",
            ))
            .pick_folder()
            .await
        else {
            return Ok(None);
        };
        let path = local_dir(folder.path()).await.map_err(error)?;
        let current = Directory::open(path).await.map_err(error)?;
        View::list(vec![], Arc::new(current)).await.map_err(error)?
    } else {
        let view = transfers
            .folders
            .get(&ssh_id, grant.ok_or(INVALID)?)
            .map_err(error)?;
        view.next(action).await.map_err(error)?
    };
    session(&state, &ssh_id)?;
    let connected = state.ssh_sessions.lock();
    let mut folders = transfers.folders.0.lock();
    // A crashed or reloaded webview may have missed its unmount cleanup.
    folders.retain(|id, _| connected.contains_key(id));
    if grant.is_some() && folders.get(&ssh_id).map(|v| v.grant) != grant {
        return Err(stale().to_string());
    }
    folders.insert(ssh_id, Arc::new(view));
    Ok(Some(listing))
}

#[tauri::command]
pub fn sftp_local_forget(transfers: State<'_, Transfers>, ssh_id: String, grant: Uuid) {
    transfers.folders.forget(&ssh_id, grant);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn picker_scope_only_allows_listed_children_of_the_same_ssh_session() -> Result<()> {
        let root = std::env::temp_dir().join(format!("alpty-local-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("docs")).await?;
        fs::write(root.join("sample"), b"x").await?;
        #[cfg(unix)]
        fs::symlink(root.parent().unwrap(), root.join("up")).await?;
        let dir = Directory::open(fs::canonicalize(&root).await?).await?;
        let (view, listing) = View::list(vec![], Arc::new(dir)).await?;
        assert_eq!(listing.entries.len(), 2);
        assert!(view.next(Action::Parent).await.is_err());
        for name in ["..", "up", "docs/..", "sample"] {
            assert!(view
                .next(Action::Enter {
                    name: name.to_owned()
                })
                .await
                .is_err());
        }
        for download in [true, false] {
            assert!(view
                .selection(download, vec!["..\\hidden".into()], HashSet::new())
                .await
                .is_err());
            assert!(view
                .selection(download, vec!["sample".into()], HashSet::new())
                .await
                .is_ok());
        }
        assert!(view
            .selection(
                false,
                vec!["sample".into()],
                HashSet::from(["sample".into()])
            )
            .await
            .is_err());
        fs::write(root.join("late"), b"new").await?;
        assert!(view
            .selection(false, vec!["late".into()], HashSet::new())
            .await
            .is_err());
        let (child, listing2) = view
            .next(Action::Enter {
                name: "docs".into(),
            })
            .await?;
        let (_, back) = child.next(Action::Parent).await?;
        assert!(!back.parent);
        assert!(listing2.parent);
        let handles = Folders::default();
        handles.0.lock().insert("one".into(), Arc::new(child));
        assert!(handles.get("two", listing2.grant).is_err());
        assert!(handles.get("one", listing.grant).is_err());
        let dir = handles.get("one", listing2.grant)?;
        let bound = dir.bound(&Local::Folder(dir.current.path.clone())).await?;
        let sample = view.current.path.join("sample");
        let file = view.bound(&Local::File(sample.clone())).await?;
        let original = fs::File::open(&sample).await?;
        file.check_open(&original).await?;
        fs::rename(&sample, root.join("moved")).await?;
        fs::write(&sample, b"y").await?;
        assert!(file.check().await.is_err());
        assert!(file
            .check_open(&fs::File::open(&sample).await?)
            .await
            .is_err());
        handles.forget("one", listing.grant);
        assert!(handles.get("one", listing2.grant).is_ok());
        handles.forget("one", listing2.grant);
        assert!(handles.get("one", listing2.grant).is_err());
        fs::rename(root.join("docs"), root.join("old")).await?;
        fs::create_dir(root.join("docs")).await?;
        assert!(bound.check().await.is_err());
        fs::remove_dir_all(root).await?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn reviewed_jobs_use_the_picked_folder_and_refuse_replacements() -> Result<()> {
        use super::super::{Job, Progress};
        use russh_sftp::client::SftpSession;
        use std::{
            process::Stdio,
            sync::atomic::{AtomicBool, Ordering},
        };
        use tauri::ipc::Channel;
        use tokio::sync::{mpsc, oneshot};
        let path = std::env::temp_dir().join(format!("alpty-review-{}", Uuid::new_v4()));
        fs::create_dir_all(path.join("local")).await?;
        let root = fs::canonicalize(path).await?;
        let local = root.join("local");
        let remote = root.join("remote");
        fs::create_dir(&remote).await?;
        fs::write(local.join("one"), b"first").await?;
        fs::write(local.join("two"), b"second").await?;
        let mut server = tokio::process::Command::new("/usr/libexec/sftp-server")
            .current_dir(&remote)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        let pipes = tokio::io::join(server.stdout.take().unwrap(), server.stdin.take().unwrap());
        let sftp = SftpSession::new(pipes).await?;
        let current = Directory::open(local.clone()).await?;
        let (view, _) = View::list(vec![], Arc::new(current)).await?;
        let mut jobs = vec![];
        for download in [false, true] {
            for (name, local) in view
                .selection(download, vec!["one".into(), "two".into()], HashSet::new())
                .await?
            {
                jobs.push(Job {
                    verify: false,
                    ssh_id: String::new(),
                    directory: ".".to_string(),
                    name,
                    bound: Some(view.bound(&local).await?),
                    local,
                });
            }
        }
        let (_cancel, mut cancelled) = oneshot::channel();
        let (_tx, mut chunks) = mpsc::channel(1);
        let progress = Channel::<Progress>::new(|_| Ok(()));
        fs::rename(local.join("two"), local.join("old")).await?;
        fs::write(local.join("two"), b"substitution").await?;
        assert!(jobs[1]
            .run(&sftp, &mut chunks, &progress, &mut cancelled)
            .await
            .is_err());
        assert!(!remote.join("two").exists());
        jobs[0]
            .run(&sftp, &mut chunks, &progress, &mut cancelled)
            .await?;
        assert_eq!(fs::read(remote.join("one")).await?, b"first");
        fs::remove_file(local.join("one")).await?;
        jobs[2]
            .run(&sftp, &mut chunks, &progress, &mut cancelled)
            .await?;
        assert_eq!(fs::read(local.join("one")).await?, b"first");
        fs::remove_file(local.join("two")).await?;
        fs::write(remote.join("two"), b"second").await?;
        let swapped = Arc::new(AtomicBool::new(false));
        let during_transfer = {
            let base = local.clone();
            let changed = swapped.clone();
            Channel::<Progress>::new(move |_| {
                if !changed.swap(true, Ordering::Relaxed) {
                    std::fs::rename(&base, base.with_file_name("away")).unwrap();
                    std::fs::create_dir(&base).unwrap();
                }
                Ok(())
            })
        };
        assert!(jobs[3]
            .run(&sftp, &mut chunks, &during_transfer, &mut cancelled)
            .await
            .is_err());
        assert!(swapped.load(Ordering::Relaxed));
        assert_eq!(std::fs::read_dir(&local)?.count(), 0);
        assert!(!root.join("away/two").exists());
        sftp.close().await?;
        fs::remove_dir_all(root).await?;
        Ok(())
    }
}
