//! Native vault lifetime. The WebView reports user input, but no WebView timer
//! or focus event is required to expire credentials.
use super::{atomic_write, FileKey, Vault, VaultError};
use parking_lot::{Mutex, MutexGuard};
use std::{
    sync::Arc,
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
pub struct VaultSlot(Mutex<Option<Vault>>);

impl VaultSlot {
    /// Check on every access, including an automatic SSH or RDP reconnect
    /// immediately after wake, before the background task gets a chance to run.
    pub fn lock(&self) -> MutexGuard<'_, Option<Vault>> {
        let mut guard = self.0.lock();
        if guard.as_ref().is_some_and(|vault| vault.idle.expired()) {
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
    use crate::vault::tests::tmp_path;
    use std::fs;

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
        fs::remove_file(path).unwrap();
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
        fs::remove_file(path).unwrap();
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
            while slot.0.lock().is_some() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .unwrap();
        fs::remove_file(path).unwrap();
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
        fs::remove_file(path).unwrap();
    }
}
