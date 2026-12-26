//! Native vault lifetime. The WebView reports user input, but no WebView timer
//! or focus event is required to expire credentials.
use super::{atomic_write, FileKey, Vault, VaultError};
use parking_lot::{Mutex, MutexGuard};
use std::{
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant, SystemTime},
};
use uuid::Uuid;
use zeroize::Zeroizing;

const LOCKED: &str = "Tresor ist gesperrt.";

pub(super) struct Idle {
    last: Instant,
    wall: SystemTime,
    timeout: Duration,
}

impl Default for Idle {
    fn default() -> Self {
        Self {
            last: Instant::now(),
            wall: SystemTime::now(),
            timeout: Duration::from_secs(15 * 60),
        }
    }
}

impl Vault {
    pub(crate) fn idle_minutes(&mut self, minutes: u8) {
        let minutes = match minutes {
            1 | 5 | 15 | 30 | 60 => u64::from(minutes),
            _ => 15,
        };
        self.idle.timeout = Duration::from_secs(minutes * 60);
    }
}

impl Idle {
    #[cfg(test)]
    pub(super) fn expire_for_test(&mut self) {
        self.wall -= self.timeout;
    }

    fn expired(&self) -> bool {
        // Monotonic time catches a clock adjustment. Wall time also counts
        // time asleep on systems whose monotonic clock pauses in suspend.
        self.last.elapsed() >= self.timeout
            || self
                .wall
                .elapsed()
                .map_or(true, |elapsed| elapsed >= self.timeout)
    }
}

#[derive(Default)]
pub struct VaultSlot {
    current: Mutex<Option<Vault>>,
    generation: AtomicU64,
    // Serialize expensive derivations without preventing the user from locking.
    pub(super) opening: Mutex<()>,
}

impl VaultSlot {
    // Capture before dispatching to the blocking pool. A request waiting in
    // the queue is just as stale after a lock as one already deriving its key.
    pub(crate) fn unlock_ticket(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    // The caller holds the slot mutex, including when installing a restore.
    pub(super) fn invalidate_tickets(&self) {
        self.generation.fetch_add(1, Ordering::Release);
    }

    pub(crate) fn manual_lock(&self) {
        let mut guard = self.current.lock();
        self.invalidate_tickets();
        *guard = None;
    }

    pub(crate) fn open(
        &self,
        ticket: u64,
        path: &Path,
        password: &str,
        create: bool,
        minutes: u8,
    ) -> Result<Uuid, String> {
        let _opening = self.opening.lock();
        if ticket != self.unlock_ticket() {
            return Err(LOCKED.into());
        }
        let mut vault = if create {
            Vault::prepare_new(path, password)
        } else {
            Vault::unlock(path, password)
        }
        .map_err(|e| e.to_string())?;
        vault.idle_minutes(minutes);
        self.install(ticket, vault, create)
    }

    fn install(&self, ticket: u64, vault: Vault, create: bool) -> Result<Uuid, String> {
        let mut guard = self.lock();
        if ticket != self.unlock_ticket() || guard.is_some() {
            return Err(LOCKED.into());
        }
        // Check again after derivation: another process could have changed
        // the password, removed the vault, or created one in the meantime.
        if create {
            vault.create_file()
        } else {
            vault.check_disk()
        }
        .map_err(|e| e.to_string())?;
        let id = vault.session;
        self.invalidate_tickets();
        *guard = Some(vault);
        Ok(id)
    }

    /// Check on every access, including an automatic SSH or RDP reconnect
    /// immediately after wake, before the background task gets a chance to run.
    pub fn lock(&self) -> MutexGuard<'_, Option<Vault>> {
        let mut guard = self.current.lock();
        if guard.as_ref().is_some_and(|vault| vault.idle.expired()) {
            self.invalidate_tickets();
            *guard = None;
        }
        guard
    }

    pub(crate) fn session(&self) -> Result<Uuid, String> {
        self.lock()
            .as_ref()
            .map(|v| v.session)
            .ok_or_else(|| LOCKED.into())
    }

    pub(crate) fn watch(self: &Arc<Self>) {
        let Ok(id) = self.session() else { return };
        let owner = Arc::downgrade(self);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                let Some(slot) = owner.upgrade() else { return };
                if slot.session().ok() != Some(id) {
                    return;
                }
            }
        });
    }

    pub(crate) fn activity(&self, minutes: u8, active: bool) -> bool {
        let mut guard = self.lock();
        let Some(vault) = guard.as_mut() else {
            return false;
        };
        vault.idle_minutes(minutes);
        let idle = &mut vault.idle;
        if idle.expired() {
            self.invalidate_tickets();
            *guard = None;
            return false;
        }
        if active {
            idle.last = Instant::now();
            idle.wall = SystemTime::now();
        }
        true
    }

    // An async result arriving after a lock -> unlock cycle is stale.
    pub(crate) fn commit<T>(
        &self,
        session: Uuid,
        apply: impl FnOnce(&mut Vault) -> Result<T, VaultError>,
    ) -> Result<T, String> {
        let mut guard = self.lock();
        let vault = guard
            .as_mut()
            .filter(|v| v.session == session)
            .ok_or(LOCKED)?;
        apply(vault).map_err(|e| e.to_string())
    }

    pub(crate) fn change_password(
        &self,
        session: Uuid,
        current: Zeroizing<String>,
        replacement: Zeroizing<String>,
    ) -> Result<(), String> {
        if current.is_empty() || replacement.is_empty() {
            return Err(VaultError::Password.to_string());
        }
        if current == replacement {
            return Err(VaultError::UnchangedPassword.to_string());
        }
        // Copy public KDF parameters only. Both slow Argon2 operations run
        // without holding the slot, so a manual or idle lock can still win.
        let params = self.commit(session, |v| Ok(v.key.params.clone()))?;
        let old = params.derive(&current).map_err(|e| e.to_string())?;
        drop(current);
        let next = FileKey::fresh(&replacement).map_err(|e| e.to_string())?;
        drop(replacement);
        self.commit(session, |vault| vault.change_key(old, next, atomic_write))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::tests::{cleanup, tmp_path};
    use std::fs;

    #[test]
    fn manual_lock_cancels_both_queued_and_already_derived_unlocks() {
        let path = tmp_path();
        let slot = VaultSlot::default();
        let ticket = slot.unlock_ticket();
        let candidate = Vault::prepare_new(&path, "test").unwrap();
        slot.manual_lock();
        assert_eq!(slot.install(ticket, candidate, true).unwrap_err(), LOCKED);
        assert_eq!(
            slot.open(ticket, &path, "test", true, 1).unwrap_err(),
            LOCKED
        );
        assert!(!path.exists());

        let candidate = Vault::create(&path, "test").unwrap();
        let ticket = slot.unlock_ticket();
        slot.manual_lock();
        let fresh = slot
            .open(slot.unlock_ticket(), &path, "test", false, 1)
            .unwrap();
        assert_eq!(slot.install(ticket, candidate, false).unwrap_err(), LOCKED);
        assert_eq!(slot.session().unwrap(), fresh);
        slot.manual_lock();
        assert!(slot.lock().is_none());
        cleanup(&path);
    }

    #[test]
    fn a_missing_file_requires_explicit_creation_and_changes_during_unlock_are_rejected() {
        let path = tmp_path();
        let slot = VaultSlot::default();
        let open = |create| slot.open(slot.unlock_ticket(), &path, "test", create, 5);
        assert_eq!(
            open(false).unwrap_err(),
            VaultError::MissingFile.to_string()
        );
        assert!(!path.exists());
        assert!(!path.with_added_extension("lock").exists());
        open(true).unwrap();
        let candidate = slot.lock().take().unwrap();
        let before = fs::read(&path).unwrap();
        assert_eq!(
            open(true).unwrap_err(),
            VaultError::AlreadyExists.to_string()
        );
        assert_eq!(fs::read(&path).unwrap(), before);
        fs::write(&path, b"different").unwrap();
        assert_eq!(
            slot.install(slot.unlock_ticket(), candidate, false)
                .unwrap_err(),
            VaultError::Changed.to_string()
        );
        assert!(slot.lock().is_none());
        cleanup(&path);
    }

    #[test]
    fn native_expiry_cannot_be_undone_by_a_late_activity_or_reconnect() {
        let path = tmp_path();
        let slot = VaultSlot::default();
        *slot.lock() = Some(Vault::create(&path, "test").unwrap());
        assert!(slot.activity(1, true));
        let original = slot.session().unwrap();
        // Simulate sleep. The monotonic timer has not advanced.
        slot.lock().as_mut().unwrap().idle.wall -= Duration::from_secs(61);
        assert!(!slot.activity(60, true));
        assert!(slot.lock().is_none());
        *slot.lock() = Some(Vault::unlock(&path, "test").unwrap());
        assert!(slot.commit(original, |_| Ok(())).is_err());
        assert!(slot.activity(1, true));
        slot.lock().as_mut().unwrap().idle.last -= Duration::from_secs(61);
        assert!(slot.lock().is_none());
        cleanup(&path);
    }

    #[test]
    fn short_timeout_applies_before_first_renderer_event() {
        let path = tmp_path();
        let slot = VaultSlot::default();
        let mut vault = Vault::create(&path, "test").unwrap();
        vault.idle_minutes(1);
        vault.idle.wall -= Duration::from_secs(61);
        *slot.lock() = Some(vault);
        assert!(slot.lock().is_none());
        cleanup(&path);
    }

    #[tokio::test]
    async fn background_vault_expires_without_webview_timers() {
        let path = tmp_path();
        let slot = Arc::new(VaultSlot::default());
        *slot.lock() = Some(Vault::create(&path, "test").unwrap());
        slot.watch();
        slot.lock().as_mut().unwrap().idle.timeout = Duration::ZERO;
        // Inspect the underlying mutex directly. Calling slot.lock() here
        // would also expire the vault and mask a broken watcher.
        tokio::time::timeout(Duration::from_secs(5), async {
            while slot.current.lock().is_some() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .unwrap();
        cleanup(&path);
    }

    #[test]
    fn polling_never_counts_as_activity_and_invalid_minutes_cannot_disable_locking() {
        let path = tmp_path();
        let slot = VaultSlot::default();
        *slot.lock() = Some(Vault::create(&path, "test").unwrap());
        let last = slot.lock().as_ref().unwrap().idle.last;
        assert!(slot.activity(0, false));
        assert!(slot.activity(255, false));
        let guard = slot.lock();
        let idle = &guard.as_ref().unwrap().idle;
        assert_eq!(idle.last, last);
        assert_eq!(idle.timeout, Duration::from_secs(900));
        cleanup(&path);
    }
}
