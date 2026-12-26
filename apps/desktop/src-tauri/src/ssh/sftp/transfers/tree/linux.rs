//! Resolve canonical transfer paths without following links in any component.
//! Keep both names relative to the same directory handle during publication.
use std::{ffi::OsStr, io, os::fd::OwnedFd, path::Path};

use rustix::fs::{
    mkdirat, openat2, renameat_with, unlinkat, AtFlags, Mode, OFlags, RenameFlags, ResolveFlags,
    CWD,
};
use tokio::{fs::File, task::spawn_blocking};

fn resolve(path: &Path, flags: OFlags) -> io::Result<OwnedFd> {
    let mode = if flags.contains(OFlags::CREATE) {
        Mode::RUSR | Mode::WUSR
    } else {
        Mode::empty()
    };
    Ok(openat2(
        CWD,
        path,
        flags | OFlags::CLOEXEC,
        mode,
        ResolveFlags::NO_SYMLINKS,
    )?)
}

pub(super) async fn open(path: &Path, flags: OFlags) -> io::Result<File> {
    let path = path.to_owned();
    let fd = spawn_blocking(move || resolve(&path, flags)).await??;
    Ok(File::from_std(fd.into()))
}

fn parent(path: &Path) -> io::Result<(OwnedFd, &OsStr)> {
    let dir = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let name = path.file_name().ok_or(io::ErrorKind::InvalidInput)?;
    Ok((resolve(dir, OFlags::PATH | OFlags::DIRECTORY)?, name))
}

pub(super) async fn mkdir(path: &Path) -> io::Result<()> {
    let path = path.to_owned();
    spawn_blocking(move || {
        let (dir, name) = parent(&path)?;
        Ok(mkdirat(dir, name, Mode::RWXU)?)
    })
    .await?
}

pub(super) fn publish(from: &Path, to: &Path) -> io::Result<()> {
    if from.parent() != to.parent() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let (dir, old) = parent(from)?;
    let new = to.file_name().ok_or(io::ErrorKind::InvalidInput)?;
    // Never fall back to a check followed by an overwriting rename.
    Ok(renameat_with(&dir, old, &dir, new, RenameFlags::NOREPLACE)?)
}

pub(in super::super) async fn unlink(path: &Path, directory: bool) -> io::Result<()> {
    let path = path.to_owned();
    spawn_blocking(move || {
        let (dir, name) = parent(&path)?;
        let flags = if directory {
            AtFlags::REMOVEDIR
        } else {
            AtFlags::empty()
        };
        Ok(unlinkat(dir, name, flags)?)
    })
    .await?
}
