//! The native picker grants access to one worktree for this app session.
//! No paths from IPC, shell commands, network transports or index writes.
use git2::{Branch, ErrorCode, Repository, RepositoryOpenFlags, Status, StatusOptions};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::State;
use tokio::sync::Mutex;

const FILE_LIMIT: usize = 250;
const HISTORY_LIMIT: usize = 20;
const NOT_REPO: &str = "Bitte den Stammordner eines Git-Arbeitsverzeichnisses wählen.";
const READ_ERROR: &str = "Das Git-Repository konnte nicht gelesen werden.";
const BUSY: &str = "Das Repository wird bereits gelesen.";

#[derive(Default)]
pub(crate) struct Workspace(Mutex<Option<PathBuf>>);

#[derive(Serialize)]
pub(crate) struct Snapshot {
    name: String,
    branch: Option<String>,
    head: Option<String>,
    tracking: Option<Tracking>,
    total: usize,
    changes: Vec<Change>,
    history: Vec<Revision>,
}

#[derive(Serialize)]
struct Tracking {
    name: String,
    ahead: usize,
    behind: usize,
}

#[derive(Serialize)]
struct Change {
    path: String,
    index: &'static str,
    worktree: &'static str,
}

#[derive(Serialize)]
struct Revision {
    id: String,
    subject: String,
    author: String,
    seconds: i64,
}

// Make control characters visible and bound each field from the repository.
fn label(input: &[u8], limit: usize) -> String {
    let mut s = String::new();
    for (i, ch) in String::from_utf8_lossy(&input[..input.len().min(limit * 4)])
        .chars()
        .enumerate()
    {
        if i == limit {
            s.push('…');
            break;
        }
        if ch.is_control()
            || matches!(ch, '\u{061c}' | '\u{200e}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        {
            s.extend(ch.escape_default());
        } else {
            s.push(ch)
        }
    }
    s
}

fn change(entry: git2::StatusEntry<'_>) -> Change {
    let s = entry.status();
    let index = if s.is_conflicted() {
        "conflict"
    } else if s.is_index_new() {
        "added"
    } else if s.is_index_deleted() {
        "deleted"
    } else if s.is_index_renamed() {
        "renamed"
    } else if s.is_index_typechange() {
        "type"
    } else if s.is_index_modified() {
        "modified"
    } else {
        ""
    };
    let worktree = if s.is_conflicted() {
        ""
    } else if s.is_wt_new() {
        "untracked"
    } else if s.is_wt_deleted() {
        "deleted"
    } else if s.is_wt_renamed() {
        "renamed"
    } else if s.is_wt_typechange() {
        "type"
    } else if s.is_wt_modified() {
        "modified"
    } else if s.intersects(Status::WT_UNREADABLE) {
        "unreadable"
    } else {
        ""
    };
    Change {
        path: label(entry.path_bytes(), 1024),
        index,
        worktree,
    }
}

fn read(repo: &Repository, name: String) -> Result<Snapshot, git2::Error> {
    let mut history = Vec::new();
    let mut tracking = None;
    let (branch, head) = match repo.head() {
        Ok(head) => {
            let id = head.peel_to_commit()?.id();
            let branch = head.is_branch().then(|| label(head.shorthand_bytes(), 256));
            if branch.is_some() {
                if let Ok(upstream) = Branch::wrap(head).upstream() {
                    if let Some(target) = upstream.get().target() {
                        if let Ok((ahead, behind)) = repo.graph_ahead_behind(id, target) {
                            tracking = Some(Tracking {
                                name: label(upstream.get().shorthand_bytes(), 256),
                                ahead,
                                behind,
                            });
                        }
                    }
                }
            }
            let mut walk = repo.revwalk()?;
            walk.push(id)?;
            for oid in walk.take(HISTORY_LIMIT) {
                let commit = repo.find_commit(oid?)?;
                history.push(Revision {
                    id: commit.id().to_string(),
                    subject: label(commit.summary_bytes().unwrap_or_default(), 280),
                    author: label(commit.author().name_bytes(), 100),
                    seconds: commit.time().seconds(),
                });
            }
            (branch, Some(id.to_string()))
        }
        Err(e) if e.code() == ErrorCode::UnbornBranch => {
            let head = repo.find_reference("HEAD")?;
            (
                head.symbolic_target_bytes()
                    .and_then(|n| n.strip_prefix(b"refs/heads/"))
                    .map(|n| label(n, 256)),
                None,
            )
        }
        Err(e) => return Err(e),
    };

    let mut options = StatusOptions::new();
    options
        .include_untracked(true)
        .recurse_untracked_dirs(false)
        .include_ignored(false)
        .exclude_submodules(true)
        .update_index(false);
    let status = repo.statuses(Some(&mut options))?;
    Ok(Snapshot {
        name,
        branch,
        head,
        tracking,
        total: status.len(),
        changes: status.iter().take(FILE_LIMIT).map(change).collect(),
        history,
    })
}

fn inspect(path: &Path) -> Result<Snapshot, &'static str> {
    let path = path.canonicalize().map_err(|_| NOT_REPO)?;
    let repo = Repository::open_ext(
        &path,
        RepositoryOpenFlags::NO_SEARCH,
        std::iter::empty::<&Path>(),
    )
    .map_err(|_| NOT_REPO)?;
    if repo.workdir().and_then(|p| p.canonicalize().ok()).as_ref() != Some(&path) {
        return Err(NOT_REPO);
    }
    let name = label(
        path.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .as_bytes(),
        180,
    );
    read(&repo, name).map_err(|_| READ_ERROR)
}

#[tauri::command]
pub(crate) async fn git_snapshot(
    state: State<'_, Workspace>,
    choose: bool,
) -> Result<Option<Snapshot>, &'static str> {
    // Serialize picker, scan and close. Only replace a working selection on success.
    let mut current = state.0.try_lock().map_err(|_| BUSY)?;
    let path = if choose {
        let picked = rfd::AsyncFileDialog::new()
            .set_title(crate::ui_text(
                "Choose a Git repository",
                "Git-Repository auswählen",
            ))
            .pick_folder()
            .await;
        let Some(folder) = picked else {
            return Ok(None);
        };
        folder.path().to_path_buf()
    } else {
        let Some(path) = current.clone() else {
            return Ok(None);
        };
        path
    };
    let (path, snapshot) = tokio::task::spawn_blocking(move || {
        let path = path.canonicalize().map_err(|_| NOT_REPO)?;
        inspect(&path).map(|snapshot| (path, snapshot))
    })
    .await
    .map_err(|_| READ_ERROR)??;
    *current = Some(path);
    Ok(Some(snapshot))
}

#[tauri::command]
pub(crate) async fn git_close(state: State<'_, Workspace>) -> Result<(), String> {
    *state.0.lock().await = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use git2::{RepositoryInitOptions, Signature};
    use std::fs;

    struct Project(PathBuf);
    impl Project {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("alpty-test-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&root).unwrap();
            Self(root)
        }
        fn init(&self) -> Repository {
            Repository::init_opts(
                &self.0,
                RepositoryInitOptions::new().initial_head("main").unwrap(),
            )
            .unwrap()
        }
    }
    impl Drop for Project {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn commit(repo: &Repository, label: &str) -> git2::Oid {
        let sig = Signature::now("Example", "author@example.org").unwrap();
        let tree = repo
            .find_tree(repo.index().unwrap().write_tree().unwrap())
            .unwrap();
        let prev = repo.head().ok().map(|h| h.peel_to_commit().unwrap());
        let parents = prev.iter().collect::<Vec<_>>();
        repo.commit(Some("HEAD"), &sig, &sig, label, &tree, &parents)
            .unwrap()
    }

    #[test]
    fn only_the_selected_root_is_opened() {
        let p = Project::new();
        assert!(matches!(inspect(&p.0), Err(NOT_REPO)));
        let repo = p.init();
        fs::create_dir(p.0.join("nested")).unwrap();
        assert!(matches!(inspect(&p.0.join("nested")), Err(NOT_REPO)));
        assert!(matches!(inspect(repo.path()), Err(NOT_REPO)));
        let result = inspect(&p.0).unwrap();
        assert_eq!(result.branch.as_deref(), Some("main"));
        assert!(result.head.is_none() && result.history.is_empty());
    }

    #[test]
    fn reads_both_columns_without_touching_index_or_exposing_ignored_files() {
        let p = Project::new();
        let repo = p.init();
        fs::write(p.0.join("notes.txt"), "first").unwrap();
        fs::write(p.0.join(".gitignore"), "ignore-me\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("notes.txt")).unwrap();
        index.add_path(Path::new(".gitignore")).unwrap();
        index.write().unwrap();
        let first = commit(&repo, "First revision");
        let second = commit(&repo, "Second revision");
        assert_eq!(inspect(&p.0).unwrap().total, 0);
        repo.remote("origin", "https://example.invalid/repo.git")
            .unwrap();
        repo.reference("refs/remotes/origin/main", first, false, "test")
            .unwrap();
        repo.find_branch("main", git2::BranchType::Local)
            .unwrap()
            .set_upstream(Some("origin/main"))
            .unwrap();
        fs::write(p.0.join("notes.txt"), "stage").unwrap();
        index.add_path(Path::new("notes.txt")).unwrap();
        index.write().unwrap();
        fs::write(p.0.join("notes.txt"), "separate edit").unwrap();
        fs::write(p.0.join("extra.txt"), "new").unwrap();
        fs::write(p.0.join("ignore-me"), "ignored").unwrap();
        let original = fs::read(repo.path().join("index")).unwrap();
        let state = inspect(&p.0).unwrap();
        assert_eq!(state.history[0].subject, "Second revision");
        assert_eq!(state.history[1].id, first.to_string());
        let tracking = state.tracking.unwrap();
        assert_eq!(
            (tracking.name.as_str(), tracking.ahead, tracking.behind),
            ("origin/main", 1, 0)
        );
        assert_eq!(state.total, 2);
        let changes = state
            .changes
            .iter()
            .find(|c| c.path == "notes.txt")
            .unwrap();
        assert_eq!((changes.index, changes.worktree), ("modified", "modified"));
        assert!(state
            .changes
            .iter()
            .any(|c| c.worktree == "untracked" && c.path == "extra.txt"));
        assert_eq!(fs::read(repo.path().join("index")).unwrap(), original);
        repo.set_head_detached(second).unwrap();
        let state = inspect(&p.0).unwrap();
        assert!(state.branch.is_none() && state.tracking.is_none());
        assert_eq!(state.head.unwrap(), second.to_string());
    }

    #[test]
    fn history_and_status_results_are_bounded() {
        let p = Project::new();
        let repo = p.init();
        for _ in 0..=HISTORY_LIMIT {
            commit(&repo, "Empty revision");
        }
        for i in 0..=FILE_LIMIT {
            fs::write(p.0.join(format!("change-{i}.txt")), b"").unwrap();
        }
        let result = inspect(&p.0).unwrap();
        assert_eq!(result.changes.len(), FILE_LIMIT);
        assert_eq!(result.history.len(), HISTORY_LIMIT);
        assert_eq!(result.total, FILE_LIMIT + 1);
        assert_eq!(label("a\n\u{202e}xyz".as_bytes(), 4), "a\\n\\u{202e}x…");
    }
}
