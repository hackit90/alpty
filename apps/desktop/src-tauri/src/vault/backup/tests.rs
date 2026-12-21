use super::*;
use crate::vault::VaultEntry;
use std::{fs, path::PathBuf};

struct Fixture {
    root: PathBuf,
    live: PathBuf,
    copy: PathBuf,
    slot: VaultSlot,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("alpty-backup-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("app")).unwrap();
        Self {
            live: root.join("app/vault.json"),
            copy: root.join("test.alptyvault"),
            slot: VaultSlot::default(),
            root,
        }
    }

    fn create(&self) {
        *self.slot.lock() = Some(Vault::create(&self.live, "example").unwrap());
    }

    fn restore(&self, password: &str) -> Result<(), String> {
        restore(
            &self.slot,
            self.slot.unlock_ticket(),
            &self.live,
            &self.copy,
            Zeroizing::new(password.into()),
        )
    }

    fn verify(&self, password: &str) -> Result<usize, String> {
        verify(
            &self.slot,
            self.slot.unlock_ticket(),
            &self.copy,
            Zeroizing::new(password.into()),
        )
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap();
    }
}

#[test]
fn verification_counts_the_backup_without_touching_an_existing_vault() {
    let f = Fixture::new();
    f.create();
    let session = f.slot.session().unwrap();
    let live = fs::read(&f.live).unwrap();
    let mut copy = Vault::create(&f.copy, "earlier").unwrap();
    copy.put(VaultEntry {
        id: "copy".into(),
        label: "offline".into(),
        kind: "password".into(),
        username: None,
        secret: "sample".into(),
        public_key: None,
    })
    .unwrap();
    drop(copy);
    let saved = fs::read(&f.copy).unwrap();
    assert_eq!(
        f.verify("example").unwrap_err(),
        VaultError::Decrypt.to_string()
    );
    assert_eq!(f.verify("earlier").unwrap(), 1);
    assert_eq!(f.slot.session().unwrap(), session);
    assert!(f.slot.lock().as_ref().unwrap().list().is_empty());
    assert!(fs::read(&f.live).unwrap() == live);
    assert!(fs::read(&f.copy).unwrap() == saved);
}

#[test]
fn verifying_an_empty_backup_neither_creates_a_vault_nor_unlocks_it() {
    let f = Fixture::new();
    Vault::create(&f.copy, "example").unwrap();
    assert_eq!(f.verify("example").unwrap(), 0);
    assert!(f.slot.lock().is_none());
    assert_eq!(fs::read_dir(f.live.parent().unwrap()).unwrap().count(), 0);
    let ticket = f.slot.unlock_ticket();
    f.slot.manual_lock();
    assert_eq!(
        verify(&f.slot, ticket, &f.copy, Zeroizing::new("example".into())).unwrap_err(),
        LOCKED
    );
}

#[test]
fn roundtrip_keeps_the_exact_authenticated_bytes_and_stays_locked() {
    let f = Fixture::new();
    f.create();
    f.slot
        .lock()
        .as_mut()
        .unwrap()
        .put(VaultEntry {
            id: "id".into(),
            label: "test label".into(),
            kind: "password".into(),
            username: None,
            secret: "test value".into(),
            public_key: None,
        })
        .unwrap();
    let bytes = fs::read(&f.live).unwrap();
    Backup::begin(&f.slot)
        .unwrap()
        .save(&f.slot, &f.copy)
        .unwrap();
    assert!(fs::read(&f.copy).unwrap() == bytes);
    let contents = fs::read_to_string(&f.copy).unwrap();
    assert!(!contents.contains("test value") && !contents.contains("test label"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&f.copy).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    *f.slot.lock() = None;
    fs::remove_file(&f.live).unwrap();
    let old_ticket = f.slot.unlock_ticket();
    f.restore("example").unwrap();
    assert_ne!(f.slot.unlock_ticket(), old_ticket);
    assert!(f.slot.lock().is_none());
    assert!(fs::read(&f.live).unwrap() == bytes);
    assert!(Vault::unlock(&f.live, "example")
        .unwrap()
        .get("id")
        .is_some());
}

#[test]
fn canceled_picker_lock_or_reunlock_cannot_complete_an_old_request() {
    let f = Fixture::new();
    assert!(Backup::begin(&f.slot).is_err());
    f.create();
    drop(Backup::begin(&f.slot).unwrap());
    assert!(!f.copy.exists());
    let pending = Backup::begin(&f.slot).unwrap();
    let earlier = Backup::begin(&f.slot).unwrap();
    *f.slot.lock() = None;
    assert_eq!(pending.save(&f.slot, &f.copy).unwrap_err(), LOCKED);
    *f.slot.lock() = Some(Vault::unlock(&f.live, "example").unwrap());
    assert_eq!(earlier.save(&f.slot, &f.copy).unwrap_err(), LOCKED);
    assert!(!f.copy.exists());
}

#[test]
fn export_rejects_concurrent_edits_in_memory_or_on_disk() {
    let f = Fixture::new();
    f.create();
    let pending = Backup::begin(&f.slot).unwrap();
    f.slot.lock().as_mut().unwrap().save().unwrap();
    assert_eq!(
        pending.save(&f.slot, &f.copy).unwrap_err(),
        VaultError::Changed.to_string()
    );
    let pending = Backup::begin(&f.slot).unwrap();
    fs::write(&f.live, b"external edit").unwrap();
    assert_eq!(
        pending.save(&f.slot, &f.copy).unwrap_err(),
        VaultError::Changed.to_string()
    );
    assert!(!f.copy.exists());
    assert_eq!(fs::read(&f.live).unwrap(), b"external edit");
}

#[test]
fn extra_plaintext_in_sealed_object_cannot_leave_or_enter_the_vault() {
    let f = Fixture::new();
    f.create();
    let pending = Backup::begin(&f.slot).unwrap();
    let mut edited: serde_json::Value =
        serde_json::from_slice(&fs::read(&f.live).unwrap()).unwrap();
    edited["sealed"]["comment"] = "unverified field".into();
    fs::write(&f.live, edited.to_string()).unwrap();
    assert!(pending.save(&f.slot, &f.copy).is_err());
    assert!(!f.copy.exists());
    *f.slot.lock() = None;
    assert!(Vault::unlock(&f.live, "example").is_err());
    fs::rename(&f.live, &f.copy).unwrap();
    assert_eq!(
        f.verify("example").unwrap_err(),
        VaultError::Invalid.to_string()
    );
    assert_eq!(
        f.restore("example").unwrap_err(),
        VaultError::Invalid.to_string()
    );
    assert!(!f.live.exists());
}

#[test]
fn restore_rejects_large_files_and_other_writers_without_creating_a_vault() {
    let f = Fixture::new();
    let file = fs::File::create(&f.copy).unwrap();
    file.set_len(crate::vault::file::MAX_VAULT_BYTES + 1)
        .unwrap();
    drop(file);
    assert_eq!(
        f.restore("example").unwrap_err(),
        VaultError::TooLarge.to_string()
    );
    fs::remove_file(&f.copy).unwrap();
    Vault::create(&f.copy, "example").unwrap();
    let _writer = lock_vault(&f.live).unwrap();
    assert_eq!(
        f.restore("example").unwrap_err(),
        VaultError::Busy.to_string()
    );
    assert!(!f.live.exists());
}

#[cfg(unix)]
#[test]
fn symbolic_links_are_not_a_source_or_a_missing_vault() {
    let f = Fixture::new();
    std::os::unix::fs::symlink(f.root.join("missing"), &f.copy).unwrap();
    assert_eq!(
        f.restore("example").unwrap_err(),
        VaultError::NotRegular.to_string()
    );
    fs::rename(&f.copy, &f.live).unwrap();
    assert_eq!(
        require_absent(&f.live).unwrap_err(),
        VaultError::NotRegular.to_string()
    );
    assert!(f.live.is_symlink());
}

#[test]
fn export_rejects_existing_files_and_the_app_data_directory() {
    let f = Fixture::new();
    f.create();
    let save = |path: &Path| Backup::begin(&f.slot).unwrap().save(&f.slot, path);
    fs::write(&f.copy, b"keep").unwrap();
    assert_eq!(save(&f.copy).unwrap_err(), NEW_NAME);
    assert_eq!(fs::read(&f.copy).unwrap(), b"keep");
    let forbidden = f.live.with_extension(EXTENSION);
    assert_eq!(save(&forbidden).unwrap_err(), OUTSIDE);
    #[cfg(unix)]
    {
        let alias = f.root.join("alias");
        std::os::unix::fs::symlink(f.live.parent().unwrap(), &alias).unwrap();
        assert_eq!(save(&alias.join("vault.alptyvault")).unwrap_err(), OUTSIDE);
    }
    assert!(!forbidden.exists());
    assert!(save(&f.root.join("wrong.txt")).is_err());
}

#[test]
fn manual_lock_and_concurrent_unlock_prevent_restore() {
    let f = Fixture::new();
    let ticket = f.slot.unlock_ticket();
    f.slot.manual_lock();
    let result = restore(
        &f.slot,
        ticket,
        &f.live,
        &f.copy,
        Zeroizing::new("example".into()),
    );
    assert_eq!(result.unwrap_err(), LOCKED);
    let _opening = f.slot.opening.lock();
    assert_eq!(
        f.restore("example").unwrap_err(),
        VaultError::Busy.to_string()
    );
    assert!(!f.live.exists());
}

#[test]
fn restore_requires_absent_target_and_inactive_slot_even_after_file_selection() {
    let f = Fixture::new();
    Vault::create(&f.copy, "example").unwrap();
    require_absent(&f.live).unwrap();
    fs::write(&f.live, b"another instance").unwrap();
    assert_eq!(
        f.restore("example").unwrap_err(),
        VaultError::AlreadyExists.to_string()
    );
    assert_eq!(fs::read(&f.live).unwrap(), b"another instance");
    fs::remove_file(&f.live).unwrap();
    f.create();
    fs::remove_file(&f.live).unwrap();
    assert_eq!(
        f.restore("example").unwrap_err(),
        VaultError::AlreadyExists.to_string()
    );
    assert!(f.slot.lock().is_some());
    assert!(!f.live.exists());
}

#[test]
fn restore_rejects_wrong_password_and_tampering_even_for_an_empty_vault() {
    let f = Fixture::new();
    Vault::create(&f.copy, "example").unwrap();
    assert_eq!(
        f.restore("wrong").unwrap_err(),
        VaultError::Decrypt.to_string()
    );
    let mut data: serde_json::Value = serde_json::from_slice(&fs::read(&f.copy).unwrap()).unwrap();
    data["sealed"]["nonce"] = "AAAAAAAAAAAAAAAA".into();
    fs::write(&f.copy, data.to_string()).unwrap();
    assert_eq!(
        f.restore("example").unwrap_err(),
        VaultError::Decrypt.to_string()
    );
    fs::write(&f.copy, b"broken").unwrap();
    assert_eq!(
        f.restore("example").unwrap_err(),
        VaultError::Invalid.to_string()
    );
    assert!(f.slot.lock().is_none());
    assert!(!f.live.exists());
}

#[test]
fn legacy_file_without_a_password_verifier_cannot_be_backed_up_or_restored() {
    let f = Fixture::new();
    let legacy = serde_json::json!({
        "salt": "AAAAAAAAAAAAAAAAAAAAAA==", "argon2_m_cost": 8192,
        "argon2_t_cost": 1, "argon2_p_cost": 1, "entries": []
    })
    .to_string();
    fs::write(&f.live, &legacy).unwrap();
    *f.slot.lock() = Some(Vault::unlock(&f.live, "example").unwrap());
    assert!(matches!(Backup::begin(&f.slot), Err(error) if error == LEGACY));
    *f.slot.lock() = None;
    fs::rename(&f.live, &f.copy).unwrap();
    assert!(f.verify("example").is_err());
    assert!(f.restore("example").is_err());
    assert!(!f.live.exists());
    assert_eq!(fs::read_to_string(&f.copy).unwrap(), legacy);
}
