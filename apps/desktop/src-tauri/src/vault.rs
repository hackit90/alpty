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
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use thiserror::Error;
use zeroize::{ZeroizeOnDrop, Zeroizing};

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
    #[error("Verschlüsselung fehlgeschlagen.")]
    Encrypt,
    #[error("Tresor kann nicht gelesen oder geschrieben werden: {0}")]
    Io(#[from] std::io::Error),
    #[error("Der Tresor wurde extern geändert. Bitte sperren und erneut entsperren.")]
    Changed,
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
    #[serde(flatten)]
    sealed: Sealed,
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

impl VaultEntry {
    pub fn import_key(
        path: &Path,
        id: Option<String>,
        label: String,
        username: Option<String>,
        passphrase: &str,
    ) -> Result<Self, VaultError> {
        const MAX_BYTES: u64 = 512 * 1024;
        let meta = fs::metadata(path)?;
        if !meta.is_file() || meta.len() > MAX_BYTES {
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
        fs::File::open(path)?
            .take(MAX_BYTES + 1)
            .read_to_string(&mut entry.secret)?;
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

#[derive(Serialize)]
pub struct GeneratedKey {
    id: String,
    public_key: String,
}

pub struct Vault {
    key_bytes: Zeroizing<[u8; 32]>,
    entries: Vec<VaultEntry>,
    path: PathBuf,
    salt: Vec<u8>,
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
    // Retain only encrypted bytes, to detect other writers before replacing.
    previous: Vec<u8>,
}

impl Vault {
    pub fn create(path: &Path, master_password: &str) -> Result<Self, VaultError> {
        if master_password.is_empty() {
            return Err(VaultError::Password);
        }
        let mut salt = vec![0u8; 16];
        getrandom::fill(&mut salt).map_err(|_| VaultError::Rng)?;
        let (m_cost, t_cost, p_cost) = (65536, 3, 1);
        let key_bytes = derive_key(master_password.as_bytes(), &salt, m_cost, t_cost, p_cost)?;
        let mut vault = Self {
            key_bytes,
            entries: Vec::new(),
            path: path.to_owned(),
            salt,
            m_cost,
            t_cost,
            p_cost,
            previous: Vec::new(),
        };
        vault.previous = vault.encode()?;
        atomic_create(path, &vault.previous)?;
        Ok(vault)
    }

    pub fn unlock(path: &Path, master_password: &str) -> Result<Self, VaultError> {
        let previous = fs::read(path)?;
        let file: VaultFile = serde_json::from_slice(&previous).map_err(|_| VaultError::Invalid)?;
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
        let key_bytes = derive_key(master_password.as_bytes(), &salt, m_cost, t_cost, p_cost)?;
        let cipher = make_cipher(&key_bytes);
        let entries = match (file.version, file.sealed, file.entries) {
            (2, Some(sealed), None) => {
                let bytes = decrypt(&cipher, sealed)?;
                serde_json::from_slice(&bytes).map_err(|_| VaultError::Invalid)?
            }
            // Original files had no version field or verifier for empty vaults.
            (0, None, Some(legacy_entries)) => {
                let mut entries = Vec::with_capacity(legacy_entries.len());
                for legacy in legacy_entries {
                    let bytes = decrypt(&cipher, legacy.sealed)?;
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
            key_bytes,
            entries,
            path: path.to_owned(),
            salt,
            m_cost,
            t_cost,
            p_cost,
            previous,
        })
    }

    fn encode(&self) -> Result<Vec<u8>, VaultError> {
        let mut nonce = [0u8; 12];
        getrandom::fill(&mut nonce).map_err(|_| VaultError::Rng)?;
        let plaintext =
            Zeroizing::new(serde_json::to_vec(&self.entries).map_err(|_| VaultError::Invalid)?);
        let ciphertext = make_cipher(&self.key_bytes)
            .encrypt(&aes_gcm::Nonce::from(nonce), plaintext.as_slice())
            .map_err(|_| VaultError::Encrypt)?;
        let file = VaultFile {
            version: 2,
            salt: B64.encode(&self.salt),
            argon2_m_cost: self.m_cost,
            argon2_t_cost: self.t_cost,
            argon2_p_cost: self.p_cost,
            sealed: Some(Sealed {
                nonce: B64.encode(nonce),
                ciphertext: B64.encode(ciphertext),
            }),
            entries: None,
        };
        serde_json::to_vec_pretty(&file).map_err(|_| VaultError::Invalid)
    }

    fn save(&mut self) -> Result<(), VaultError> {
        let bytes = self.encode()?;
        if fs::read(&self.path)? != self.previous {
            return Err(VaultError::Changed);
        }
        atomic_write(&self.path, &bytes)?;
        self.previous = bytes;
        Ok(())
    }

    pub fn list(&self) -> Vec<EntryInfo> {
        self.entries
            .iter()
            .map(|e| EntryInfo {
                id: e.id.clone(),
                label: e.label.clone(),
                kind: e.kind.clone(),
                username: e.username.clone(),
            })
            .collect()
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

    pub fn generate_key(
        &mut self,
        label: String,
        username: Option<String>,
    ) -> Result<GeneratedKey, VaultError> {
        let key = ssh_key::PrivateKey::random(&mut rand::rng(), ssh_key::Algorithm::Ed25519)
            .map_err(|_| VaultError::Key)?;
        let public_key = key.public_key().to_openssh().map_err(|_| VaultError::Key)?;
        let private = key
            .to_openssh(ssh_key::LineEnding::LF)
            .map_err(|_| VaultError::Key)?;
        let id = self.put(VaultEntry {
            id: uuid::Uuid::new_v4().to_string(),
            label,
            kind: "ssh_key".into(),
            username,
            secret: private.to_string(),
            public_key: Some(public_key.clone()),
        })?;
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

    fn tmp_path() -> PathBuf {
        std::env::temp_dir().join(format!("alpty_vault_{}.json", uuid::Uuid::new_v4()))
    }

    // V1: Create vault — file exists
    #[test]
    fn v1_create_file_exists() {
        let p = tmp_path();
        Vault::create(&p, "pw").expect("create");
        assert!(p.exists());
        let _ = fs::remove_file(&p);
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
        let _ = fs::remove_file(&p);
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
        let _ = fs::remove_file(&p);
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
        let _ = fs::remove_file(&p);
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
        fs::remove_file(p).unwrap();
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
        let mut vault = Vault::unlock(&p, "legacy").unwrap();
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
        fs::remove_file(p).unwrap();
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
