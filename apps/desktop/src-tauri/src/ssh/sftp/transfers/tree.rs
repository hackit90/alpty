//! A folder is one cancellable ticket. Preflight a bounded manifest before
//! writing, including empty folders. Neither side accepts links or merges.
use std::{
    collections::HashSet,
    io,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use super::integrity;
use anyhow::{bail, ensure, Context, Result};
use russh_sftp::{
    client::{error::Error as SftpError, RawSftpSession, SftpSession},
    protocol::{FileAttributes, OpenFlags, StatusCode},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::ipc::Channel;
use tokio::{fs, io::AsyncWriteExt, sync::oneshot, time::timeout};
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux::publish;
#[cfg(target_os = "linux")]
pub(super) use linux::unlink;
pub(super) mod staging;
use staging::Staging;

use super::super::{open, session, CONNECT_TIMEOUT};
use super::{
    stream, ui_text, valid_local_name, AppState, Input, Job, Local, Progress, FILES_ONLY,
    INCOMPLETE, INVALID,
};

const MAX_ENTRIES: usize = 10_000;
const MAX_DEPTH: usize = 64;
const MAX_PATH_BYTES: usize = 4096;
const MAX_BYTES: u64 = 1 << 40;

fn limits() -> &'static str {
    ui_text(
        "The folder exceeds 10,000 entries, 64 levels, 4,096 path bytes or 1 TiB.",
        "Der Ordner überschreitet 10 000 Einträge, 64 Ebenen, 4096 Pfadbytes oder 1 TiB.",
    )
}
fn unsupported() -> &'static str {
    ui_text(
        "Only regular files and folders can be copied. Exclude links and special files from the selection.",
        "Nur reguläre Dateien und Ordner sind erlaubt. Links oder Sonderdateien bitte aus der Auswahl ausschließen.",
    )
}
fn conflict() -> &'static str {
    ui_text(
        "An item with this name already exists. Choose another destination.",
        "Ein Eintrag mit diesem Namen existiert bereits. Wähle ein anderes Ziel.",
    )
}
fn changed() -> &'static str {
    ui_text(
        "The folder changed during transfer.",
        "Der Ordner wurde während der Übertragung geändert.",
    )
}

#[derive(Serialize)]
pub(super) struct Details {
    // count is absent while discovering files.
    items: usize,
    count: Option<usize>,
    path: String,
}

struct Reporter<'a> {
    verify: bool,
    channel: &'a Channel<Progress>,
    last: Option<Instant>,
}

impl Reporter<'_> {
    fn checking(
        &mut self,
        bytes: u64,
        total: Option<u64>,
        items: usize,
        count: Option<usize>,
        path: &str,
        size: u64,
    ) -> Result<()> {
        if size < super::CHUNK as u64
            && self
                .last
                .is_some_and(|t| t.elapsed() < Duration::from_millis(80))
        {
            return Ok(());
        }
        self.channel.send(Progress {
            verifying: true,
            bytes,
            total,
            request: 0,
            tree: Some(Details {
                items,
                count,
                path: path.to_owned(),
            }),
        })?;
        self.last = None;
        Ok(())
    }

    fn send(
        &mut self,
        bytes: u64,
        total: Option<u64>,
        items: usize,
        count: Option<usize>,
        path: &str,
    ) -> Result<()> {
        if self
            .last
            .is_some_and(|t| t.elapsed() < Duration::from_millis(80))
            && Some(items) != count
        {
            return Ok(());
        }
        self.channel.send(Progress {
            verifying: false,
            bytes,
            total,
            request: 0,
            tree: Some(Details {
                items,
                count,
                path: path.to_owned(),
            }),
        })?;
        self.last = Some(Instant::now());
        Ok(())
    }
}

#[derive(Default)]
struct Plan {
    entries: Vec<Entry>,
    bytes: u64,
}
struct Entry {
    relative: String,
    // None is a directory. A zero-byte regular file is Some(0).
    size: Option<u64>,
}

impl Plan {
    fn push(&mut self, parent: &str, name: &str, size: Option<u64>) -> Result<()> {
        ensure!(valid_local_name(name), INVALID);
        ensure!(self.entries.len() < MAX_ENTRIES, limits());
        ensure!(parent.len() + 1 + name.len() <= MAX_PATH_BYTES, limits());
        let relative = if parent.is_empty() {
            name.to_owned()
        } else {
            format!("{parent}/{name}")
        };
        ensure!(relative.split('/').count() <= MAX_DEPTH, limits());
        self.bytes = self
            .bytes
            .checked_add(size.unwrap_or(0))
            .filter(|n| *n <= MAX_BYTES)
            .context(limits())?;
        self.entries.push(Entry { relative, size });
        Ok(())
    }

    // A breadth-first walk keeps the call stack and the number of open
    // directory handles constant. Each parent precedes all of its children.
    fn next_dir(&self, index: &mut usize) -> Option<String> {
        while let Some(item) = self.entries.get(*index) {
            *index += 1;
            if item.size.is_none() {
                return Some(item.relative.clone());
            }
        }
        None
    }
}

pub(super) fn is_link(metadata: &std::fs::Metadata) -> bool {
    // Windows junctions and other reparse points may not look like symlinks.
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    metadata.is_symlink()
}

pub(super) async fn local_dir(path: &Path) -> Result<PathBuf> {
    let meta = fs::symlink_metadata(path).await?;
    ensure!(meta.is_dir() && !is_link(&meta), unsupported());
    Ok(fs::canonicalize(path).await?)
}

pub(super) async fn open_local(path: &Path) -> Result<fs::File> {
    let meta = fs::symlink_metadata(path).await?;
    ensure!(meta.is_file() && !is_link(&meta), FILES_ONLY);
    // Prevent a link swap between the metadata check and OPEN. Nonblocking
    // also keeps a substituted Unix FIFO from hanging the transfer.
    #[cfg(target_os = "linux")]
    let file = {
        use rustix::fs::OFlags;
        linux::open(path, OFlags::RDONLY | OFlags::NONBLOCK | OFlags::NOCTTY).await?
    };
    #[cfg(not(target_os = "linux"))]
    let file = {
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(target_os = "macos")]
        options.custom_flags(0x20000000 | 0x00000004); // O_NOFOLLOW_ANY | O_NONBLOCK
        #[cfg(windows)]
        options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
        options.open(path).await?
    };
    let actual = file.metadata().await?;
    ensure!(actual.is_file() && !is_link(&actual), FILES_ONLY);
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(
            (meta.dev(), meta.ino()) == (actual.dev(), actual.ino()),
            changed()
        );
    }
    Ok(file)
}

async fn scan_local(root: &Path, report: &mut Reporter<'_>) -> Result<Plan> {
    let mut plan = Plan::default();
    let mut folder = Some(String::new());
    let mut index = 0;
    while let Some(dir) = folder {
        let path = root.join(&dir);
        ensure!(local_dir(&path).await? == path, changed());
        let mut listing = fs::read_dir(&path).await?;
        while let Some(entry) = listing.next_entry().await? {
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| anyhow::anyhow!(INVALID))?;
            let meta = fs::symlink_metadata(entry.path()).await?;
            ensure!(
                !is_link(&meta) && (meta.is_file() || meta.is_dir()),
                "{} · {name}",
                unsupported()
            );
            plan.push(&dir, &name, meta.is_file().then_some(meta.len()))?;
            report.send(plan.bytes, None, plan.entries.len(), None, &dir)?;
        }
        folder = plan.next_dir(&mut index);
    }
    Ok(plan)
}

fn join(root: &str, part: &str) -> String {
    if part.is_empty() {
        root.to_string()
    } else {
        format!("{}/{part}", root.trim_end_matches('/'))
    }
}

async fn scan_remote(sftp: &RawSftpSession, root: &str, report: &mut Reporter<'_>) -> Result<Plan> {
    let mut plan = Plan::default();
    let mut folder = Some(String::new());
    let mut index = 0;
    while let Some(dir) = folder {
        let path = join(root, &dir);
        ensure!(sftp.lstat(&path).await?.attrs.is_dir(), unsupported());
        // The high-level read_dir buffers an entire directory. Read one
        // bounded SFTP page at a time, stopping as soon as a limit is hit.
        let handle = sftp.opendir(&path).await?.handle;
        let mut seen = HashSet::new();
        let mut pages = 0;
        loop {
            let batch = match sftp.readdir(handle.clone()).await {
                Ok(page) => page.files,
                Err(SftpError::Status(status)) if status.status_code == StatusCode::Eof => break,
                Err(e) => return Err(e.into()),
            };
            pages += 1;
            ensure!(!batch.is_empty() && pages <= MAX_ENTRIES + 2, limits());
            for entry in batch {
                let name = entry.filename;
                if matches!(name.as_str(), "." | "..") {
                    continue;
                }
                ensure!(valid_local_name(&name), INVALID);
                ensure!(seen.insert(name.clone()), changed());
                let attrs = if entry.attrs.permissions.is_none()
                    || (entry.attrs.is_regular() && entry.attrs.size.is_none())
                {
                    sftp.lstat(join(&path, &name)).await?.attrs
                } else {
                    entry.attrs
                };
                let size = if attrs.is_dir() {
                    None
                } else if attrs.is_regular() {
                    Some(attrs.size.context(unsupported())?)
                } else {
                    bail!("{} · {name}", unsupported())
                };
                plan.push(&dir, &name, size)?;
                report.send(plan.bytes, None, plan.entries.len(), None, &dir)?;
            }
        }
        sftp.close(handle).await?;
        folder = plan.next_dir(&mut index);
    }
    Ok(plan)
}

async fn listing(state: &AppState, id: &str) -> Result<RawSftpSession> {
    let ssh = session(state, id).map_err(anyhow::Error::msg)?;
    timeout(CONNECT_TIMEOUT, async {
        let channel = ssh.handle.channel_open_session().await?;
        channel.request_subsystem(true, "sftp").await?;
        let raw = RawSftpSession::new(channel.into_stream());
        raw.init().await?;
        Ok(raw)
    })
    .await?
}

pub(super) async fn run(
    job: &Job,
    state: &AppState,
    progress: &Channel<Progress>,
    cancelled: &mut oneshot::Receiver<()>,
) -> Result<u64> {
    ensure!(valid_local_name(&job.name), INVALID);
    let remote = join(&job.directory, &job.name);
    let mut reporter = Reporter {
        verify: job.verify,
        channel: progress,
        last: None,
    };
    reporter.send(0, None, 0, None, "")?;
    let preflight = async {
        job.check_scope().await?;
        let (plan, local, upload) = match &job.local {
            Local::UploadFolder(source) => {
                ensure!(
                    source.file_name().and_then(|s| s.to_str()) == Some(job.name.as_str()),
                    INVALID
                );
                let root = local_dir(source).await?;
                ensure!(job.bound.is_none() || &root == source, changed());
                (scan_local(&root, &mut reporter).await?, root, true)
            }
            Local::DownloadFolder(parent) => {
                let base = local_dir(parent).await?;
                ensure!(job.bound.is_none() || &base == parent, changed());
                let path = base.join(&job.name);
                match fs::symlink_metadata(&path).await {
                    Ok(_) => bail!(conflict()),
                    Err(e) if e.kind() == io::ErrorKind::NotFound => (),
                    Err(e) => return Err(e.into()),
                }
                // Drop this read-only subsystem before opening the streaming
                // connection. Only one subsystem per transfer is active.
                let raw = listing(state, &job.ssh_id).await?;
                (
                    scan_remote(&raw, &remote, &mut reporter).await?,
                    path,
                    false,
                )
            }
            _ => unreachable!(),
        };
        let sftp = open(state, &job.ssh_id).await.map_err(anyhow::Error::msg)?;
        Ok::<_, anyhow::Error>((plan, local, upload, sftp))
    };
    let (plan, local, upload, sftp) = tokio::select! {
        biased;
        _=&mut *cancelled=>bail!(INCOMPLETE),
        result=preflight=>result?
    };
    job.check_scope().await?;
    let copy = Tree {
        remote: &remote,
        local: &local,
        sftp: &sftp,
        plan: &plan,
    };
    if upload {
        copy.upload(&mut reporter, cancelled).await
    } else {
        copy.download(&mut reporter, cancelled).await
    }
}

struct Tree<'a> {
    remote: &'a str,
    local: &'a Path,
    sftp: &'a SftpSession,
    plan: &'a Plan,
}

fn private_folder() -> FileAttributes {
    FileAttributes {
        permissions: Some(0o700),
        ..Default::default()
    }
}

impl Tree<'_> {
    async fn upload(
        &self,
        report: &mut Reporter<'_>,
        cancel: &mut oneshot::Receiver<()>,
    ) -> Result<u64> {
        // SFTP v3 RENAME may race another writer for an empty directory.
        // Reserve the destination with MKDIR. Never merge or replace.
        match self.sftp.symlink_metadata(self.remote).await {
            Ok(_) => bail!(conflict()),
            Err(SftpError::Status(status)) if status.status_code == StatusCode::NoSuchFile => (),
            Err(e) => return Err(e.into()),
        }
        ensure!(
            cancel.try_recv() == Err(oneshot::error::TryRecvError::Empty),
            INCOMPLETE
        );
        self.sftp.create_dir(self.remote).await?;
        // SFTP v3 supplies no stable file ID or conditional unlink. Once
        // published, even a same-size entry could belong to another writer.
        // Leave partial results in place and report their destination.
        let result = async {
            ensure!(
                self.sftp.symlink_metadata(self.remote).await?.is_dir(),
                changed()
            );
            let canonical = self.sftp.canonicalize(self.remote).await?;
            self.sftp
                .set_metadata(self.remote, private_folder())
                .await?;
            self.write_remote(&canonical, report, cancel).await
        }
        .await;
        if let Err(e) = result {
            bail!(
                "{e:#}. {} {}",
                ui_text(
                    "Upload incomplete. Check partial files in",
                    "Upload unvollständig. Prüfe die Dateien in"
                ),
                self.remote
            );
        }
        Ok(self.plan.bytes)
    }

    async fn write_remote(
        &self,
        canonical: &str,
        report: &mut Reporter<'_>,
        cancel: &mut oneshot::Receiver<()>,
    ) -> Result<()> {
        let mut done = 0;
        let count = Some(self.plan.entries.len());
        let total = Some(self.plan.bytes);
        report.last = None;
        for (index, entry) in self.plan.entries.iter().enumerate() {
            let rel = &entry.relative;
            let local = self.local.join(rel);
            let remote = join(self.remote, rel);
            report.send(done, total, index, count, rel)?;
            ensure!(
                cancel.try_recv() == Err(oneshot::error::TryRecvError::Empty),
                INCOMPLETE
            );
            let parent = rel.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
            ensure!(
                self.sftp.canonicalize(join(self.remote, parent)).await? == join(canonical, parent),
                changed()
            );
            let Some(size) = entry.size else {
                ensure!(local_dir(&local).await? == local, changed());
                self.sftp.create_dir(&remote).await?;
                self.sftp.set_metadata(&remote, private_folder()).await?;
                continue;
            };
            ensure!(fs::canonicalize(&local).await? == local, changed());
            let mut source = open_local(&local).await?;
            ensure!(source.metadata().await?.len() == size, changed());
            if report.verify {
                // Reserve a private sibling and only expose the final filename
                // after an independent SFTP read has matched the source.
                let dir = join(self.remote, parent);
                let (temp, mut output) = super::stage(self.sftp, &dir).await?;
                let writing = async {
                    let mut hash = Sha256::new();
                    let bytes = stream(
                        Input::Reader(&mut source),
                        &mut output,
                        Some(size),
                        Some(&mut hash),
                        |n, _| report.send(done + n, total, index, count, rel),
                    )
                    .await?;
                    output.close().await?;
                    report.checking(done + bytes, total, index, count, rel, bytes)?;
                    integrity::remote(self.sftp, &temp, bytes, hash).await?;
                    ensure!(
                        self.sftp.canonicalize(&dir).await? == join(canonical, parent),
                        changed()
                    );
                    super::ensure_absent(self.sftp, &remote).await?;
                    Ok::<_, anyhow::Error>(bytes)
                };
                let result = async {
                    let bytes = tokio::select! {
                        biased;
                        _=&mut *cancel=>bail!(INCOMPLETE),
                        result=writing=>result?,
                    };
                    ensure!(
                        cancel.try_recv() == Err(oneshot::error::TryRecvError::Empty),
                        INCOMPLETE
                    );
                    self.sftp.rename(&temp, &remote).await?;
                    Ok::<_, anyhow::Error>(bytes)
                }
                .await;
                if result.is_err()
                    && self
                        .sftp
                        .canonicalize(&dir)
                        .await
                        .is_ok_and(|p| p == join(canonical, parent))
                {
                    let _ = self.sftp.remove_file(&temp).await;
                }
                done += result.with_context(|| rel.clone())?;
                continue;
            }
            let mut output = self
                .sftp
                .open_with_flags_and_attributes(
                    &remote,
                    OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
                    FileAttributes {
                        permissions: Some(0o600),
                        ..Default::default()
                    },
                )
                .await?;
            let writing = stream(
                Input::Reader(&mut source),
                &mut output,
                Some(size),
                None,
                |n, _| report.send(done + n, total, index, count, rel),
            );
            let copied = tokio::select! {
                biased;
                _=&mut *cancel=>Err(anyhow::anyhow!(INCOMPLETE)),
                result=writing=>result
            };
            let closed = output.close().await;
            done += copied.with_context(|| rel.clone())?;
            closed?;
        }
        ensure!(
            cancel.try_recv() == Err(oneshot::error::TryRecvError::Empty),
            INCOMPLETE
        );
        report.send(done, total, self.plan.entries.len(), count, "")
    }

    async fn download(
        &self,
        report: &mut Reporter<'_>,
        cancel: &mut oneshot::Receiver<()>,
    ) -> Result<u64> {
        let mut stage = Staging::new(self.local).await?;
        let result = async {
            let bytes = self.write_local(&mut stage, report, cancel).await?;
            stage.verify().await?;
            ensure!(
                cancel.try_recv() == Err(oneshot::error::TryRecvError::Empty),
                INCOMPLETE
            );
            publish_local(&stage.root, self.local).await?;
            Ok::<_, anyhow::Error>(bytes)
        }
        .await;
        if let Err(e) = result {
            if let Err(cleanup) = stage.cleanup().await {
                bail!(
                    "{e:#}. {} {} ({cleanup})",
                    ui_text("Check the temporary folder", "Prüfe den temporären Ordner"),
                    stage.root.display()
                );
            }
            return Err(e);
        }
        result
    }

    async fn write_local(
        &self,
        stage: &mut Staging,
        report: &mut Reporter<'_>,
        cancel: &mut oneshot::Receiver<()>,
    ) -> Result<u64> {
        let mut done = 0;
        let count = Some(self.plan.entries.len());
        let total = Some(self.plan.bytes);
        ensure!(
            self.sftp.symlink_metadata(self.remote).await?.is_dir(),
            unsupported()
        );
        let root = self.sftp.canonicalize(self.remote).await?;
        report.last = None;
        for (index, entry) in self.plan.entries.iter().enumerate() {
            let rel = &entry.relative;
            let remote = join(self.remote, rel);
            let local = stage.root.join(rel);
            report.send(done, total, index, count, rel)?;
            ensure!(
                cancel.try_recv() == Err(oneshot::error::TryRecvError::Empty),
                INCOMPLETE
            );
            let meta = self.sftp.symlink_metadata(&remote).await?;
            ensure!(
                self.sftp.canonicalize(&remote).await? == join(&root, rel),
                changed()
            );
            let parent = local.parent().context(INVALID)?;
            ensure!(local_dir(parent).await? == parent, changed());
            stage.check(parent).await?;
            let Some(size) = entry.size else {
                ensure!(meta.is_dir(), changed());
                stage.mkdir(&local).await?;
                continue;
            };
            ensure!(meta.is_regular() && meta.size == Some(size), changed());
            let mut source = self.sftp.open(&remote).await?;
            let actual = source.metadata().await?;
            ensure!(actual.is_regular() && actual.size == Some(size), changed());
            let mut output = create_local_file(&local, report.verify, true).await?;
            stage.register(&local, &output).await?;
            let copying = async {
                let mut hash = report.verify.then(Sha256::new);
                let bytes = stream(
                    Input::Reader(&mut source),
                    &mut output,
                    Some(size),
                    hash.as_mut(),
                    |n, _| report.send(done + n, total, index, count, rel),
                )
                .await?;
                source.close().await?;
                output.flush().await?;
                output.sync_all().await?;
                if let Some(hash) = hash {
                    report.checking(done + bytes, total, index, count, rel, bytes)?;
                    integrity::local(&mut output, bytes, hash).await?;
                }
                Ok::<_, anyhow::Error>(bytes)
            };
            done += tokio::select! {
                biased;
                _=&mut *cancel=>bail!(INCOMPLETE),
                result=copying=>result.with_context(||rel.clone())?,
            };
        }
        report.send(done, total, self.plan.entries.len(), count, "")?;
        Ok(done)
    }
}

pub(super) async fn create_local_file(
    path: &Path,
    verify: bool,
    _canonical: bool,
) -> io::Result<fs::File> {
    #[cfg(target_os = "linux")]
    {
        use rustix::fs::OFlags;
        let access = if verify { OFlags::RDWR } else { OFlags::WRONLY };
        linux::open(path, access | OFlags::CREATE | OFlags::EXCL).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let mut options = fs::OpenOptions::new();
        options.create_new(true).write(true).read(verify);
        #[cfg(unix)]
        options.mode(0o600);
        #[cfg(target_os = "macos")]
        if _canonical {
            options.custom_flags(0x20000000); // O_NOFOLLOW_ANY
        }
        options.open(path).await
    }
}

async fn create_local_dir(path: &Path) -> Result<()> {
    #[cfg(target_os = "linux")]
    linux::mkdir(path).await?;
    #[cfg(all(unix, not(target_os = "linux")))]
    fs::DirBuilder::new().mode(0o700).create(path).await?;
    #[cfg(not(unix))]
    fs::create_dir(path).await?;
    Ok(())
}

#[cfg(not(target_os = "linux"))]
pub(super) async fn unlink(path: &Path, directory: bool) -> io::Result<()> {
    if directory {
        fs::remove_dir(path).await
    } else {
        fs::remove_file(path).await
    }
}

pub(super) async fn publish_local(from: &Path, to: &Path) -> io::Result<()> {
    let from = from.to_owned();
    let to = to.to_owned();
    tokio::task::spawn_blocking(move || publish(&from, &to)).await?
}

// std::fs::rename can silently replace an existing empty directory. Use
// the platform's exclusive operation even after the initial existence check.
#[cfg(target_os = "macos")]
fn publish(from: &Path, to: &Path) -> io::Result<()> {
    use std::{
        ffi::{c_char, CString},
        os::unix::ffi::OsStrExt,
    };
    unsafe extern "C" {
        fn renamex_np(from: *const c_char, to: *const c_char, flags: u32) -> i32;
    }
    const RENAME_EXCL: u32 = 0x00000004;
    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    // SAFETY: Both CStrings are NUL-terminated and live through this call.
    if unsafe { renamex_np(from.as_ptr(), to.as_ptr(), RENAME_EXCL) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn publish(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileW(from: *const u16, to: *const u16) -> i32;
    }
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>()
    };
    let from = wide(from);
    let to = wide(to);
    // SAFETY: Both paths are valid, NUL-terminated native strings, kept alive
    // through MoveFileW. The source and destination always share a parent.
    if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn publish(_from: &Path, _to: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

#[cfg(test)]
mod tests;
