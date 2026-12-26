use super::*;
use crate::vault::{file, Derivation, KeyType};
use std::fs;

const MASTER: &str = "synthetic local master";
const FILE_PASSWORD: &str = "synthetic travel phrase";
fn password(s: &str) -> Zeroizing<String> {
    Zeroizing::new(s.to_owned())
}

fn entry(id: &str) -> VaultEntry {
    VaultEntry {
        id: id.into(),
        label: format!("Entry {id}"),
        kind: "password".into(),
        username: Some("alice".into()),
        secret: format!("private value {id}"),
        public_key: None,
    }
}

// Use inexpensive, valid v2 parameters for synthetic fixtures. The actual
// export command still uses production parameters and fresh salt and nonce.
fn encrypted(entries: Vec<VaultEntry>, password: &str) -> Vec<u8> {
    let key = Derivation {
        salt: Uuid::new_v4().as_bytes().to_vec(),
        m_cost: 8192,
        t_cost: 1,
        p_cost: 1,
    }
    .derive(password)
    .unwrap();
    Vault::encode_payload(&entries, &key).unwrap()
}

struct Fixture {
    root: PathBuf,
    local: PathBuf,
    source: PathBuf,
    slot: VaultSlot,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("alpty-transfer-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("app")).unwrap();
        let local = root.join("app/vault.json");
        let source = root.join("source.alptyvault");
        let slot = VaultSlot::default();
        fs::write(&local, encrypted(vec![entry("existing")], MASTER)).unwrap();
        *slot.lock() = Some(Vault::unlock(&local, MASTER).unwrap());
        fs::write(
            &source,
            encrypted(vec![entry("first"), entry("second")], FILE_PASSWORD),
        )
        .unwrap();
        Self {
            root,
            local,
            source,
            slot,
        }
    }

    fn begin(&self) -> Backup {
        Backup::begin(&self.slot).unwrap()
    }

    fn preview(&self) -> Preview {
        preview(
            &self.slot,
            &self.begin(),
            &self.source,
            password(FILE_PASSWORD),
        )
        .unwrap()
    }

    fn unchanged(&self, before: &[u8]) {
        let guard = self.slot.lock();
        let live = guard.as_ref().unwrap();
        assert!(live.previous == before && fs::read(&self.local).unwrap() == before);
        assert_eq!(live.entries.len(), 1);
        assert!(live.get("existing").unwrap().secret == entry("existing").secret);
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap();
    }
}

#[test]
fn export_is_selective_private_and_cannot_be_renamed_to_a_backup() {
    let f = Fixture::new();
    let ssh = VaultEntry::generate("Synthetic key".into(), None, KeyType::Ed25519).unwrap();
    let key_id = ssh.id.clone();
    let mut guard = f.slot.lock();
    let vault = guard.as_mut().unwrap();
    vault.put(ssh).unwrap();
    vault.put(entry("omit")).unwrap();
    drop(guard);

    let snapshot = f.begin();
    let ids = ["existing".to_string(), key_id.clone()];
    let exported = prepare_export(
        &f.slot,
        &snapshot,
        &ids,
        password(MASTER),
        password(FILE_PASSWORD),
    )
    .unwrap();
    let path = f.source.with_extension(EXTENSION);
    assert!(snapshot
        .save_copy(&f.slot, &f.source, Some(&exported))
        .is_err());
    assert!(snapshot
        .save_copy(&f.slot, &f.local.with_extension(EXTENSION), Some(&exported))
        .is_err());
    snapshot.save_copy(&f.slot, &path, Some(&exported)).unwrap();
    assert!(snapshot.save_copy(&f.slot, &path, Some(&exported)).is_err());
    assert!(fs::read(&path).unwrap() == exported);
    assert!(fs::read(&f.local).unwrap() == snapshot.bytes);
    let text = std::str::from_utf8(&exported).unwrap();
    for forbidden in [
        "existing",
        "Synthetic key",
        "alice",
        "private value",
        MASTER,
        FILE_PASSWORD,
        "alpine_ty_transfer_v1",
        "PRIVATE KEY",
    ] {
        assert!(!text.contains(forbidden));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o077, 0);
    }
    assert!(matches!(
        read_entries(&path, &exported, MASTER),
        Err(VaultError::Decrypt)
    ));
    assert!(matches!(
        Vault::from_v2(&f.source, FILE_PASSWORD, exported.clone()),
        Err(VaultError::Invalid)
    ));
    let entries = read_entries(&path, &exported, FILE_PASSWORD).unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].id, "existing");
    assert_eq!(entries[1].id, key_id);
    assert!(entries[0].secret == entry("existing").secret);
    assert!(entries[1].public_key.is_some());
    assert!(entries[1].secret == f.slot.lock().as_ref().unwrap().get(&key_id).unwrap().secret);
    let receiver = Fixture::new();
    let result = preview(
        &receiver.slot,
        &receiver.begin(),
        &path,
        password(FILE_PASSWORD),
    )
    .unwrap();
    assert!(result.entries[0].duplicate && !result.entries[1].duplicate);
    assert_eq!(import(&receiver.slot, result.token, &[key_id]).unwrap(), 1);
    let restored = Vault::unlock(&receiver.local, MASTER).unwrap();
    assert!(restored.entries[1].secret == entries[1].secret);
    assert!(restored.entries[1].public_key == entries[1].public_key);
}

#[test]
fn export_requires_reauthentication_distinct_password_and_valid_selection() {
    let f = Fixture::new();
    let before = f.begin();
    let export = |ids: &[String], master, next| {
        prepare_export(&f.slot, &before, ids, password(master), password(next))
    };
    let ids = ["existing".to_owned()];
    for weak in [
        "short",
        "             ",
        "xxxxxxxxxxxx",
        "  abcdefghijk  ",
        MASTER,
        " synthetic local master ",
    ] {
        assert!(export(&ids, MASTER, weak).is_err());
    }
    assert!(check_password(MASTER, "äbcdefghijkl").is_ok());
    assert!(check_password(MASTER, "😃😀😅😂🤣🤣😄😅😜😛😝").is_err());
    assert!(export(&[], MASTER, FILE_PASSWORD).is_err());
    assert!(export(
        &["existing".into(), "existing".into()],
        MASTER,
        FILE_PASSWORD
    )
    .is_err());
    assert_eq!(
        export(&ids, "wrong", FILE_PASSWORD).unwrap_err(),
        VaultError::CurrentPassword.to_string()
    );
    assert!(export(&["absent".into()], MASTER, FILE_PASSWORD).is_err());
    f.unchanged(&before.bytes);
}

#[test]
fn full_backup_preview_is_metadata_only_and_commit_adds_only_selected_entries_once() {
    let f = Fixture::new();
    let before = f.begin();
    let source = fs::read(&f.source).unwrap();
    let result = f.preview();
    let json = serde_json::to_value(&result).unwrap();
    assert_eq!(
        json["entries"][0],
        serde_json::json!({
            "id":"first", "label":"Entry first", "kind":"password", "username":"alice", "duplicate":false
        })
    );
    assert!(!json.to_string().contains("private value"));
    assert!(!json.to_string().contains("source.alptyvault"));
    let ids = ["second".into()];
    assert!(import(&f.slot, Uuid::new_v4(), &ids).is_err());
    assert!(import(&f.slot, result.token, &[]).is_err());
    assert!(import(&f.slot, result.token, &["second".into(), "second".into()]).is_err());
    assert!(import(&f.slot, result.token, &["second".into(), "missing".into()]).is_err());
    f.unchanged(&before.bytes);

    assert_eq!(import(&f.slot, result.token, &ids).unwrap(), 1);
    assert!(import(&f.slot, result.token, &ids).is_err());
    assert_eq!(f.slot.session().unwrap(), before.session);
    assert!(fs::read(&f.source).unwrap() == source);
    let current = Vault::unlock(&f.local, MASTER).unwrap();
    assert_eq!(current.entries.len(), 2);
    assert!(current.get("existing").unwrap().secret == entry("existing").secret);
    assert!(current.entries[1].secret == entry("second").secret);
    assert!(current.get("second").is_none() && current.get("first").is_none());
    assert!(Uuid::parse_str(&current.entries[1].id).is_ok());
    let repeated = f.preview();
    assert!(!repeated.entries[0].duplicate && repeated.entries[1].duplicate);
    assert!(import(&f.slot, repeated.token, &ids).is_err());
}

#[test]
fn source_and_local_conflicts_are_not_selectable_or_overwritable() {
    let f = Fixture::new();
    let before = f.begin();
    let mut by_id = entry("existing");
    by_id.label = "Other".into();
    let mut by_name = entry("other");
    by_name.label = " Entry existing ".into();
    let mut twice = entry("twice");
    twice.label = entry("first").label.clone();
    fs::write(
        &f.source,
        encrypted(vec![by_id, by_name, entry("first"), twice], FILE_PASSWORD),
    )
    .unwrap();
    let result = f.preview();
    assert_eq!(
        result
            .entries
            .iter()
            .map(|e| e.duplicate)
            .collect::<Vec<_>>(),
        [true, true, false, true]
    );
    for id in ["existing", "other", "twice"] {
        assert!(import(&f.slot, result.token, &[id.into(), "first".into()]).is_err());
    }
    f.unchanged(&before.bytes);
}

#[test]
fn stale_source_external_writer_or_busy_target_cannot_partially_import() {
    let f = Fixture::new();
    let before = f.begin();
    let ids = ["first".into(), "second".into()];
    let token = f.preview().token;
    let bytes = fs::read(&f.source).unwrap();
    let replacement = encrypted(vec![entry("first"), entry("second")], FILE_PASSWORD);
    fs::write(&f.source, replacement).unwrap();
    assert_eq!(import(&f.slot, token, &ids).unwrap_err(), stale());
    f.unchanged(&before.bytes);
    fs::write(&f.source, bytes).unwrap();
    assert_eq!(import(&f.slot, token, &ids).unwrap_err(), stale());
    let token = f.preview().token;
    let lock = file::lock_vault(&f.local).unwrap();
    assert_eq!(
        import(&f.slot, token, &ids).unwrap_err(),
        VaultError::Busy.to_string()
    );
    f.unchanged(&before.bytes);
    drop(lock);
    assert_eq!(import(&f.slot, token, &ids).unwrap(), 2);
    assert_eq!(Vault::unlock(&f.local, MASTER).unwrap().entries.len(), 3);

    let f = Fixture::new();
    let token = f.preview().token;
    fs::write(&f.local, b"changed outside the app").unwrap();
    assert_eq!(
        import(&f.slot, token, &ids).unwrap_err(),
        VaultError::Changed.to_string()
    );
    assert_eq!(f.slot.lock().as_ref().unwrap().entries.len(), 1);
    assert!(fs::read(&f.local).unwrap() == b"changed outside the app");
}

#[test]
fn cancellation_edit_expiry_and_new_unlock_invalidate_the_preview() {
    let f = Fixture::new();
    let ids = ["first".into()];
    let token = f.preview().token;
    let newer = f.preview().token;
    cancel(&f.slot, token);
    assert!(import(&f.slot, token, &ids).is_err());
    assert!(f.slot.lock().as_ref().unwrap().pending_import.is_some());
    cancel(&f.slot, newer);
    assert!(import(&f.slot, newer, &ids).is_err());
    let token = f.preview().token;
    f.slot
        .lock()
        .as_mut()
        .unwrap()
        .put(entry("edited"))
        .unwrap();
    assert!(import(&f.slot, token, &ids).is_err());
    let token = f.preview().token;
    let snapshot = f.begin();
    let export = f.source.with_extension(EXTENSION);
    f.slot.lock().as_mut().unwrap().idle.expire_for_test();
    assert_eq!(import(&f.slot, token, &ids).unwrap_err(), LOCKED);
    assert!(f.slot.lock().is_none());
    *f.slot.lock() = Some(Vault::unlock(&f.local, MASTER).unwrap());
    assert!(import(&f.slot, token, &ids).is_err());
    assert!(snapshot
        .save_copy(&f.slot, &export, Some(&snapshot.bytes))
        .is_err());
    assert!(!export.exists());
    let token = f.preview().token;
    f.slot.manual_lock();
    assert_eq!(import(&f.slot, token, &ids).unwrap_err(), LOCKED);
}

#[test]
fn preview_rejects_invalid_types_large_fields_spoofing_and_duplicate_ids() {
    for label in [
        "",
        " ",
        "line\nfeed",
        "right\u{202e}to left",
        "x\u{2067}y",
        &"x".repeat(513),
    ] {
        let mut e = entry("id");
        e.label = label.to_owned();
        assert!(validate([e].iter()).is_err());
    }
    let mut unknown = entry("id");
    unknown.kind = "shell".into();
    assert!(validate([unknown].iter()).is_err());
    assert!(validate([entry("a"), entry("a")].iter()).is_err());
    let too_many = (0..=MAX_ENTRIES)
        .map(|i| entry(&i.to_string()))
        .collect::<Vec<_>>();
    assert!(validate(too_many.iter()).is_err());
    let f = Fixture::new();
    let before = f.begin();
    assert!(preview(&f.slot, &before, &f.source, password("wrong")).is_err());
    assert!(read_entries(
        &f.source.with_extension(EXTENSION),
        &fs::read(&f.source).unwrap(),
        FILE_PASSWORD
    )
    .is_err());
    fs::write(
        &f.source,
        encrypted(vec![entry("a"), entry("a")], FILE_PASSWORD),
    )
    .unwrap();
    assert!(preview(&f.slot, &before, &f.source, password(FILE_PASSWORD)).is_err());
    fs::write(&f.source,b"{\"entries\":[],\"salt\":\"\",\"argon2_m_cost\":1,\"argon2_t_cost\":1,\"argon2_p_cost\":1}").unwrap();
    assert!(preview(&f.slot, &before, &f.source, password(FILE_PASSWORD)).is_err());
    fs::File::create(&f.source)
        .unwrap()
        .set_len(file::MAX_VAULT_BYTES + 1)
        .unwrap();
    assert!(preview(&f.slot, &before, &f.source, password(FILE_PASSWORD)).is_err());
    f.unchanged(&before.bytes);
}
