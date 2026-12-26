//! Safety checks at the desktop command boundary. Existing vaults and backups
//! remain readable even if the password used when creating them was shorter.
use crate::{
    storage::ListStore,
    ui_text,
    vault::{Vault, VaultEntry, VaultError},
    SessionKind, SessionProfile,
};

pub(super) fn new_password(value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    let mut characters = trimmed.chars();
    let first = characters.next();
    if trimmed.chars().count() < 12 || characters.all(|c| Some(c) == first) {
        return Err(ui_text(
            "Use at least 12 characters and avoid a single repeated character.",
            "Verwende mindestens 12 Zeichen. Ein einzelnes wiederholtes Zeichen reicht nicht.",
        )
        .into());
    }
    Ok(())
}

pub(super) fn check_edit(vault: &Vault, entry: &VaultEntry, editing: bool) -> Result<(), String> {
    // The form can relabel a key, but never turn a password into a key or
    // replace key material. Only the native key picker and generator do that.
    if editing {
        let old = vault
            .get(&entry.id)
            .ok_or_else(|| VaultError::NotFound.to_string())?;
        if old.kind != entry.kind || (old.kind != "password" && !entry.secret.is_empty()) {
            return Err(VaultError::Invalid.to_string());
        }
    } else if entry.kind != "password" || vault.get(&entry.id).is_some() {
        return Err(VaultError::Invalid.to_string());
    }
    Ok(())
}

fn linked(profile: &SessionProfile, id: &str) -> bool {
    let target = match &profile.session {
        SessionKind::Ssh { vault_id, .. }
        | SessionKind::Sftp { vault_id, .. }
        | SessionKind::X11 { vault_id, .. }
        | SessionKind::Rdp { vault_id, .. } => vault_id.as_deref(),
        _ => None,
    };
    target == Some(id)
        || profile
            .gateway
            .as_ref()
            .is_some_and(|route| route.iter().any(|hop| hop.vault_id.as_deref() == Some(id)))
}

pub(super) fn remove(
    profiles: &ListStore<SessionProfile>,
    vault: &mut Vault,
    id: &str,
) -> Result<(), String> {
    profiles.with_list(|items| {
        if items.iter().any(|profile| linked(profile, id)) {
            return Err(ui_text(
                "A saved session uses this entry. Change its credentials or jump hosts first.",
                "Eine gespeicherte Sitzung verwendet diesen Eintrag. Ändere zuerst ihre Zugangsdaten oder Jump Hosts.",
            ).into());
        }
        vault.remove(id).map_err(|e| e.to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn new_password_keeps_unicode_and_excludes_edge_padding() {
        assert!(new_password("   short       ").is_err());
        assert!(new_password(&"🗻".repeat(14)).is_err());
        assert!(new_password("A2345678901🗻").is_ok());
    }

    #[test]
    fn direct_and_later_jump_references_block_deletion() {
        let profile: SessionProfile = serde_json::from_value(json!({
            "id": "test", "name":"Test", "tags":[], "icon_nr":1,
            "session":{"type":"ssh","host":"test.invalid","username":"a","port":22,"auth_kind":"vault","vault_id":"destination"},
            "gateway":[
                {"host":"one.invalid","port":22,"username":"a","auth_kind":"agent"},
                {"host":"two.invalid","port":22,"username":"a","auth_kind":"vault","vault_id":"jump"}
            ]
        })).unwrap();
        assert!(linked(&profile, "destination"));
        assert!(linked(&profile, "jump"));
        assert!(!linked(&profile, "unrelated"));

        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let profiles = ListStore::new(path.join("sessions.json"));
        let mut v = Vault::create(&path.join("vault.json"), "fixture").unwrap();
        let entry = |kind: &str| VaultEntry {
            id: "jump".into(),
            label: "example".into(),
            kind: kind.into(),
            username: None,
            secret: "synthetic".into(),
            public_key: None,
        };
        assert!(check_edit(&v, &entry("ssh_key"), false).is_err());
        assert!(check_edit(&v, &entry("password"), true).is_err());
        v.put(entry("password")).unwrap();
        assert!(check_edit(&v, &entry("ssh_key"), true).is_err());
        assert!(check_edit(&v, &entry("password"), true).is_ok());
        profiles.update(|items| items.push(profile)).unwrap();
        assert!(remove(&profiles, &mut v, "jump").is_err());
        assert!(v.get("jump").is_some());
        profiles.update(|items| items.clear()).unwrap();
        remove(&profiles, &mut v, "jump").unwrap();
        assert!(v.get("jump").is_none());
        std::fs::remove_dir_all(path).unwrap();
    }
}
