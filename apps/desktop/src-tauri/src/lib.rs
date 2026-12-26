//! Alpine Ty — Tauri 2 backend.
//! Owns application state and registers commands for the main window.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{Manager, State};

use crate::{
    import::ImportedSession,
    nettools::{
        dns_lookup as nettools_dns_lookup, netstat_list as nettools_netstat, parse_port_spec,
        port_scan_sync, tcp_ping_sync, traceroute as nettools_traceroute,
        whois_query as nettools_whois, DnsLookupResult, NetstatEntry, PortScanResult,
        TcpPingResult, TracerouteHop,
    },
    pty::{pty_kill_impl, pty_resize_impl, pty_spawn_impl, pty_write_impl, PtyEvent, PtySession},
    ssh::KnownHostsStore,
    storage::ListStore,
    vault::{Vault, VaultEntry},
};

mod git;
pub mod import;
mod macro_io;
mod macros;
pub mod nettools;
pub mod pty;
mod rdp;
mod recording;
mod remote;
mod serial;
pub mod ssh;
mod storage;
mod telnet;
pub mod vault;
mod vault_policy;
mod vnc;
mod xserver;

// ─────────────────────────────────────────────────────────────────────────────
// Domain Types
// ─────────────────────────────────────────────────────────────────────────────

fn default_auth() -> String {
    "password".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum SessionKind {
    Ssh {
        host: String,
        port: u16,
        username: String,
        auth_kind: String,
        vault_id: Option<String>,
    },
    Sftp {
        #[serde(default = "default_auth")]
        auth_kind: String,
        host: String,
        port: u16,
        username: String,
        vault_id: Option<String>,
    },
    Rdp {
        host: String,
        port: u16,
        username: Option<String>,
        vault_id: Option<String>,
    },
    Vnc {
        host: String,
        port: u16,
    },
    Serial {
        port: String,
        baud_rate: u32,
        data_bits: u8,
        stop_bits: String,
        parity: String,
        flow_control: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        eol: Option<serial::LineEnding>,
    },
    LocalShell,
    X11 {
        #[serde(default = "default_auth")]
        auth_kind: String,
        vault_id: Option<String>,
        host: String,
        port: u16,
        username: String,
    },
    Telnet {
        host: String,
        port: u16,
    },
    Mosh {
        host: String,
        username: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(deny_unknown_fields)]
pub struct Gateway {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_kind: String,
    pub vault_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(deny_unknown_fields)]
pub struct SessionProfile {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gateway: Option<ssh::JumpRoute<Gateway>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reconnect: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keepalive_secs: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_secs: Option<u16>,
    pub id: String,
    pub name: String,
    pub folder: Option<String>,
    pub icon_nr: i32,
    pub tags: Vec<String>,
    pub session: SessionKind,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Snippet {
    pub id: String,
    pub name: String,
    pub folder: Option<String>,
    pub content: String,
}

// ─────────────────────────────────────────────────────────────────────────────
// App State
// ─────────────────────────────────────────────────────────────────────────────

pub struct AppState {
    // parking_lot Mutexes — never hold over .await
    pub ssh_sessions: ssh::Sessions,
    ssh_auth: ssh::interactive::Requests,
    pub pty_sessions: Arc<Mutex<HashMap<String, PtySession>>>,
    serial_sessions: Arc<Mutex<HashMap<String, serial::SerialSession>>>,
    pub vault: Arc<vault::VaultSlot>,
    profiles: ListStore<SessionProfile>,
    saved_tunnels: ssh::tunnel::saved::Store,
    snippets: ListStore<Snippet>,
    macros: ListStore<macros::Macro>,
    macro_writes: macro_io::Tickets,
    pub known_hosts: Arc<Mutex<KnownHostsStore>>,
    pub app_dir: PathBuf,
}

impl AppState {
    fn new(app_dir: PathBuf) -> Self {
        let known_hosts_path = app_dir.join("known_hosts.json");
        let known_hosts = KnownHostsStore::new(&known_hosts_path);

        AppState {
            ssh_sessions: ssh::Sessions::default(),
            ssh_auth: ssh::interactive::Requests::default(),
            pty_sessions: Arc::new(Mutex::new(HashMap::new())),
            serial_sessions: Arc::default(),
            vault: Arc::default(),
            profiles: ListStore::new(app_dir.join("sessions.json")),
            saved_tunnels: ssh::tunnel::saved::Store::new(app_dir.join("tunnels.json")),
            snippets: ListStore::new(app_dir.join("snippets.json")),
            macros: ListStore::new(app_dir.join("macros.json")),
            macro_writes: macro_io::Tickets::default(),
            known_hosts: Arc::new(Mutex::new(known_hosts)),
            app_dir,
        }
    }

    fn vault_path(&self) -> PathBuf {
        self.app_dir.join("vault.json")
    }
}

// Profiles and import/export

#[tauri::command]
async fn session_list(state: State<'_, AppState>) -> Result<Vec<SessionProfile>, String> {
    state.profiles.list()
}

#[tauri::command]
async fn session_save(state: State<'_, AppState>, profile: SessionProfile) -> Result<(), String> {
    if profile.name.trim().is_empty() || profile.id.is_empty() {
        return Err("Name und ID der Sitzung fehlen.".into());
    }
    profile.validate_route()?;
    state.profiles.update(|profiles| {
        if let Some(existing) = profiles.iter_mut().find(|p| p.id == profile.id) {
            *existing = profile;
        } else {
            profiles.push(profile);
        }
    })
}

#[tauri::command]
async fn session_delete(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state
        .profiles
        .update(|profiles| profiles.retain(|p| p.id != id))
}

#[tauri::command]
async fn import_sessions(
    content: String,
    format: String,
) -> Result<Vec<import::ImportPreview>, String> {
    import::preview(&zeroize::Zeroizing::new(content), &format)
}

#[tauri::command]
async fn session_import_add(
    state: State<'_, AppState>,
    imported: Vec<ImportedSession>,
) -> Result<usize, String> {
    let mut items: Vec<_> = imported.into_iter().map(SessionProfile::from).collect();
    import::prepare_backup(&mut items)?;
    state
        .profiles
        .update(|profiles| import::merge(profiles, items))
}

#[tauri::command]
async fn session_preview_json(content: String) -> Result<Vec<SessionProfile>, String> {
    import::parse_backup(&zeroize::Zeroizing::new(content))
}

#[tauri::command]
async fn session_import_json(state: State<'_, AppState>, content: String) -> Result<usize, String> {
    let items = import::parse_backup(&zeroize::Zeroizing::new(content))?;
    state
        .profiles
        .update(|profiles| import::merge(profiles, items))
}

#[tauri::command]
async fn session_export(state: State<'_, AppState>) -> Result<bool, String> {
    let data = import::export_data(state.profiles.list()?)?;
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title(crate::ui_text("Export sessions", "Sitzungen exportieren"))
        .add_filter("JSON", &["json"])
        .set_file_name(crate::ui_text(
            "Alpine Ty-Sessions.json",
            "Alpine Ty-Sitzungen.json",
        ))
        .save_file()
        .await
    else {
        return Ok(false);
    };
    import::write_backup(&state.app_dir, file.path(), &data)?;
    Ok(true)
}

// ─────────────────────────────────────────────────────────────────────────────
// Local terminals
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
fn pty_spawn(
    state: State<'_, AppState>,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    on_event: Channel<PtyEvent>,
) -> Result<String, String> {
    pty_spawn_impl(cols, rows, cwd, on_event, Arc::clone(&state.pty_sessions))
}

#[tauri::command]
fn pty_write(state: State<'_, AppState>, id: String, data: String) -> Result<(), String> {
    pty_write_impl(&id, &data, &state.pty_sessions)
}

#[tauri::command]
fn pty_resize(state: State<'_, AppState>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    pty_resize_impl(&id, cols, rows, &state.pty_sessions)
}

#[tauri::command]
async fn pty_kill(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.macro_writes.close(&id);
    let sessions = state.pty_sessions.clone();
    tokio::task::spawn_blocking(move || pty_kill_impl(&id, &sessions))
        .await
        .map_err(|e| e.to_string())?
}

// ─────────────────────────────────────────────────────────────────────────────
// Vault commands

#[tauri::command]
fn vault_exists(state: State<'_, AppState>) -> Result<bool, String> {
    Vault::exists(&state.vault_path()).map_err(|e| e.to_string())
}

#[tauri::command]
async fn vault_unlock(
    state: State<'_, AppState>,
    master_password: String,
    create: bool,
    minutes: Option<u8>,
) -> Result<(), String> {
    let ticket = state.vault.unlock_ticket();
    let path = state.vault_path();
    let shared = Arc::clone(&state.vault);
    let password = zeroize::Zeroizing::new(master_password);
    if create {
        vault_policy::new_password(&password)?;
    }
    let session = tokio::task::spawn_blocking(move || {
        shared.open(ticket, &path, &password, create, minutes.unwrap_or(15))
    })
    .await
    .map_err(|e| e.to_string())??;
    if state.vault.session()? != session {
        return Err("Tresor ist gesperrt.".into());
    }
    state.vault.watch();
    Ok(())
}

#[tauri::command]
fn vault_activity(state: State<'_, AppState>, minutes: u8, active: bool) -> bool {
    state.vault.activity(minutes, active)
}

#[tauri::command]
async fn vault_change_password(
    state: State<'_, AppState>,
    current_password: String,
    new_password: String,
) -> Result<(), String> {
    let current = zeroize::Zeroizing::new(current_password);
    let replacement = zeroize::Zeroizing::new(new_password);
    vault_policy::new_password(&replacement)?;
    let shared = Arc::clone(&state.vault);
    let session = shared.session()?;
    tokio::task::spawn_blocking(move || shared.change_password(session, current, replacement))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn vault_lock(state: State<'_, AppState>) {
    state.vault.manual_lock();
}

#[tauri::command]
fn vault_is_unlocked(state: State<'_, AppState>) -> bool {
    state.vault.lock().is_some()
}

#[tauri::command]
fn vault_entry_list(state: State<'_, AppState>) -> Result<Vec<vault::EntryInfo>, String> {
    let guard = state.vault.lock();
    Ok(guard.as_ref().ok_or("Tresor ist gesperrt.")?.list())
}

#[tauri::command]
async fn vault_entry_save(
    state: State<'_, AppState>,
    id: Option<String>,
    label: String,
    kind: String,
    username: Option<String>,
    secret: String,
) -> Result<String, String> {
    let editing = id.is_some();
    let entry = VaultEntry {
        id: id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        label,
        kind,
        username,
        secret,
        public_key: None,
    };
    let mut guard = state.vault.lock();
    let vault = guard.as_mut().ok_or("Tresor ist gesperrt.")?;
    vault_policy::check_edit(vault, &entry, editing)?;
    vault.put(entry).map_err(|e| e.to_string())
}

#[tauri::command]
async fn vault_entry_delete(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let mut guard = state.vault.lock();
    let vault = guard.as_mut().ok_or("Tresor ist gesperrt.")?;
    vault_policy::remove(&state.profiles, vault, &id)
}

#[tauri::command]
async fn vault_import_key(
    state: State<'_, AppState>,
    id: Option<String>,
    label: String,
    username: Option<String>,
    passphrase: Option<String>,
) -> Result<Option<String>, String> {
    let phrase = zeroize::Zeroizing::new(passphrase.unwrap_or_default());
    if id.is_some() {
        // Key file import always creates a new entry. Renaming goes through entry_save.
        return Err(vault::VaultError::Invalid.to_string());
    }
    let session = state.vault.session()?;
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title(crate::ui_text(
            "Import private SSH key",
            "Privaten SSH-Schlüssel importieren",
        ))
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    // Only Rust receives the selected path and the key material.
    let path = file.path().to_owned();
    let entry = tokio::task::spawn_blocking(move || {
        VaultEntry::import_key(&path, id, label, username, &phrase)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    state
        .vault
        .commit(session, |vault| vault.put(entry).map(Some))
}

#[tauri::command]
async fn vault_generate_key(
    state: State<'_, AppState>,
    label: String,
    username: Option<String>,
    algorithm: Option<vault::KeyType>,
) -> Result<vault::GeneratedKey, String> {
    let session = state.vault.session()?;
    // RSA generation can take seconds. Keep it off both the async executor
    // and the vault mutex, and discard the key if the user locks meanwhile.
    let entry = tokio::task::spawn_blocking(move || {
        VaultEntry::generate(label, username, algorithm.unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    state.vault.commit(session, |vault| vault.save_key(entry))
}

#[tauri::command]
async fn vault_public_key(state: State<'_, AppState>, id: String) -> Result<String, String> {
    let guard = state.vault.lock();
    let vault = guard.as_ref().ok_or("Tresor ist gesperrt.")?;
    vault.public_key(&id).map_err(|e| e.to_string())
}

// ─────────────────────────────────────────────────────────────────────────────
// Snippet Commands (4)
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
async fn snippet_list(state: State<'_, AppState>) -> Result<Vec<Snippet>, String> {
    state.snippets.list()
}

#[tauri::command]
async fn snippet_save(state: State<'_, AppState>, snippet: Snippet) -> Result<(), String> {
    if snippet.name.trim().is_empty() || snippet.id.is_empty() || snippet.content.is_empty() {
        return Err("Bitte Name und Inhalt des Snippets angeben.".into());
    }
    state.snippets.update(|snippets| {
        if let Some(existing) = snippets.iter_mut().find(|s| s.id == snippet.id) {
            *existing = snippet;
        } else {
            snippets.push(snippet);
        }
    })
}

#[tauri::command]
async fn snippet_delete(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state
        .snippets
        .update(|snippets| snippets.retain(|s| s.id != id))
}

/// Send snippet text to a session. For PTY sessions, writes directly.
#[tauri::command]
fn snippet_send(
    state: State<'_, AppState>,
    session_kind: String,
    session_id: String,
    text: String,
    execute: Option<bool>,
) -> Result<(), String> {
    let mut payload = text;
    if execute.unwrap_or(false) && !payload.ends_with('\n') {
        payload.push('\n');
    }
    match session_kind.as_str() {
        "pty" => pty_write_impl(&session_id, &payload, &state.pty_sessions),
        _ => Err(format!(
            "Cannot send snippet to session kind '{session_kind}'"
        )),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Network Tool Commands (7)
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
async fn tcp_ping(
    host: String,
    port: u16,
    attempts: Option<usize>,
    timeout_ms: Option<u64>,
) -> Result<TcpPingResult, String> {
    let attempts = attempts.unwrap_or(4).clamp(1, 10);
    let timeout_ms = timeout_ms.unwrap_or(2000).clamp(1, 5000);
    let host = remote::host_name(&host, port)?.to_owned();
    tokio::task::spawn_blocking(move || tcp_ping_sync(&host, port, attempts, timeout_ms))
        .await
        .map_err(|e| format!("Task error: {e}"))
}

#[tauri::command]
async fn port_scan_spec(
    host: String,
    port_spec: String,
    timeout_ms: Option<u64>,
    concurrency: Option<usize>,
) -> Result<PortScanResult, String> {
    let ports = parse_port_spec(&port_spec);
    if ports.is_empty() {
        return Err("No valid ports in spec".into());
    }
    let timeout_ms = timeout_ms.unwrap_or(1000);
    let concurrency = concurrency.unwrap_or(50);
    let host_clone = host.clone();
    tokio::task::spawn_blocking(move || {
        port_scan_sync(&host_clone, &ports, timeout_ms, concurrency)
    })
    .await
    .map_err(|e| format!("Task error: {e}"))
}

#[tauri::command]
async fn dns_lookup(host: String, record_type: Option<String>) -> Result<DnsLookupResult, String> {
    let rtype = record_type.unwrap_or_else(|| "A".into());
    nettools_dns_lookup(&host, &rtype).await
}

#[tauri::command]
async fn traceroute_cmd(host: String) -> Result<Vec<TracerouteHop>, String> {
    nettools_traceroute(&host).await
}

#[tauri::command]
async fn whois_cmd(query: String) -> Result<String, String> {
    nettools_whois(&query).await
}

#[tauri::command]
async fn netstat_cmd() -> Result<Vec<NetstatEntry>, String> {
    nettools_netstat().await
}

// ─────────────────────────────────────────────────────────────────────────────
// App info command
// ─────────────────────────────────────────────────────────────────────────────

// Dialog titles use the same locale as the webview. This process has one UI.
static USE_GERMAN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
fn set_ui_language(language: String) {
    USE_GERMAN.store(language == "de", std::sync::atomic::Ordering::Relaxed);
}

fn ui_text(english: &'static str, german: &'static str) -> &'static str {
    if USE_GERMAN.load(std::sync::atomic::Ordering::Relaxed) {
        german
    } else {
        english
    }
}

#[tauri::command]
fn app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

// ─────────────────────────────────────────────────────────────────────────────
// App builder (run() entry point called from main.rs)
// ─────────────────────────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::init();

    tauri::Builder::default()
        .manage(git::Workspace::default())
        .manage(ssh::attempt::Attempts::default())
        .manage(rdp::Sessions::default())
        .manage(vnc::Sessions::default())
        .manage(ssh::sftp::transfers::Transfers::default())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_dir = app
                .path()
                .app_data_dir()
                .expect("Cannot resolve app data dir");
            std::fs::create_dir_all(&app_dir).ok();

            let state = AppState::new(app_dir);

            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            rdp::rdp_open,
            rdp::rdp_close,
            rdp::rdp_trust,
            rdp::rdp_ack,
            rdp::rdp_input,
            vnc::vnc_open,
            vnc::vnc_read,
            vnc::vnc_write,
            vnc::vnc_close,
            xserver::x11_send,
            git::git_snapshot,
            git::git_close,
            // Session profiles
            session_list,
            session_save,
            session_delete,
            import_sessions,
            session_preview_json,
            session_import_json,
            session_export,
            session_import_add,
            // SSH + SFTP
            ssh::pick_key_file,
            ssh::attempt::ssh_reserve,
            ssh::attempt::ssh_cancel_login,
            ssh::ssh_connect_cmd,
            ssh::interactive::ssh_auth_reply,
            ssh::ssh_disconnect,
            ssh::ssh_list,
            ssh::ssh_write,
            ssh::ssh_resize,
            ssh::sftp::monitor::sftp_linux_status,
            ssh::sftp::sftp_home,
            ssh::sftp::sftp_list,
            ssh::sftp::access::sftp_chmod,
            ssh::sftp::transfers::local::sftp_local_browse,
            ssh::sftp::transfers::local::sftp_local_forget,
            ssh::sftp::sftp_mkdir_cmd,
            ssh::sftp::sftp_delete,
            ssh::sftp::sftp_rename_cmd,
            ssh::sftp::editor::sftp_read_text,
            ssh::sftp::editor::sftp_save_text,
            ssh::sftp::transfers::sftp_prepare,
            ssh::sftp::transfers::sftp_transfer,
            ssh::sftp::transfers::sftp_transfer_chunk,
            ssh::sftp::transfers::sftp_transfer_cancel,
            // Local and remote terminals
            pty::local_info,
            remote::remote_pty_spawn,
            remote::remote_desktop_open,
            recording::recording_save,
            macro_io::macro_write,
            macro_io::macro_cancel,
            macros::macro_list,
            macros::macro_commit,
            macros::macro_export,
            pty_spawn,
            pty_write,
            pty_resize,
            pty_kill,
            // Vault
            vault::backup::vault_backup,
            vault::backup::vault_verify_backup,
            vault::backup::vault_restore,
            vault::transfer::vault_export_entries,
            vault::transfer::vault_preview_import,
            vault::transfer::vault_import_entries,
            vault::transfer::vault_cancel_import,
            vault_exists,
            vault_generate_key,
            vault_import_key,
            vault_public_key,
            vault_unlock,
            vault_activity,
            vault_change_password,
            vault_lock,
            vault_is_unlocked,
            vault_entry_list,
            vault_entry_save,
            vault_entry_delete,
            // Snippets (4)
            snippet_list,
            snippet_save,
            snippet_delete,
            snippet_send,
            // Tunnels (8)
            ssh::tunnel::tunnel_list,
            ssh::tunnel::tunnel_open,
            ssh::tunnel::tunnel_close,
            ssh::tunnel::saved::tunnel_saved,
            ssh::tunnel::saved::tunnel_save,
            ssh::tunnel::saved::tunnel_start,
            ssh::tunnel::saved::tunnel_forget,
            ssh::tunnel::saved::tunnel_restore,
            // Network Tools (7)
            tcp_ping,
            port_scan_spec,
            dns_lookup,
            traceroute_cmd,
            whois_cmd,
            netstat_cmd,
            // Serial
            serial::serial_list_ports,
            serial::serial_open,
            serial::serial_write,
            serial::serial_break,
            serial::serial_close,
            // App
            app_version,
            set_ui_language,
        ])
        .run(tauri::generate_context!())
        .expect("Error running Alpine Ty");
}
