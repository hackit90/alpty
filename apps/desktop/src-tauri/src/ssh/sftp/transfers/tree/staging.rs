//! The manifest describes names to copy. Only handles from exclusive local
//! creates establish ownership. A matching pathname alone never authorizes
//! cleanup. A changed or unreadable staging area is left for manual review.
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

use anyhow::{ensure, Result};
use tokio::fs;
use uuid::Uuid;

use super::{changed, create_local_dir, is_link, local_dir, publish_local, unlink};

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Identity {
    volume: u64,
    file: u64,
    birth: std::time::SystemTime,
}

pub(crate) async fn identity(file: &fs::File) -> Result<Identity> {
    let meta = file.metadata().await?;
    ensure!(
        !is_link(&meta) && (meta.is_file() || meta.is_dir()),
        changed()
    );
    #[cfg(unix)]
    let (volume, id) = {
        use std::os::unix::fs::MetadataExt;
        (meta.dev(), meta.ino())
    };
    #[cfg(windows)]
    let (volume, id) = windows_id(file)?;
    ensure!(id != 0, changed());
    Ok(Identity {
        volume,
        file: id,
        birth: meta.created()?,
    })
}

#[cfg(windows)]
fn windows_id(file: &fs::File) -> std::io::Result<(u64, u64)> {
    use std::os::windows::io::{AsRawHandle, RawHandle};
    // BY_HANDLE_FILE_INFORMATION uses pairs of DWORDs for FILETIME fields.
    // std::os::windows::fs::MetadataExt::file_index is still nightly-only.
    #[repr(C)]
    #[derive(Default)]
    struct FileInfo {
        attrs: u32,
        times: [[u32; 2]; 3],
        volume: u32,
        size: [u32; 2],
        links: u32,
        index_high: u32,
        index_low: u32,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandle(handle: RawHandle, info: *mut FileInfo) -> i32;
    }
    let mut info = FileInfo::default();
    // SAFETY: file owns a valid handle for the duration of the call and
    // info is a writable, correctly sized and aligned Win32 structure.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok((
        u64::from(info.volume),
        u64::from(info.index_high) << 32 | u64::from(info.index_low),
    ))
}

pub(crate) async fn identify(path: &Path) -> Result<Identity> {
    // O_PATH permits metadata checks without opening devices or blocking on a FIFO.
    #[cfg(target_os = "linux")]
    let file = super::linux::open(path, rustix::fs::OFlags::PATH).await?;
    #[cfg(not(target_os = "linux"))]
    let file = {
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(target_os = "macos")]
        options.custom_flags(0x20000000 | 4); // O_NOFOLLOW_ANY | O_NONBLOCK
        #[cfg(windows)]
        options.custom_flags(0x02000000 | 0x00200000); // directory and reparse point handles
        options.open(path).await?
    };
    identity(&file).await
}

pub(super) struct Staging {
    pub(super) root: PathBuf,
    owned: HashMap<PathBuf, Identity>,
}

impl Staging {
    pub(super) async fn new(dest: &Path) -> Result<Self> {
        let root = dest.with_file_name(format!(".alpty-{}.part", Uuid::new_v4()));
        let mut stage = Self {
            root: root.clone(),
            owned: HashMap::new(),
        };
        stage.mkdir(&root).await?;
        Ok(stage)
    }
    pub(super) async fn mkdir(&mut self, path: &Path) -> Result<()> {
        create_local_dir(path).await?;
        self.owned.insert(path.to_owned(), identify(path).await?);
        Ok(())
    }
    pub(super) async fn register(&mut self, path: &Path, file: &fs::File) -> Result<()> {
        self.owned.insert(path.to_owned(), identity(file).await?);
        Ok(())
    }
    pub(super) async fn check(&self, path: &Path) -> Result<()> {
        ensure!(
            Some(&identify(path).await?) == self.owned.get(path),
            changed()
        );
        Ok(())
    }
    pub(super) async fn verify(&self) -> Result<()> {
        ensure!(local_dir(&self.root).await? == self.root, changed());
        for path in self.owned.keys() {
            self.check(path).await?;
        }
        Ok(())
    }
    pub(super) async fn cleanup(&self) -> Result<()> {
        self.verify().await?;
        // Children before parents. Unknown children prevent an empty-directory
        // removal and are never enumerated or deleted.
        let mut paths = self.owned.keys().collect::<Vec<_>>();
        paths.sort_unstable_by(|a, b| b.cmp(a));
        for path in paths {
            if path != &self.root {
                let parent = path.parent().expect("staged item has a parent");
                ensure!(local_dir(parent).await? == parent, changed());
                self.check(parent).await?;
            }
            self.check(path).await?;
            // If a file was swapped after verification, quarantine it under
            // a fresh private name and check the handle identity again before
            // unlink. Restore an unexpected object without replacing anything.
            let temp = path.with_file_name(format!(".alpty-{}.part", Uuid::new_v4()));
            publish_local(path, &temp).await?;
            if !identify(&temp)
                .await
                .is_ok_and(|id| self.owned.get(path) == Some(&id))
            {
                let _ = publish_local(&temp, path).await;
                anyhow::bail!(changed());
            }
            let directory = fs::symlink_metadata(&temp).await?.is_dir();
            if let Err(error) = unlink(&temp, directory).await {
                let _ = publish_local(&temp, path).await;
                return Err(error.into());
            }
        }
        Ok(())
    }
}
