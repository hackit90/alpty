//! Manual copies of the authenticated v2 file. Neither file paths nor vault
//! contents cross the IPC boundary. Import never installs an unlocked session.
use super::{
    file::{exists, lock_vault, read_vault},
    Vault, VaultError, VaultSlot,
};
use crate::{storage::atomic_create, ui_text, AppState};
use std::{io::ErrorKind, path::Path};
use tauri::State;
use uuid::Uuid;
use zeroize::Zeroizing;

pub(super) const EXTENSION: &str = "alptyvault";
pub(super) const LOCKED: &str = "Tresor ist gesperrt.";
const LEGACY: &str = "Bitte zuerst den Tresor im aktuellen Format speichern.";
const NEW_NAME: &str = "Diese Sicherung existiert bereits. Bitte einen neuen Dateinamen wählen.";
const OUTSIDE: &str = "Bitte einen Speicherort außerhalb des App-Datenordners wählen.";
const SAVE_FAILED: &str = "Die Tresorsicherung konnte nicht gespeichert werden.";
const VERIFY_FAILED: &str = "Die Tresorsicherung konnte nicht geprüft werden.";
const RESTORE_FAILED: &str = "Die Tresorsicherung konnte nicht wiederhergestellt werden.";

// Native I/O and task errors can carry a filename. Only forward fixed messages.
pub(super) fn file_error(error: VaultError, fallback: &'static str) -> String {
    match error {
        VaultError::Busy
        | VaultError::TooLarge
        | VaultError::NotRegular
        | VaultError::Changed
        | VaultError::MissingFile => error.to_string(),
        _ => fallback.into(),
    }
}

// Keep only the ciphertext and a session identifier while the picker is open.
// A new unlock of the same bytes must not revive a pending save.
pub(super) struct Backup {
    pub(super) session: Uuid,
    pub(super) bytes: Vec<u8>,
}

impl Backup {
    pub(super) fn begin(slot: &VaultSlot) -> Result<Self, String> {
        let guard = slot.lock();
        let vault = guard.as_ref().ok_or(LOCKED)?;
        if !vault.is_current_version() {
            return Err(LEGACY.into());
        }
        Ok(Self {
            session: vault.session,
            bytes: vault.previous.clone(),
        })
    }

    fn save(self, slot: &VaultSlot, destination: &Path) -> Result<(), String> {
        self.save_copy(slot, destination, None)
    }

    // A selective export has its own ciphertext. Both forms must still match
    // the original live vault after the potentially long-running file picker.
    pub(super) fn save_copy(
        &self,
        slot: &VaultSlot,
        destination: &Path,
        transfer: Option<&[u8]>,
    ) -> Result<(), String> {
        let (ext, extension_error, failed, exists) = if transfer.is_some() {
            (
                super::transfer::EXTENSION,
                ui_text(
                    "Use the .alptytransfer extension.",
                    "Bitte eine .alptytransfer-Datei wählen.",
                ),
                super::transfer::export_failed(),
                ui_text(
                    "File already exists. Choose a new filename.",
                    "Die Datei existiert bereits. Bitte einen neuen Dateinamen wählen.",
                ),
            )
        } else {
            (
                EXTENSION,
                ui_text(
                    "Use the .alptyvault extension.",
                    "Bitte eine .alptyvault-Datei wählen.",
                ),
                SAVE_FAILED,
                NEW_NAME,
            )
        };
        if !destination
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case(ext))
        {
            return Err(extension_error.into());
        }
        let folder = destination
            .parent()
            .ok_or(failed)?
            .canonicalize()
            .map_err(|_| failed)?;
        let target = folder.join(destination.file_name().ok_or(failed)?);
        let guard = slot.lock();
        let vault = guard
            .as_ref()
            .filter(|v| v.session == self.session)
            .ok_or(LOCKED)?;
        let app_dir = vault
            .path
            .parent()
            .ok_or(failed)?
            .canonicalize()
            .map_err(|_| failed)?;
        if folder.starts_with(app_dir) {
            return Err(OUTSIDE.into());
        }
        let _lock = lock_vault(&vault.path).map_err(|e| file_error(e, failed))?;
        if vault.previous != self.bytes
            || read_vault(&vault.path).map_err(|e| file_error(e, failed))? != self.bytes
        {
            return Err(VaultError::Changed.to_string());
        }
        atomic_create(&target, transfer.unwrap_or(&self.bytes)).map_err(|error| {
            if error.kind() == ErrorKind::AlreadyExists {
                exists
            } else {
                failed
            }
            .to_owned()
        })
    }
}

#[tauri::command]
pub(crate) async fn vault_backup(state: State<'_, AppState>) -> Result<bool, String> {
    let backup = Backup::begin(&state.vault)?;
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title(ui_text("Back up vault", "Tresor sichern"))
        .add_filter("Alpine Ty", &[EXTENSION])
        .set_file_name("Alpine-Ty.alptyvault")
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let slot = state.vault.clone();
    tokio::task::spawn_blocking(move || backup.save(&slot, file.path()))
        .await
        .map_err(|_| SAVE_FAILED)??;
    Ok(true)
}

fn require_absent(path: &Path) -> Result<(), String> {
    if exists(path).map_err(|e| file_error(e, RESTORE_FAILED))? {
        return Err(VaultError::AlreadyExists.to_string());
    }
    Ok(())
}

fn authenticate(
    slot: &VaultSlot,
    ticket: u64,
    source: &Path,
    password: Zeroizing<String>,
    fallback: &'static str,
) -> Result<(Vec<u8>, usize), String> {
    // Serialize key derivations without preventing a manual lock.
    let _opening = slot
        .opening
        .try_lock()
        .ok_or_else(|| VaultError::Busy.to_string())?;
    if ticket != slot.unlock_ticket() {
        return Err(LOCKED.into());
    }
    // Drop decrypted state before acquiring the live slot or file lock.
    let bytes = read_vault(source).map_err(|e| file_error(e, fallback))?;
    let (verified, count) = {
        let copy = Vault::from_v2(source, &password, bytes).map_err(|error| match error {
            VaultError::Decrypt => VaultError::Decrypt.to_string(),
            _ => VaultError::Invalid.to_string(),
        })?;
        (copy.previous, copy.entries.len())
    };
    drop(password);
    if read_vault(source).map_err(|e| file_error(e, fallback))? != verified {
        return Err(fallback.into());
    }
    Ok((verified, count))
}

fn verify(
    slot: &VaultSlot,
    ticket: u64,
    source: &Path,
    password: Zeroizing<String>,
) -> Result<usize, String> {
    let result = authenticate(slot, ticket, source, password, VERIFY_FAILED);
    // Checking the slot also expires an idle session. Every lock and unlock
    // invalidates the ticket captured before opening the native picker.
    let _guard = slot.lock();
    if ticket != slot.unlock_ticket() {
        return Err(LOCKED.into());
    }
    result.map(|(_, count)| count)
}

#[tauri::command]
pub(crate) async fn vault_verify_backup(
    state: State<'_, AppState>,
    password: String,
) -> Result<Option<usize>, String> {
    let password = Zeroizing::new(password);
    if password.is_empty() {
        return Err(VaultError::Password.to_string());
    }
    let ticket = state.vault.unlock_ticket();
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title(ui_text("Verify backup", "Sicherung prüfen"))
        .add_filter("Alpine Ty", &[EXTENSION])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    let slot = state.vault.clone();
    tokio::task::spawn_blocking(move || verify(&slot, ticket, file.path(), password))
        .await
        .map_err(|_| VERIFY_FAILED)?
        .map(Some)
}

fn restore(
    slot: &VaultSlot,
    ticket: u64,
    target: &Path,
    source: &Path,
    password: Zeroizing<String>,
) -> Result<(), String> {
    let (verified, _) = authenticate(slot, ticket, source, password, RESTORE_FAILED)?;
    let guard = slot.lock();
    if ticket != slot.unlock_ticket() {
        return Err(LOCKED.into());
    }
    if guard.is_some() {
        return Err(VaultError::AlreadyExists.to_string());
    }
    let _lock = lock_vault(target).map_err(|e| file_error(e, RESTORE_FAILED))?;
    require_absent(target)?;
    atomic_create(target, &verified).map_err(|error| {
        if error.kind() == ErrorKind::AlreadyExists {
            VaultError::AlreadyExists.to_string()
        } else {
            RESTORE_FAILED.to_owned()
        }
    })?;
    // A queued unlock issued before the restore cannot open this new file.
    slot.invalidate_tickets();
    Ok(())
}

#[tauri::command]
pub(crate) async fn vault_restore(
    state: State<'_, AppState>,
    password: String,
) -> Result<bool, String> {
    let password = Zeroizing::new(password);
    if password.is_empty() {
        return Err(VaultError::Password.to_string());
    }
    let ticket = state.vault.unlock_ticket();
    let target = state.vault_path();
    if state.vault.lock().is_some() {
        return Err(VaultError::AlreadyExists.to_string());
    }
    require_absent(&target)?;
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title(ui_text("Restore vault", "Tresor wiederherstellen"))
        .add_filter("Alpine Ty", &[EXTENSION])
        .pick_file()
        .await
    else {
        return Ok(false);
    };
    let slot = state.vault.clone();
    tokio::task::spawn_blocking(move || restore(&slot, ticket, &target, file.path(), password))
        .await
        .map_err(|_| RESTORE_FAILED)??;
    Ok(true)
}

#[cfg(test)]
mod tests;
