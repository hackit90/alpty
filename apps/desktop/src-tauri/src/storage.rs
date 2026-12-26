//! JSON stores for profiles, snippets, and encrypted vault data.
use parking_lot::Mutex;
use serde::{de::DeserializeOwned, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::marker::PhantomData;
use std::path::{Path, PathBuf};

/// Stage the complete file beside its destination, with private permissions
/// from the first write. A failed write or rename leaves the old file intact.
pub(crate) fn atomic_write(path: &Path, data: &[u8]) -> io::Result<()> {
    publish(path, data, true)
}

/// Creation is exclusive, even if two app instances race to create a vault.
pub(crate) fn atomic_create(path: &Path, data: &[u8]) -> io::Result<()> {
    publish(path, data, false)
}

fn publish(path: &Path, data: &[u8], replace: bool) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    let result = (|| {
        file.write_all(data)?;
        file.sync_all()?;
        drop(file);
        if replace {
            fs::rename(&tmp, path)
        } else {
            fs::hard_link(&tmp, path)
        }
    })();
    if !replace || result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// Each modification starts from the persisted data, under the same lock.
/// Invalid or unreadable JSON must never be replaced by an empty list.
pub(crate) struct ListStore<T> {
    path: Mutex<PathBuf>,
    item: PhantomData<T>,
}

impl<T: DeserializeOwned + Serialize> ListStore<T> {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path: Mutex::new(path),
            item: PhantomData,
        }
    }

    fn read(path: &Path) -> Result<Vec<T>, String> {
        match fs::read(path) {
            Ok(bytes) => {
                serde_json::from_slice(&bytes).map_err(|e| format!("{}: {e}", path.display()))
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(err) => Err(format!("{}: {err}", path.display())),
        }
    }

    pub fn list(&self) -> Result<Vec<T>, String> {
        Self::read(&self.path.lock())
    }

    /// Prevent a concurrent profile write in this process between checking
    /// the references and committing an operation on the referenced entry.
    pub fn with_list<R>(&self, read: impl FnOnce(&[T]) -> Result<R, String>) -> Result<R, String> {
        let path = self.path.lock();
        read(&Self::read(&path)?)
    }

    pub fn update<R>(&self, change: impl FnOnce(&mut Vec<T>) -> R) -> Result<R, String> {
        self.try_update(|items| Ok(change(items)))
    }

    pub fn try_update<R>(
        &self,
        change: impl FnOnce(&mut Vec<T>) -> Result<R, String>,
    ) -> Result<R, String> {
        let path = self.path.lock();
        let mut list = Self::read(&path)?;
        let result = change(&mut list)?;
        let data = serde_json::to_vec_pretty(&list).map_err(|e| e.to_string())?;
        atomic_write(&path, &data).map_err(|e| format!("{}: {e}", path.display()))?;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temporary_path() -> PathBuf {
        std::env::temp_dir().join(format!("alpty-{}.json", uuid::Uuid::new_v4()))
    }

    #[test]
    fn list_updates_are_persisted_and_create_cannot_overwrite() {
        let path = temporary_path();
        let list = ListStore::<String>::new(path.clone());
        assert!(list.list().unwrap().is_empty());
        list.update(|v| v.push("first".into())).unwrap();
        list.update(|v| v.push("second".into())).unwrap();
        assert!(atomic_create(&path, b"[]").is_err());
        assert_eq!(list.list().unwrap(), ["first", "second"]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn corrupt_store_is_not_silently_replaced() {
        let path = temporary_path();
        fs::write(&path, b"[bad").unwrap();
        let list = ListStore::<String>::new(path.clone());
        assert!(list.list().is_err());
        assert!(list.update(|v| v.push("new".into())).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"[bad");
        fs::remove_file(path).unwrap();
    }
}
