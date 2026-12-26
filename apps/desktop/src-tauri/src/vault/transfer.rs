//! Selective transfers use the vault's authenticated envelope. A full vault's
//! plaintext is an array. A transfer carries a distinct, authenticated tag so
//! renaming it can never turn it into a restorable full backup.
use super::{
    backup::{self, file_error, Backup, LOCKED},
    decrypt,
    file::read_vault,
    make_cipher, EntryInfo, FileKey, Vault, VaultEntry, VaultError, VaultSlot,
};
use crate::{ui_text, AppState};
use ctutils::CtEq;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};
use tauri::State;
use uuid::Uuid;
use zeroize::Zeroizing;

pub(super) const EXTENSION: &str = "alptytransfer";
const MAX_ENTRIES: usize = 1000;

pub(super) fn export_failed() -> &'static str {
    ui_text(
        "Could not export the selected entries.",
        "Die ausgewählten Einträge konnten nicht exportiert werden.",
    )
}

fn import_failed() -> &'static str {
    ui_text(
        "Could not import the selected entries.",
        "Die ausgewählten Einträge konnten nicht importiert werden.",
    )
}

fn stale() -> &'static str {
    ui_text(
        "This preview is out of date. Choose the file again.",
        "Die Vorschau ist veraltet. Wähle die Datei erneut aus.",
    )
}

fn selection_error() -> &'static str {
    ui_text(
        "Select between 1 and 1,000 available entries.",
        "Wähle 1 bis 1.000 verfügbare Einträge aus.",
    )
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Transfer<T> {
    alpine_ty_transfer_v1: Vec<T>,
}

fn selected(ids: &[String]) -> Result<HashSet<&str>, String> {
    if ids.is_empty() || ids.len() > MAX_ENTRIES {
        return Err(selection_error().into());
    }
    let unique: HashSet<_> = ids.iter().map(String::as_str).collect();
    if unique.len() != ids.len() {
        return Err(selection_error().into());
    }
    Ok(unique)
}

fn safe_text(s: &str, max: usize) -> bool {
    s.len() <= max && !s.chars().any(|c| {
        c.is_control() || matches!(c, '\u{061c}' | '\u{200e}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    })
}

fn validate<'a>(entries: impl ExactSizeIterator<Item = &'a VaultEntry>) -> Result<(), String> {
    if entries.len() > MAX_ENTRIES {
        return Err(ui_text(
            "The file contains more than 1,000 entries.",
            "Die Datei enthält mehr als 1.000 Einträge.",
        )
        .into());
    }
    let mut ids = HashSet::new();
    for e in entries {
        if e.id.trim().is_empty()
            || !safe_text(&e.id, 128)
            || !ids.insert(e.id.as_str())
            || e.label.trim().is_empty()
            || !safe_text(&e.label, 512)
            || e.username.as_ref().is_some_and(|s| !safe_text(s, 512))
            || e.secret.is_empty()
            || !match e.kind.as_str() {
                "password" => e.public_key.is_none(),
                "ssh_key" => {
                    e.secret.len() <= 512 * 1024
                        && e.public_key.as_ref().is_none_or(|s| {
                            safe_text(s, 16 * 1024) && ssh_key::PublicKey::from_openssh(s).is_ok()
                        })
                }
                _ => false,
            }
        {
            return Err(ui_text(
                "An entry has invalid or unsupported data.",
                "Ein Eintrag enthält ungültige oder nicht unterstützte Daten.",
            )
            .into());
        }
    }
    Ok(())
}

fn check_password(current: &str, password: &str) -> Result<(), String> {
    crate::vault_policy::new_password(password)?;
    if password.trim() == current.trim() {
        return Err(ui_text(
            "Choose a file password different from your master password.",
            "Wähle ein anderes Dateipasswort als dein Master-Passwort.",
        )
        .into());
    }
    Ok(())
}

fn prepare_export(
    slot: &VaultSlot,
    snapshot: &Backup,
    ids: &[String],
    current: Zeroizing<String>,
    password: Zeroizing<String>,
) -> Result<Vec<u8>, String> {
    let _opening = slot
        .opening
        .try_lock()
        .ok_or_else(|| VaultError::Busy.to_string())?;
    let selection = selected(ids)?;
    check_password(&current, &password)?;
    let params = slot.commit(snapshot.session, |v| Ok(v.key.params.clone()))?;
    let supplied = params.derive(&current).map_err(|e| e.to_string())?;
    drop(current);
    slot.commit(snapshot.session, |v| {
        if !bool::from(v.key.bytes.ct_eq(&supplied.bytes)) {
            return Err(VaultError::CurrentPassword);
        }
        Ok(())
    })?;
    drop(supplied);
    let key = FileKey::fresh(&password).map_err(|e| e.to_string())?;
    drop(password);
    let guard = slot.lock();
    let vault = guard
        .as_ref()
        .filter(|v| v.session == snapshot.session)
        .ok_or(LOCKED)?;
    if vault.previous != snapshot.bytes {
        return Err(VaultError::Changed.to_string());
    }
    let entries: Vec<_> = vault
        .entries
        .iter()
        .filter(|e| selection.contains(e.id.as_str()))
        .collect();
    if entries.len() != selection.len() {
        return Err(selection_error().into());
    }
    validate(entries.iter().copied())?;
    Vault::encode_payload(
        &Transfer {
            alpine_ty_transfer_v1: entries,
        },
        &key,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn vault_export_entries(
    state: State<'_, AppState>,
    ids: Vec<String>,
    current_password: String,
    password: String,
) -> Result<bool, String> {
    let current = Zeroizing::new(current_password);
    let password = Zeroizing::new(password);
    let snapshot = Backup::begin(&state.vault)?;
    let slot = state.vault.clone();
    let (snapshot, bytes) = tokio::task::spawn_blocking(move || {
        prepare_export(&slot, &snapshot, &ids, current, password).map(|bytes| (snapshot, bytes))
    })
    .await
    .map_err(|_| export_failed())??;
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title(ui_text("Export entries", "Einträge exportieren"))
        .add_filter("Alpine Ty", &[EXTENSION])
        .set_file_name("Alpine-Ty.alptytransfer")
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let slot = state.vault.clone();
    tokio::task::spawn_blocking(move || snapshot.save_copy(&slot, file.path(), Some(&bytes)))
        .await
        .map_err(|_| export_failed())??;
    Ok(true)
}

#[derive(Serialize)]
pub(crate) struct Preview {
    token: Uuid,
    entries: Vec<PreviewEntry>,
}

#[derive(Serialize)]
struct PreviewEntry {
    #[serde(flatten)]
    info: EntryInfo,
    duplicate: bool,
}

// This is owned by the unlocked vault and cleared on every successful write.
// Only selectable entries survive preview. VaultEntry zeroizes on drop.
pub(super) struct Pending {
    token: Uuid,
    path: PathBuf,
    digest: [u8; 32],
    entries: Vec<VaultEntry>,
}

fn read_entries(path: &Path, bytes: &[u8], password: &str) -> Result<Vec<VaultEntry>, VaultError> {
    let ext = path.extension().ok_or(VaultError::Invalid)?;
    let transfer = ext.eq_ignore_ascii_case(EXTENSION);
    if !transfer && !ext.eq_ignore_ascii_case(backup::EXTENSION) {
        return Err(VaultError::Invalid);
    }
    let (file, key) = Vault::open_envelope(password, bytes, false)?;
    let (Some(sealed), None) = (file.sealed, file.entries) else {
        return Err(VaultError::Invalid);
    };
    let plaintext = decrypt(&make_cipher(&key.bytes), sealed)?;
    if transfer {
        let tagged: Transfer<VaultEntry> =
            serde_json::from_slice(&plaintext).map_err(|_| VaultError::Invalid)?;
        Ok(tagged.alpine_ty_transfer_v1)
    } else {
        serde_json::from_slice(&plaintext).map_err(|_| VaultError::Invalid)
    }
}

fn identity(e: &VaultEntry) -> (&str, &str, &str) {
    (
        &e.kind,
        e.label.trim(),
        e.username.as_deref().unwrap_or_default().trim(),
    )
}

fn preview(
    slot: &VaultSlot,
    snapshot: &Backup,
    path: &Path,
    password: Zeroizing<String>,
) -> Result<Preview, String> {
    let _opening = slot
        .opening
        .try_lock()
        .ok_or_else(|| VaultError::Busy.to_string())?;
    slot.commit(snapshot.session, |_| Ok(()))?;
    let bytes = read_vault(path).map_err(|e| file_error(e, import_failed()))?;
    let incoming = read_entries(path, &bytes, &password).map_err(|e| e.to_string())?;
    drop(password);
    validate(incoming.iter())?;
    let digest = Sha256::digest(&bytes).into();
    if read_vault(path).map_err(|e| file_error(e, import_failed()))? != bytes {
        return Err(stale().into());
    }
    let mut guard = slot.lock();
    let vault = guard
        .as_mut()
        .filter(|v| v.session == snapshot.session)
        .ok_or(LOCKED)?;
    if vault.previous != snapshot.bytes {
        return Err(stale().into());
    }
    let ids: HashSet<_> = vault.entries.iter().map(|e| e.id.as_str()).collect();
    let mut names: HashSet<_> = vault.entries.iter().map(identity).collect();
    let entries: Vec<_> = incoming
        .iter()
        .map(|e| PreviewEntry {
            info: e.into(),
            duplicate: ids.contains(e.id.as_str()) || !names.insert(identity(e)),
        })
        .collect();
    let token = Uuid::new_v4();
    let eligible = incoming
        .into_iter()
        .zip(&entries)
        .filter_map(|(e, row)| (!row.duplicate).then_some(e))
        .collect();
    vault.pending_import = Some(Pending {
        token,
        path: path.to_owned(),
        digest,
        entries: eligible,
    });
    Ok(Preview { token, entries })
}

#[tauri::command]
pub(crate) async fn vault_preview_import(
    state: State<'_, AppState>,
    password: String,
) -> Result<Option<Preview>, String> {
    let password = Zeroizing::new(password);
    if password.is_empty() {
        return Err(ui_text("Enter the file password.", "Gib das Dateipasswort ein.").into());
    }
    let snapshot = Backup::begin(&state.vault)?;
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title(ui_text("Import entries", "Einträge importieren"))
        .add_filter("Alpine Ty", &[EXTENSION, backup::EXTENSION])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    let slot = state.vault.clone();
    tokio::task::spawn_blocking(move || preview(&slot, &snapshot, file.path(), password))
        .await
        .map_err(|_| import_failed())?
        .map(Some)
}

fn import(slot: &VaultSlot, token: Uuid, ids: &[String]) -> Result<usize, String> {
    let _opening = slot
        .opening
        .try_lock()
        .ok_or_else(|| VaultError::Busy.to_string())?;
    let selection = selected(ids)?;
    let (path, digest) = {
        let guard = slot.lock();
        let pending = guard
            .as_ref()
            .ok_or(LOCKED)?
            .pending_import
            .as_ref()
            .filter(|p| p.token == token)
            .ok_or_else(stale)?;
        (pending.path.clone(), pending.digest)
    };
    let bytes = read_vault(&path).map_err(|e| file_error(e, import_failed()))?;
    if Sha256::digest(bytes).as_slice() != digest {
        cancel(slot, token);
        return Err(stale().into());
    }
    // Locking or editing while the file was read invalidates this token.
    let mut guard = slot.lock();
    let vault = guard.as_mut().ok_or(LOCKED)?;
    let pending = vault
        .pending_import
        .as_ref()
        .filter(|p| p.token == token)
        .ok_or_else(stale)?;
    let wanted = |e: &VaultEntry| selection.contains(e.id.as_str());
    if pending.entries.iter().filter(|e| wanted(e)).count() != selection.len() {
        return Err(selection_error().into());
    }
    let before = vault.entries.len();
    let mut pending = vault.pending_import.take().ok_or_else(stale)?;
    let mut source_ids = Vec::with_capacity(selection.len());
    for mut entry in pending.entries.extract_if(.., |e| wanted(e)) {
        // Never attach credentials to an old profile with a dangling ID.
        source_ids.push(std::mem::replace(&mut entry.id, Uuid::new_v4().to_string()));
        vault.entries.push(entry);
    }
    if let Err(e) = vault.save() {
        // Restore the original selection for a retry or a smaller batch.
        // Move entries back without making extra copies of their secrets.
        for (mut entry, id) in vault.entries.drain(before..).zip(source_ids) {
            entry.id = id;
            pending.entries.push(entry);
        }
        if !matches!(
            e,
            VaultError::Changed | VaultError::MissingFile | VaultError::NotRegular
        ) {
            vault.pending_import = Some(pending);
        }
        return Err(file_error(e, import_failed()));
    }
    Ok(selection.len())
}

#[tauri::command]
pub(crate) async fn vault_import_entries(
    state: State<'_, AppState>,
    token: Uuid,
    ids: Vec<String>,
) -> Result<usize, String> {
    let slot = state.vault.clone();
    tokio::task::spawn_blocking(move || import(&slot, token, &ids))
        .await
        .map_err(|_| import_failed())?
}

fn cancel(slot: &VaultSlot, token: Uuid) {
    if let Some(vault) = slot.lock().as_mut() {
        if vault
            .pending_import
            .as_ref()
            .is_some_and(|p| p.token == token)
        {
            vault.pending_import = None;
        }
    }
}

#[tauri::command]
pub(crate) async fn vault_cancel_import(
    state: State<'_, AppState>,
    token: Uuid,
) -> Result<(), String> {
    cancel(&state.vault, token);
    Ok(())
}

#[cfg(test)]
mod tests;
