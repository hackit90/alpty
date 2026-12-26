//! Keep the lock on a stable file: publishing replaces the vault's inode.
use super::VaultError;
use std::{
    fs::{self, File, Metadata, OpenOptions, TryLockError},
    io::{ErrorKind, Read},
    path::Path,
};

pub(super) const MAX_VAULT_BYTES: u64 = 32 * 1024 * 1024;

fn regular(meta: &Metadata) -> Result<(), VaultError> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            // FILE_ATTRIBUTE_REPARSE_POINT includes junctions and other redirects.
            return Err(VaultError::NotRegular);
        }
    }
    if !meta.is_file() {
        return Err(VaultError::NotRegular);
    }
    Ok(())
}

fn inspect(path: &Path) -> Result<Option<Metadata>, VaultError> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            regular(&meta)?;
            Ok(Some(meta))
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub(super) fn exists(path: &Path) -> Result<bool, VaultError> {
    Ok(inspect(path)?.is_some())
}

fn open_regular(path: &Path, lock_file: bool) -> Result<File, VaultError> {
    let before = inspect(path)?;
    if !lock_file && before.is_none() {
        return Err(VaultError::MissingFile);
    }
    let mut options = OpenOptions::new();
    options
        .read(true)
        .write(lock_file)
        .create(lock_file)
        .truncate(false);
    // A link or FIFO can replace a regular file between inspection and open.
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
        #[cfg(target_os = "macos")]
        options.custom_flags(0x100 | 0x4); // O_NOFOLLOW | O_NONBLOCK
        #[cfg(target_os = "linux")]
        {
            use rustix::fs::OFlags;
            // Linux assigns different flag bits on arm64 and x86_64.
            options.custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
        if lock_file {
            options.share_mode(0x1 | 0x2); // share reads and writes, not deletion
        }
    }
    let file = options.open(path)?;
    let actual = file.metadata()?;
    regular(&actual)?;
    #[cfg(unix)]
    if let Some(before) = before {
        use std::os::unix::fs::MetadataExt;
        if (before.dev(), before.ino()) != (actual.dev(), actual.ino()) {
            return Err(VaultError::Changed);
        }
    }
    Ok(file)
}

pub(super) fn open_input(path: &Path) -> Result<File, VaultError> {
    open_regular(path, false)
}

pub(super) fn read_vault(path: &Path) -> Result<Vec<u8>, VaultError> {
    let file = open_input(path)?;
    if file.metadata()?.len() > MAX_VAULT_BYTES {
        return Err(VaultError::TooLarge);
    }
    let mut bytes = Vec::new();
    file.take(MAX_VAULT_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_VAULT_BYTES {
        return Err(VaultError::TooLarge);
    }
    Ok(bytes)
}

/// Hold this handle from the final comparison through the atomic publish.
/// Never unlink the lock file: a waiter could otherwise lock a different inode.
pub(super) fn lock_vault(path: &Path) -> Result<File, VaultError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let lock = open_regular(&path.with_added_extension("lock"), true)?;
    lock.try_lock().map_err(|e| match e {
        TryLockError::WouldBlock => VaultError::Busy,
        TryLockError::Error(e) => VaultError::Io(e),
    })?;
    Ok(lock)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::{tests::tmp_path, Vault};

    #[cfg(target_os = "linux")]
    #[test]
    fn vault_uses_native_no_follow_and_nonblocking_flags() {
        use rustix::fs::{fcntl_getfl, OFlags};
        let path = tmp_path();
        let file = open_regular(&path, true).unwrap();
        let flags = fcntl_getfl(&file).unwrap();
        fs::remove_file(path).unwrap();
        assert!(flags.contains(OFlags::NOFOLLOW | OFlags::NONBLOCK));
    }

    #[test]
    fn reject_directories_and_oversize_files_before_parsing() {
        let path = tmp_path();
        fs::create_dir(&path).unwrap();
        assert!(matches!(Vault::exists(&path), Err(VaultError::NotRegular)));
        assert!(matches!(read_vault(&path), Err(VaultError::NotRegular)));
        fs::remove_dir(&path).unwrap();
        File::create_new(&path)
            .unwrap()
            .set_len(MAX_VAULT_BYTES + 1)
            .unwrap();
        assert!(matches!(
            Vault::unlock(&path, "test"),
            Err(VaultError::TooLarge)
        ));
        fs::remove_file(path).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn vault_and_lock_symlinks_including_broken_links_are_never_followed() {
        use std::os::unix::fs::symlink;
        let path = tmp_path();
        let lock = path.with_added_extension("lock");
        let other = tmp_path();
        symlink(&other, &path).unwrap();
        assert!(matches!(exists(&path), Err(VaultError::NotRegular)));
        assert!(matches!(
            Vault::create(&path, "test"),
            Err(VaultError::NotRegular)
        ));
        assert!(!other.exists());
        fs::remove_file(&path).unwrap();

        let mut vault = Vault::create(&path, "test").unwrap();
        fs::rename(&path, &other).unwrap();
        symlink(&other, &path).unwrap();
        assert!(matches!(
            Vault::unlock(&path, "test"),
            Err(VaultError::NotRegular)
        ));
        assert!(matches!(vault.save(), Err(VaultError::NotRegular)));
        assert!(path.is_symlink());
        fs::remove_file(&path).unwrap();
        fs::rename(&other, &path).unwrap();
        fs::remove_file(&lock).unwrap();
        symlink(&other, &lock).unwrap();
        assert!(matches!(vault.save(), Err(VaultError::NotRegular)));
        assert!(!other.exists());
        assert_eq!(fs::read(&path).unwrap(), vault.previous);
        fs::remove_file(lock).unwrap();
        fs::remove_file(path).unwrap();
    }
}
