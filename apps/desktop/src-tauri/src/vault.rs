//! Argon2id + AES-256-GCM local vault. Version 2 authenticates the entire
//! collection, including metadata and an empty vault. Version 1 data remains
//! readable and is upgraded on the next explicit save.
use crate::storage::{atomic_create, atomic_write};
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm,
};
use argon2::Argon2;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ctutils::CtEq;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::{Path, PathBuf};
use thiserror::Error;
use uuid::Uuid;
use zeroize::{ZeroizeOnDrop, Zeroizing};

pub(crate) mod backup;
mod file;
mod session;
pub(crate) mod transfer;
pub use session::VaultSlot;

const CURRENT_VERSION: u8 = 2;

#[derive(Debug, Error)]
pub enum VaultError {
    #[error("Eintrag nicht gefunden.")]
    NotFound,
    #[error("Falsches Passwort oder beschädigter Tresor.")]
    Decrypt,
    #[error("Unbekanntes oder ungültiges Tresorformat.")]
    Invalid,
    #[error("Master-Passwort fehlt.")]
    Password,
    #[error("Wähle ein anderes Master-Passwort.")]
    UnchangedPassword,
    #[error("Das aktuelle Master-Passwort stimmt nicht.")]
    CurrentPassword,
    #[error("Der SSH-Schlüssel konnte nicht erzeugt werden.")]
    KeyGeneration,
    #[error("Verschlüsselung fehlgeschlagen.")]
    Encrypt,
    #[error("Tresor kann nicht gelesen oder geschrieben werden: {0}")]
    Io(#[from] std::io::Error),
    #[error("Der Tresor wurde extern geändert. Bitte sperren und erneut entsperren.")]
    Changed,
    #[error("Die Tresordatei fehlt.")]
    MissingFile,
    #[error("Ein Tresor ist bereits vorhanden.")]
    AlreadyExists,
    #[error("Ein anderer Vorgang verwendet den Tresor. Bitte erneut versuchen.")]
    Busy,
    #[error("Die Tresordatei ist größer als 32 MiB.")]
    TooLarge,
    #[error("Bitte eine reguläre Datei ohne Verknüpfung verwenden.")]
    NotRegular,
    #[error("Schlüsselableitung fehlgeschlagen.")]
    Argon2,
    #[error("Zufallsquelle nicht verfügbar.")]
    Rng,
    #[error("Bitte einen Namen und einen Wert angeben.")]
    MissingValue,
    #[error("Der öffentliche Schlüssel konnte nicht gelesen werden.")]
    Key,
    #[error(
        "Ungültiger SSH-Schlüssel oder falsche Passphrase. Bitte OpenSSH, PEM oder PPK verwenden."
    )]
    KeyImport,
    #[error("Bitte eine Schlüsseldatei mit höchstens 512 KiB auswählen.")]
    KeyFile,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct VaultFile {
    #[serde(default)]
    version: u8,
    salt: String,
    argon2_m_cost: u32,
    argon2_t_cost: u32,
    argon2_p_cost: u32,
    sealed: Option<Sealed>,
    #[serde(skip_serializing_if = "Option::is_none")]
    entries: Option<Vec<LegacyEntry>>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Sealed {
    nonce: String,
    ciphertext: String,
}

#[derive(Serialize, Deserialize)]
struct LegacyEntry {
    id: String,
    label: String,
    kind: String,
    username: Option<String>,
    nonce: String,
    ciphertext: String,
}

#[derive(Serialize, Deserialize, ZeroizeOnDrop)]
pub struct VaultEntry {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub username: Option<String>,
    pub secret: String,
    // Cached only inside the encrypted vault, for PPK/PEM files that need
    // a passphrase to derive the public key. Never store the passphrase.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub public_key: Option<String>,
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum KeyType {
    #[default]
    Ed25519,
    EcdsaP256,
    EcdsaP384,
    EcdsaP521,
    Rsa3072,
    Rsa4096,
}

impl KeyType {
    fn generate(self) -> Result<ssh_key::PrivateKey, VaultError> {
        use ssh_key::{private::RsaKeypair, Algorithm, EcdsaCurve, PrivateKey};
        let mut rng = rand::rng();
        match self {
            Self::Ed25519 => PrivateKey::random(&mut rng, Algorithm::Ed25519),
            Self::EcdsaP256 => PrivateKey::random(
                &mut rng,
                Algorithm::Ecdsa {
                    curve: EcdsaCurve::NistP256,
                },
            ),
            Self::EcdsaP384 => PrivateKey::random(
                &mut rng,
                Algorithm::Ecdsa {
                    curve: EcdsaCurve::NistP384,
                },
            ),
            Self::EcdsaP521 => PrivateKey::random(
                &mut rng,
                Algorithm::Ecdsa {
                    curve: EcdsaCurve::NistP521,
                },
            ),
            Self::Rsa3072 => RsaKeypair::random(&mut rng, 3072).map(PrivateKey::from),
            Self::Rsa4096 => RsaKeypair::random(&mut rng, 4096).map(PrivateKey::from),
        }
        .map_err(|_| VaultError::KeyGeneration)
    }
}

impl VaultEntry {
    pub(crate) fn generate(
        label: String,
        username: Option<String>,
        algorithm: KeyType,
    ) -> Result<Self, VaultError> {
        if label.trim().is_empty() {
            return Err(VaultError::MissingValue);
        }
        let key = algorithm.generate()?;
        let public_key = key.public_key().to_openssh().map_err(|_| VaultError::Key)?;
        let private = key
            .to_openssh(ssh_key::LineEnding::LF)
            .map_err(|_| VaultError::KeyGeneration)?;
        Ok(Self {
            id: Uuid::new_v4().to_string(),
            label,
            kind: "ssh_key".into(),
            username,
            secret: private.to_string(),
            public_key: Some(public_key),
        })
    }

    pub fn import_key(
        path: &Path,
        id: Option<String>,
        label: String,
        username: Option<String>,
        passphrase: &str,
    ) -> Result<Self, VaultError> {
        const MAX_BYTES: u64 = 512 * 1024;
        let file = file::open_input(path).map_err(|_| VaultError::KeyFile)?;
        if file.metadata()?.len() > MAX_BYTES {
            return Err(VaultError::KeyFile);
        }
        let mut entry = Self {
            id: id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
            label,
            username,
            kind: "ssh_key".into(),
            secret: String::new(),
            public_key: None,
        };
        file.take(MAX_BYTES + 1).read_to_string(&mut entry.secret)?;
        if entry.secret.len() as u64 > MAX_BYTES {
            return Err(VaultError::KeyFile);
        }
        let key = russh::keys::decode_secret_key(
            &entry.secret,
            (!passphrase.is_empty()).then_some(passphrase),
        )
        .map_err(|_| VaultError::KeyImport)?;
        entry.public_key = Some(key.public_key().to_openssh().map_err(|_| VaultError::Key)?);
        Ok(entry)
    }
}

/// The only entry type returned by the list command. Never contains a secret.
#[derive(Serialize)]
pub struct EntryInfo {
    id: String,
    label: String,
    kind: String,
    username: Option<String>,
}

impl From<&VaultEntry> for EntryInfo {
    fn from(entry: &VaultEntry) -> Self {
        Self {
            id: entry.id.clone(),
            label: entry.label.clone(),
            kind: entry.kind.clone(),
            username: entry.username.clone(),
        }
    }
}

#[derive(Serialize)]
pub struct GeneratedKey {
    id: String,
    public_key: String,
}

#[derive(Clone)]
struct Derivation {
    salt: Vec<u8>,
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
}

impl Derivation {
    fn derive(self, password: &str) -> Result<FileKey, VaultError> {
        let bytes = derive_key(
            password.as_bytes(),
            &self.salt,
            self.m_cost,
            self.t_cost,
            self.p_cost,
        )?;
        Ok(FileKey {
            bytes,
            params: self,
        })
    }
}

struct FileKey {
    bytes: Zeroizing<[u8; 32]>,
    params: Derivation,
}

impl FileKey {
    fn fresh(password: &str) -> Result<Self, VaultError> {
        if password.is_empty() {
            return Err(VaultError::Password);
        }
        let mut salt = vec![0u8; 16];
        getrandom::fill(&mut salt).map_err(|_| VaultError::Rng)?;
        Derivation {
            salt,
            m_cost: 65536,
            t_cost: 3,
            p_cost: 1,
        }
        .derive(password)
    }
}

pub struct Vault {
    key: FileKey,
    entries: Vec<VaultEntry>,
    path: PathBuf,
    // Retain only encrypted bytes, to detect other writers before replacing.
    previous: Vec<u8>,
    version: u8,
    // An import, password change or key generation started before locking must
    // never be committed to a different unlock, even for the same vault file.
    session: Uuid,
    idle: session::Idle,
    pending_import: Option<transfer::Pending>,
}

impl Vault {
    pub(crate) fn exists(path: &Path) -> Result<bool, VaultError> {
        file::exists(path)
    }

    pub fn create(path: &Path, master_password: &str) -> Result<Self, VaultError> {
        let vault = Self::prepare_new(path, master_password)?;
        vault.create_file()?;
        Ok(vault)
    }

    // Creating the file is deferred until the request is still authorized
    // after key derivation. A cancelled create must leave no empty vault.
    fn prepare_new(path: &Path, master_password: &str) -> Result<Self, VaultError> {
        if file::exists(path)? {
            return Err(VaultError::AlreadyExists);
        }
        let mut vault = Self {
            key: FileKey::fresh(master_password)?,
            entries: Vec::new(),
            path: path.to_owned(),
            previous: Vec::new(),
            version: CURRENT_VERSION,
            session: Uuid::new_v4(),
            idle: session::Idle::default(),
            pending_import: None,
        };
        vault.previous = vault.encode(&vault.key)?;
        Ok(vault)
    }

    fn create_file(&self) -> Result<(), VaultError> {
        let _lock = file::lock_vault(&self.path)?;
        if file::exists(&self.path)? {
            return Err(VaultError::AlreadyExists);
        }
        atomic_create(&self.path, &self.previous)?;
        Ok(())
    }

    pub fn unlock(path: &Path, master_password: &str) -> Result<Self, VaultError> {
        Self::decode(path, master_password, file::read_vault(path)?, true)
    }

    fn from_v2(path: &Path, master_password: &str, previous: Vec<u8>) -> Result<Self, VaultError> {
        Self::decode(path, master_password, previous, false)
    }

    fn is_current_version(&self) -> bool {
        self.version == CURRENT_VERSION
    }

    fn open_envelope(
        master_password: &str,
        previous: &[u8],
        allow_legacy: bool,
    ) -> Result<(VaultFile, FileKey), VaultError> {
        let file: VaultFile = serde_json::from_slice(previous).map_err(|_| VaultError::Invalid)?;
        if file.version != CURRENT_VERSION && !(allow_legacy && file.version == 0) {
            return Err(VaultError::Invalid);
        }
        let salt = B64.decode(&file.salt).map_err(|_| VaultError::Invalid)?;
        let (m_cost, t_cost, p_cost) = (file.argon2_m_cost, file.argon2_t_cost, file.argon2_p_cost);
        // Never allow a malformed file to demand arbitrary memory or CPU.
        if salt.len() != 16
            || !(8192..=262144).contains(&m_cost)
            || !(1..=10).contains(&t_cost)
            || !(1..=8).contains(&p_cost)
        {
            return Err(VaultError::Invalid);
        }
        let key = Derivation {
            salt,
            m_cost,
            t_cost,
            p_cost,
        }
        .derive(master_password)?;
        Ok((file, key))
    }

    fn decode(
        path: &Path,
        master_password: &str,
        previous: Vec<u8>,
        allow_legacy: bool,
    ) -> Result<Self, VaultError> {
        let (file, key) = Self::open_envelope(master_password, &previous, allow_legacy)?;
        let cipher = make_cipher(&key.bytes);
        let entries = match (file.version, file.sealed, file.entries) {
            (CURRENT_VERSION, Some(sealed), None) => {
                let bytes = decrypt(&cipher, sealed)?;
                serde_json::from_slice(&bytes).map_err(|_| VaultError::Invalid)?
            }
            // Original files had no version field or verifier for empty vaults.
            (0, None, Some(legacy_entries)) => {
                let mut entries = Vec::with_capacity(legacy_entries.len());
                for legacy in legacy_entries {
                    let bytes = decrypt(
                        &cipher,
                        Sealed {
                            nonce: legacy.nonce,
                            ciphertext: legacy.ciphertext,
                        },
                    )?;
                    let secret = std::str::from_utf8(&bytes)
                        .map_err(|_| VaultError::Invalid)?
                        .to_owned();
                    entries.push(VaultEntry {
                        id: legacy.id,
                        label: legacy.label,
                        kind: legacy.kind,
                        username: legacy.username,
                        secret,
                        public_key: None,
                    });
                }
                entries
            }
            _ => return Err(VaultError::Invalid),
        };
        Ok(Self {
            key,
            entries,
            path: path.to_owned(),
            previous,
            version: file.version,
            session: Uuid::new_v4(),
            idle: session::Idle::default(),
            pending_import: None,
        })
    }

    fn encode(&self, key: &FileKey) -> Result<Vec<u8>, VaultError> {
        Self::encode_payload(&self.entries, key)
    }

    fn encode_payload(payload: &impl Serialize, key: &FileKey) -> Result<Vec<u8>, VaultError> {
        let mut nonce = [0u8; 12];
        getrandom::fill(&mut nonce).map_err(|_| VaultError::Rng)?;
        let plaintext =
            Zeroizing::new(serde_json::to_vec(payload).map_err(|_| VaultError::Invalid)?);
        let ciphertext = make_cipher(&key.bytes)
            .encrypt(&aes_gcm::Nonce::from(nonce), plaintext.as_slice())
            .map_err(|_| VaultError::Encrypt)?;
        let file = VaultFile {
            version: CURRENT_VERSION,
            salt: B64.encode(&key.params.salt),
            argon2_m_cost: key.params.m_cost,
            argon2_t_cost: key.params.t_cost,
            argon2_p_cost: key.params.p_cost,
            sealed: Some(Sealed {
                nonce: B64.encode(nonce),
                ciphertext: B64.encode(ciphertext),
            }),
            entries: None,
        };
        let encoded = serde_json::to_vec_pretty(&file).map_err(|_| VaultError::Invalid)?;
        if encoded.len() as u64 > file::MAX_VAULT_BYTES {
            return Err(VaultError::TooLarge);
        }
        Ok(encoded)
    }

    fn save(&mut self) -> Result<(), VaultError> {
        self.publish(self.encode(&self.key)?, atomic_write)
    }

    // Vault v2 protects the whole collection under one file key. Rotate the
    // salt, key and nonce together. Switch the live key only after the private
    // staging file was synced and renamed, so a failed change is a no-op.
    fn change_key(
        &mut self,
        current: FileKey,
        replacement: FileKey,
        write: impl FnOnce(&Path, &[u8]) -> std::io::Result<()>,
    ) -> Result<(), VaultError> {
        if !bool::from(self.key.bytes.ct_eq(&current.bytes)) {
            return Err(VaultError::CurrentPassword);
        }
        self.publish(self.encode(&replacement)?, write)?;
        self.key = replacement;
        Ok(())
    }

    fn publish(
        &mut self,
        bytes: Vec<u8>,
        write: impl FnOnce(&Path, &[u8]) -> std::io::Result<()>,
    ) -> Result<(), VaultError> {
        let _lock = file::lock_vault(&self.path)?;
        self.check_disk()?;
        write(&self.path, &bytes)?;
        self.previous = bytes;
        self.version = CURRENT_VERSION;
        self.pending_import = None;
        Ok(())
    }

    fn check_disk(&self) -> Result<(), VaultError> {
        if file::read_vault(&self.path)? != self.previous {
            return Err(VaultError::Changed);
        }
        Ok(())
    }

    pub fn list(&self) -> Vec<EntryInfo> {
        self.entries.iter().map(EntryInfo::from).collect()
    }

    pub fn put(&mut self, mut entry: VaultEntry) -> Result<String, VaultError> {
        if entry.label.trim().is_empty() || entry.kind.is_empty() {
            return Err(VaultError::MissingValue);
        }
        let id = entry.id.clone();
        let index = self.entries.iter().position(|e| e.id == id);
        if entry.secret.is_empty() {
            // An edit form may leave the secret blank. Never allow changing its
            // type without explicitly supplying a new value.
            let old = self
                .entries
                .get(index.ok_or(VaultError::MissingValue)?)
                .filter(|old| old.kind == entry.kind)
                .ok_or(VaultError::MissingValue)?;
            entry.secret.clone_from(&old.secret);
            entry.public_key.clone_from(&old.public_key);
        }
        if let Some(i) = index {
            let old = std::mem::replace(&mut self.entries[i], entry);
            if let Err(err) = self.save() {
                self.entries[i] = old;
                return Err(err);
            }
        } else {
            self.entries.push(entry);
            if let Err(err) = self.save() {
                self.entries.pop();
                return Err(err);
            }
        }
        Ok(id)
    }

    pub fn remove(&mut self, id: &str) -> Result<(), VaultError> {
        let i = self
            .entries
            .iter()
            .position(|e| e.id == id)
            .ok_or(VaultError::NotFound)?;
        let old = self.entries.remove(i);
        if let Err(err) = self.save() {
            self.entries.insert(i, old);
            return Err(err);
        }
        Ok(())
    }

    pub fn get(&self, id: &str) -> Option<&VaultEntry> {
        self.entries.iter().find(|e| e.id == id)
    }

    #[cfg(test)]
    pub fn generate_key(
        &mut self,
        label: String,
        username: Option<String>,
    ) -> Result<GeneratedKey, VaultError> {
        self.save_key(VaultEntry::generate(label, username, KeyType::default())?)
    }

    pub(crate) fn save_key(&mut self, entry: VaultEntry) -> Result<GeneratedKey, VaultError> {
        let public_key = entry.public_key.clone().ok_or(VaultError::Key)?;
        let id = self.put(entry)?;
        Ok(GeneratedKey { id, public_key })
    }

    pub fn public_key(&self, id: &str) -> Result<String, VaultError> {
        let entry = self
            .get(id)
            .filter(|e| e.kind == "ssh_key")
            .ok_or(VaultError::NotFound)?;
        if let Some(public_key) = &entry.public_key {
            return Ok(public_key.clone());
        }
        let key = ssh_key::PrivateKey::from_openssh(&entry.secret)
            .or_else(|_| russh::keys::decode_secret_key(&entry.secret, None))
            .map_err(|_| VaultError::Key)?;
        key.public_key().to_openssh().map_err(|_| VaultError::Key)
    }
}

fn decrypt(cipher: &Aes256Gcm, sealed: Sealed) -> Result<Zeroizing<Vec<u8>>, VaultError> {
    let nonce: [u8; 12] = B64
        .decode(sealed.nonce)
        .map_err(|_| VaultError::Invalid)?
        .try_into()
        .map_err(|_| VaultError::Invalid)?;
    let ciphertext = B64
        .decode(sealed.ciphertext)
        .map_err(|_| VaultError::Invalid)?;
    cipher
        .decrypt(&aes_gcm::Nonce::from(nonce), ciphertext.as_slice())
        .map(Zeroizing::new)
        .map_err(|_| VaultError::Decrypt)
}

fn derive_key(
    password: &[u8],
    salt: &[u8],
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
) -> Result<Zeroizing<[u8; 32]>, VaultError> {
    let params =
        argon2::Params::new(m_cost, t_cost, p_cost, Some(32)).map_err(|_| VaultError::Argon2)?;
    let argon2 = Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    let mut key = Zeroizing::new([0u8; 32]);
    argon2
        .hash_password_into(password, salt, key.as_mut())
        .map_err(|_| VaultError::Argon2)?;
    Ok(key)
}

fn make_cipher(key_bytes: &[u8; 32]) -> Aes256Gcm {
    Aes256Gcm::new_from_slice(key_bytes).expect("key is exactly 32 bytes")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    pub(super) fn tmp_path() -> PathBuf {
        std::env::temp_dir().join(format!("alpty_vault_{}.json", uuid::Uuid::new_v4()))
    }

    pub(super) fn cleanup(path: &Path) {
        fs::remove_file(path).unwrap();
        fs::remove_file(path.with_added_extension("lock")).unwrap();
    }

    #[test]
    fn concurrent_publish_is_blocked_between_comparison_and_replacement() {
        let path = tmp_path();
        let mut first = Vault::create(&path, "test").unwrap();
        let mut other = Vault::unlock(&path, "test").unwrap();
        let next = first.encode(&first.key).unwrap();
        first
            .publish(next, |target, bytes| {
                // This callback runs after the check but before the rename.
                assert!(matches!(other.save(), Err(VaultError::Busy)));
                atomic_write(target, bytes)?;
                assert!(matches!(file::lock_vault(target), Err(VaultError::Busy)));
                Ok(())
            })
            .unwrap();
        assert!(matches!(other.save(), Err(VaultError::Changed)));
        assert_eq!(fs::read(&path).unwrap(), first.previous);
        first.save().unwrap();
        cleanup(&path);
    }

    #[test]
    fn creation_rechecks_the_destination_after_deriving_the_key() {
        let path = tmp_path();
        let pending = Vault::prepare_new(&path, "test").unwrap();
        let lock = file::lock_vault(&path).unwrap();
        assert!(matches!(pending.create_file(), Err(VaultError::Busy)));
        assert!(!path.exists());
        drop(lock);
        fs::write(&path, b"other").unwrap();
        assert!(matches!(
            pending.create_file(),
            Err(VaultError::AlreadyExists)
        ));
        assert_eq!(fs::read(&path).unwrap(), b"other");
        cleanup(&path);
    }

    // V1: Create vault — file exists
    #[test]
    fn v1_create_file_exists() {
        let p = tmp_path();
        Vault::create(&p, "pw").expect("create");
        assert!(p.exists());
        cleanup(&p);
    }

    // V2: Unlock with correct password succeeds
    #[test]
    fn v2_unlock_correct_password() {
        let p = tmp_path();
        Vault::create(&p, "correct").expect("create");
        Vault::unlock(&p, "correct").expect("unlock");
        assert!(
            Vault::unlock(&p, "wrong").is_err(),
            "even an empty vault must verify the master password"
        );
        cleanup(&p);
    }

    // V3: Unlock with wrong password fails (no panic)
    #[test]
    fn v3_unlock_wrong_password_no_panic() {
        let p = tmp_path();
        let mut v = Vault::create(&p, "right").expect("create");
        v.entries.push(VaultEntry {
            id: "1".into(),
            label: "t".into(),
            kind: "password".into(),
            username: None,
            secret: "s".into(),
            public_key: None,
        });
        v.save().expect("save");
        // Wrong password should fail on decryption, not panic
        assert!(Vault::unlock(&p, "wrong").is_err());
        cleanup(&p);
    }

    // V4: Roundtrip — save and reload entry
    #[test]
    fn v4_roundtrip_entry() {
        let p = tmp_path();
        let mut v = Vault::create(&p, "pw4").expect("create");
        v.entries.push(VaultEntry {
            id: "abc".into(),
            label: "GH Token".into(),
            kind: "api_token".into(),
            username: Some("alice".into()),
            secret: "ghp_xyz".into(),
            public_key: None,
        });
        v.save().expect("save");
        let disk = fs::read_to_string(&p).unwrap();
        assert!(!disk.contains("ghp_xyz") && !disk.contains("GH Token"));
        let r = Vault::unlock(&p, "pw4").expect("unlock");
        assert_eq!(r.get("abc").unwrap().secret, "ghp_xyz");
        cleanup(&p);
    }

    // V5: Key derivation is deterministic
    #[test]
    fn v5_key_derivation_deterministic() {
        let salt = b"0123456789abcdef";
        let k1 = derive_key(b"pw", salt, 1024, 1, 1).expect("k1");
        let k2 = derive_key(b"pw", salt, 1024, 1, 1).expect("k2");
        assert_eq!(k1, k2);
    }

    #[test]
    fn generated_key_is_usable_and_never_listed_in_plaintext() {
        let p = tmp_path();
        let mut vault = Vault::create(&p, "pw").unwrap();
        let pair = vault
            .generate_key("Test key".into(), Some("demo".into()))
            .unwrap();
        let entry = vault.get(&pair.id).unwrap();
        let parsed = russh::keys::decode_secret_key(&entry.secret, None).unwrap();
        assert_eq!(parsed.public_key().to_openssh().unwrap(), pair.public_key);
        assert_eq!(vault.public_key(&pair.id).unwrap(), pair.public_key);
        assert!(pair.public_key.starts_with("ssh-ed25519 "));
        let response = serde_json::to_value(vault.list()).unwrap();
        assert_eq!(response[0]["kind"], "ssh_key");
        assert!(response[0].get("secret").is_none());
        assert!(!fs::read_to_string(&p).unwrap().contains("PRIVATE KEY"));
        cleanup(&p);
    }

    #[test]
    fn key_generation_accepts_only_supported_types_and_roundtrips_the_curves() {
        for name in ["", "rsa", "rsa1024", "dsa", "ecdsa-p224"] {
            assert!(serde_json::from_str::<KeyType>(&format!("\"{name}\"")).is_err());
        }
        for (name, prefix) in [
            ("ed25519", "ssh-ed25519 "),
            ("ecdsa-p256", "ecdsa-sha2-nistp256 "),
            ("ecdsa-p384", "ecdsa-sha2-nistp384 "),
            ("ecdsa-p521", "ecdsa-sha2-nistp521 "),
        ] {
            let kind = serde_json::from_str::<KeyType>(&format!("\"{name}\"")).unwrap();
            let entry = VaultEntry::generate("lab".into(), None, kind).unwrap();
            let parsed = russh::keys::decode_secret_key(&entry.secret, None).unwrap();
            let public = parsed.public_key().to_openssh().unwrap();
            assert!(public.starts_with(prefix));
            assert_eq!(entry.public_key.as_ref(), Some(&public));
        }
    }

    #[test]
    fn rsa_key_generation_honors_the_requested_modulus() {
        for (name, bits) in [("rsa3072", 3072), ("rsa4096", 4096)] {
            let kind = serde_json::from_str::<KeyType>(&format!("\"{name}\"")).unwrap();
            let entry = VaultEntry::generate("lab".into(), None, kind).unwrap();
            let parsed = russh::keys::decode_secret_key(&entry.secret, None).unwrap();
            assert_eq!(
                parsed.public_key().key_data().rsa().unwrap().key_size(),
                bits
            );
            assert_eq!(
                entry.public_key.as_ref(),
                Some(&parsed.public_key().to_openssh().unwrap())
            );
        }
    }

    #[test]
    fn password_change_authenticates_then_rotates_salt_and_preserves_entries() {
        let path = tmp_path();
        let slot = VaultSlot::default();
        let mut vault = Vault::create(&path, "old").unwrap();
        let generated = vault.generate_key("SSH key".into(), None).unwrap();
        let original = fs::read(&path).unwrap();
        let salt = vault.key.params.salt.clone();
        *slot.lock() = Some(vault);
        let session = slot.session().unwrap();
        let change = |current: &str, next: &str| {
            slot.change_password(
                session,
                Zeroizing::new(current.to_owned()),
                Zeroizing::new(next.to_owned()),
            )
        };
        assert!(change("wrong", "next").is_err());
        assert!(change("old", "").is_err());
        assert!(change("old", "old").is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        change("old", "next").unwrap();
        let mut reopened = Vault::unlock(&path, "next").unwrap();
        assert_ne!(reopened.key.params.salt, salt);
        assert_eq!(
            reopened.public_key(&generated.id).unwrap(),
            generated.public_key
        );
        assert!(Vault::unlock(&path, "old").is_err());
        assert!(!fs::read_to_string(&path).unwrap().contains("PRIVATE KEY"));
        reopened.remove(&generated.id).unwrap();
        assert!(Vault::unlock(&path, "next").unwrap().list().is_empty());
        cleanup(&path);
    }

    #[test]
    fn interrupted_password_change_keeps_the_old_key_live_and_disk_untouched() {
        let path = tmp_path();
        let mut vault = Vault::create(&path, "old").unwrap();
        let generated = vault.generate_key("SSH key".into(), None).unwrap();
        let original = fs::read(&path).unwrap();
        let old = vault.key.params.clone().derive("old").unwrap();
        let next = FileKey::fresh("new").unwrap();
        let failure = vault.change_key(old, next, |target, bytes| {
            assert_eq!(target, path);
            assert_ne!(bytes, original);
            Err(std::io::Error::from(std::io::ErrorKind::Interrupted))
        });
        assert!(matches!(failure, Err(VaultError::Io(_))));
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(vault.previous, original);
        assert_eq!(
            vault.public_key(&generated.id).unwrap(),
            generated.public_key
        );
        // A subsequent successful save from the same instance must still
        // encrypt under the original key, including the unchanged collection.
        vault.save().unwrap();
        assert_eq!(
            Vault::unlock(&path, "old")
                .unwrap()
                .public_key(&generated.id)
                .unwrap(),
            generated.public_key
        );
        assert!(Vault::unlock(&path, "new").is_err());
        cleanup(&path);
    }

    #[test]
    fn password_change_refuses_external_corruption() {
        let path = tmp_path();
        let mut vault = Vault::create(&path, "old").unwrap();
        let old = vault.key.params.clone().derive("old").unwrap();
        let next = FileKey::fresh("new").unwrap();
        fs::write(&path, b"truncated").unwrap();
        assert!(matches!(
            vault.change_key(old, next, atomic_write),
            Err(VaultError::Changed)
        ));
        assert_eq!(fs::read(&path).unwrap(), b"truncated");
        cleanup(&path);
    }

    #[test]
    fn legacy_vault_migrates_on_save_preserving_secret() {
        let p = tmp_path();
        let key = derive_key(b"legacy", &[1; 16], 8192, 1, 1).unwrap();
        let ciphertext = make_cipher(&key)
            .encrypt(&aes_gcm::Nonce::from([2; 12]), b"original".as_slice())
            .unwrap();
        let legacy = serde_json::json!({
            "salt": B64.encode([1;16]), "argon2_m_cost": 8192,
            "argon2_t_cost": 1, "argon2_p_cost": 1,
            "entries": [{
                "id": "original-id", "label": "old", "kind": "password", "username": null,
                "nonce": B64.encode([2;12]), "ciphertext": B64.encode(ciphertext)
            }]
        })
        .to_string();
        fs::write(&p, &legacy).unwrap();
        assert!(matches!(
            Vault::from_v2(&p, "legacy", legacy.as_bytes().to_vec()),
            Err(VaultError::Invalid)
        ));
        let mut vault = Vault::unlock(&p, "legacy").unwrap();
        assert!(!vault.is_current_version());
        assert_eq!(fs::read_to_string(&p).unwrap(), legacy);
        vault
            .put(VaultEntry {
                id: "original-id".into(),
                label: "renamed".into(),
                kind: "password".into(),
                username: Some("new".into()),
                secret: String::new(),
                public_key: None,
            })
            .unwrap();
        let current = Vault::unlock(&p, "legacy").unwrap();
        assert!(vault.is_current_version() && current.is_current_version());
        let entry = current.get("original-id").unwrap();
        assert_eq!(entry.secret, "original");
        assert_eq!(entry.label, "renamed");
        assert!(!fs::read_to_string(&p).unwrap().contains("renamed"));

        // An external edit cannot be overwritten by a stale instance.
        fs::write(&p, "other").unwrap();
        assert!(matches!(
            vault.remove("original-id"),
            Err(VaultError::Changed)
        ));
        assert!(vault.get("original-id").is_some());
        assert_eq!(fs::read_to_string(&p).unwrap(), "other");
        cleanup(&p);
    }

    #[test]
    fn importing_a_key_validates_it_and_exposes_only_the_public_part() {
        let path = tmp_path();
        fs::write(&path, "not a private key").unwrap();
        assert!(VaultEntry::import_key(&path, None, "bad".into(), None, "").is_err());
        let key =
            ssh_key::PrivateKey::random(&mut rand::rng(), ssh_key::Algorithm::Ed25519).unwrap();
        let source = key.to_openssh(ssh_key::LineEnding::LF).unwrap();
        fs::write(&path, source.as_bytes()).unwrap();
        let entry = VaultEntry::import_key(&path, None, "key".into(), None, "").unwrap();
        fs::remove_file(&path).unwrap();
        assert_eq!(entry.kind, "ssh_key");
        assert_eq!(entry.secret, source.as_str());
        assert_eq!(
            entry.public_key.as_deref(),
            Some(key.public_key().to_openssh().unwrap().as_str())
        );
    }
}
