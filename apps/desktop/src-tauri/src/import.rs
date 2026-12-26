//! Import only connection metadata. Never interpret remote commands, credentials,
//! proxy settings, key paths, includes, macros, or terminal configuration.
//! MobaXterm format reference: https://gist.github.com/Ruzgfpegk/ab597838e4abbe8de30d7224afd062ea
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

use crate::{SessionKind, SessionProfile};

mod backup;
pub(crate) use backup::{export_data, parse_backup, prepare_backup, write_backup};
mod putty;
mod xml;

pub const MAX_IMPORT_BYTES: usize = 16 * 1024 * 1024;
const MAX_SESSIONS: usize = 4096;

fn too_many() -> String {
    crate::ui_text(
        "Choose a file with at most 4,096 sessions.",
        "Wähle eine Datei mit höchstens 4096 Sitzungen.",
    )
    .into()
}

/// Preview-only notices. Never return the omitted commands, proxy credentials,
/// key paths or gateway addresses to the WebView.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportWarning {
    Gateway,
    Proxy,
    TlsTunnel,
    StartupCommand,
    IdentityFile,
    OmittedFields,
}

/// Unsupported records can be shown in the preview but cannot be deserialized
/// as ImportedSession by the command that actually saves selected profiles.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum ImportPreview {
    Session(ImportedSession),
    Unsupported {
        name: String,
        icon_nr: i32,
        folder: Option<String>,
        kind: PreviewOnlyKind,
        warnings: [&'static str; 1],
    },
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PreviewOnlyKind {
    Unknown,
}

impl ImportPreview {
    fn into_session(self) -> Option<ImportedSession> {
        match self {
            Self::Session(session) => Some(session),
            Self::Unsupported { .. } => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportedSession {
    pub name: String,
    pub icon_nr: i32,
    pub folder: Option<String>,
    pub kind: ImportedSessionKind,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<ImportWarning>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum ImportedSessionKind {
    Ssh {
        host: String,
        port: u16,
        username: Option<String>,
    },
    Sftp {
        host: String,
        port: u16,
        username: Option<String>,
    },
    Rdp {
        host: String,
        port: u16,
        username: Option<String>,
    },
    Vnc {
        host: String,
        port: u16,
    },
    Serial {
        port: String,
        baud_rate: u32,
    },
    Telnet {
        host: String,
        port: u16,
    },
}

impl From<ImportedSession> for SessionProfile {
    fn from(item: ImportedSession) -> Self {
        use ImportedSessionKind::*;
        let session = match item.kind {
            Ssh {
                host,
                port,
                username,
            } => SessionKind::Ssh {
                host,
                port,
                username: username.unwrap_or_default(),
                auth_kind: "password".into(),
                vault_id: None,
            },
            Sftp {
                host,
                port,
                username,
            } => SessionKind::Sftp {
                auth_kind: "password".into(),
                host,
                port,
                username: username.unwrap_or_default(),
                vault_id: None,
            },
            Rdp {
                host,
                port,
                username,
            } => SessionKind::Rdp {
                host,
                port,
                username,
                vault_id: None,
            },
            Vnc { host, port } => SessionKind::Vnc { host, port },
            Serial { port, baud_rate } => SessionKind::Serial {
                port,
                baud_rate,
                data_bits: 8,
                stop_bits: "1".into(),
                parity: "none".into(),
                flow_control: None,
                eol: None,
            },
            Telnet { host, port } => SessionKind::Telnet { host, port },
        };
        SessionProfile {
            reconnect: None,
            keepalive_secs: None,
            retry_secs: None,
            gateway: None,
            id: String::new(),
            name: item.name,
            icon_nr: item.icon_nr,
            folder: item.folder,
            tags: Vec::new(),
            session,
        }
    }
}

/// Remove credential references from both exported and incoming backups.
/// Imported files must never select credentials from the destination machine.
pub fn strip_credentials(profile: &mut SessionProfile) {
    if let Some(route) = &mut profile.gateway {
        for gateway in route.iter_mut() {
            gateway.vault_id = None;
            gateway.auth_kind = "password".into();
        }
    }
    profile.reconnect = None;
    match &mut profile.session {
        SessionKind::X11 {
            auth_kind,
            vault_id,
            ..
        }
        | SessionKind::Sftp {
            auth_kind,
            vault_id,
            ..
        }
        | SessionKind::Ssh {
            vault_id,
            auth_kind,
            ..
        } => {
            *vault_id = None;
            *auth_kind = "password".into();
        }
        SessionKind::Rdp { vault_id, .. } => {
            *vault_id = None;
        }
        _ => {}
    }
}

/// Profile IDs belong to the destination only. Compare sanitized records so a
/// backup imported back into the same app does not duplicate existing sessions.
pub fn merge(profiles: &mut Vec<SessionProfile>, items: Vec<SessionProfile>) -> usize {
    let mut existing: HashSet<_> = profiles
        .iter()
        .cloned()
        .map(|mut p| {
            p.id.clear();
            strip_credentials(&mut p);
            p
        })
        .collect();
    let before = profiles.len();
    for mut item in items {
        item.id.clear();
        strip_credentials(&mut item);
        if existing.insert(item.clone()) {
            item.id = uuid::Uuid::new_v4().to_string();
            profiles.push(item);
        }
    }
    profiles.len() - before
}

pub fn parse(content: &str, format: &str) -> Result<Vec<ImportedSession>, String> {
    Ok(preview(content, format)?
        .into_iter()
        .filter_map(ImportPreview::into_session)
        .collect())
}

pub fn preview(content: &str, format: &str) -> Result<Vec<ImportPreview>, String> {
    if content.len() > MAX_IMPORT_BYTES {
        return Err(backup::size_limit());
    }
    let content = content.trim_start_matches('\u{feff}');
    let sessions = match format {
        "xml" => return xml::preview(content),
        "auto" if content.trim_start().starts_with('<') => return xml::preview(content),
        "mobaxterm" => return preview_bookmarks(content),
        "openssh" => parse_openssh(content)?,
        "putty" => putty::parse(content)?,
        "auto" if putty::looks_like_registry(content) => putty::parse(content)?,
        "auto" => {
            // A MobaXterm.ini file can contain unrelated sensitive sections.
            if content
                .lines()
                .any(|s| s.trim_start().starts_with('[') || bookmark_fields(s).is_some())
            {
                return preview_bookmarks(content);
            }
            parse_openssh(content)?
        }
        _ => {
            return Err(
                crate::ui_text("Unknown import format.", "Unbekanntes Importformat.").into(),
            )
        }
    };
    Ok(sessions.into_iter().map(ImportPreview::Session).collect())
}

/// Supports .mxtsessions, the Bookmarks sections of MobaXterm.ini, and
/// individual .moba exports. Ignore all non-bookmark INI sections.
pub fn parse_mxtsessions(content: &str) -> Vec<ImportedSession> {
    preview_bookmarks(content)
        .unwrap_or_default()
        .into_iter()
        .filter_map(ImportPreview::into_session)
        .collect()
}

fn preview_bookmarks(content: &str) -> Result<Vec<ImportPreview>, String> {
    let mut sessions = Vec::new();
    let mut in_bookmarks = true;
    let mut folder = None;
    for line in content.trim_start_matches('\u{feff}').lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with([';', '#']) {
            continue;
        }
        if let Some(section) = line.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            let section = section.trim().to_ascii_lowercase();
            in_bookmarks = section == "bookmarks"
                || section
                    .strip_prefix("bookmarks_")
                    .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()));
            folder = None;
            continue;
        }
        if !in_bookmarks {
            continue;
        }
        if let Some((name, path)) = line.split_once('=') {
            if name.trim().eq_ignore_ascii_case("SubRep") {
                let path = path.trim().trim_matches(['/', '\\']).replace('\\', "/");
                if !valid_text(&path, 1024) || path.split('/').count() > 32 {
                    return Err(crate::ui_text(
                        "Invalid bookmark folder. Check the folder names and nesting.",
                        "Ungültiger Lesezeichenordner. Prüfe Ordnernamen und Ordnertiefe.",
                    )
                    .into());
                }
                folder = (!path.is_empty()).then_some(path);
                continue;
            }
        }
        if let Some(session) = preview_bookmark(line, folder.as_deref()) {
            if sessions.len() >= MAX_SESSIONS {
                return Err(too_many());
            }
            sessions.push(session);
        }
    }
    Ok(sessions)
}

fn field(text: &str) -> Option<&str> {
    let value = text.trim();
    (!value.is_empty() && !value.eq_ignore_ascii_case("<default>")).then_some(value)
}

fn valid_text(value: &str, limit: usize) -> bool {
    value.len() <= limit && !value.contains(|ch: char| ch.is_control() ||
        matches!(ch, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

fn valid_user(value: &str) -> bool {
    valid_text(value, 256) && !value.contains(':')
}

fn valid_host(host: &str) -> bool {
    if host.contains(':') {
        return host
            .strip_prefix('[')
            .and_then(|s| s.strip_suffix(']'))
            .unwrap_or(host)
            .parse::<std::net::Ipv6Addr>()
            .is_ok();
    }
    !host.is_empty()
        && valid_text(host, 512)
        && !host.starts_with('-')
        && host
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

fn valid_serial(port: &str) -> bool {
    if port.len() > 512 {
        return false;
    }
    if let Some(number) = port.to_ascii_uppercase().strip_prefix("COM") {
        return number.bytes().all(|b| b.is_ascii_digit())
            && number.parse::<u16>().is_ok_and(|n| n > 0);
    }
    (port.starts_with("/dev/tty") || port.starts_with("/dev/cu."))
        && port[5..]
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

// MobaXterm connection options use different zero-based field offsets for each
// protocol. Only inspect known positions in the first group. In particular the
// default proxy *port* is populated even when a proxy is disabled.
fn bookmark_warnings(code: &str, settings: &str) -> Vec<ImportWarning> {
    use ImportWarning::*;
    let mut warnings = Vec::new();
    for (index, raw) in settings.split('%').take(21).enumerate().skip(4) {
        let Some(value) = field(raw).filter(|v| !v.eq_ignore_ascii_case("<none>")) else {
            continue;
        };
        let warning = match (code, index) {
            ("0", 8) | ("4", 13 | 20) | ("5", 5) => Gateway,
            ("0", 19) | ("5", 13) | ("7", 10) if value.parse::<u8>().is_ok_and(|n| n > 0) => Proxy,
            ("5", 11) if value == "-1" => TlsTunnel,
            ("0", 7) | ("4", 12) => StartupCommand,
            ("0", 14) | ("7", 9) => IdentityFile,
            _ => continue,
        };
        if !warnings.contains(&warning) {
            warnings.push(warning);
        }
    }
    warnings
}

fn bookmark_fields(line: &str) -> Option<(&str, i32, &str, &str)> {
    let mut parts = line.split('#');
    let prefix = parts.next()?.trim();
    let name = prefix.split_once('=').map_or(prefix, |(n, _)| n).trim();
    if name.is_empty() || !valid_text(name, 1024) {
        return None;
    }
    let icon_nr = parts.next()?.trim().parse::<i32>().ok()?;
    let settings = parts.next()?.trim();
    let (code, _) = settings.split_once('%')?;
    if code.is_empty() || !code.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((name, icon_nr, code, settings))
}

fn preview_bookmark(line: &str, folder: Option<&str>) -> Option<ImportPreview> {
    let (name, icon_nr, code, settings) = bookmark_fields(line)?;
    if !matches!(code, "0" | "1" | "4" | "5" | "7" | "8") {
        return Some(ImportPreview::Unsupported {
            name: name.into(),
            icon_nr,
            folder: folder.map(str::to_owned),
            kind: PreviewOnlyKind::Unknown,
            warnings: ["unsupported_protocol"],
        });
    }
    let mut fields = settings.split('%').skip(1);
    let host = field(fields.next()?)?.to_owned();
    if (code == "8" && !valid_serial(&host)) || (code != "8" && !valid_host(&host)) {
        return None;
    }
    let number = fields.next().and_then(field);
    let port = |default| match number {
        Some(s) => s.parse::<u16>().ok().filter(|p| *p != 0),
        None => Some(default),
    };
    let username = fields.next().and_then(field).map(str::to_owned);
    if matches!(code, "0" | "4" | "7") && username.as_deref().is_some_and(|user| !valid_user(user))
    {
        return None;
    }
    let (kind, icon) = match code {
        "0" => (
            ImportedSessionKind::Ssh {
                host,
                port: port(22)?,
                username,
            },
            109,
        ),
        "1" => (
            ImportedSessionKind::Telnet {
                host,
                port: port(23)?,
            },
            98,
        ),
        "4" => (
            ImportedSessionKind::Rdp {
                host,
                port: port(3389)?,
                username,
            },
            91,
        ),
        "5" => (
            ImportedSessionKind::Vnc {
                host,
                port: port(5900)?,
            },
            128,
        ),
        "7" => (
            ImportedSessionKind::Sftp {
                host,
                port: port(22)?,
                username,
            },
            140,
        ),
        "8" => {
            let baud_rate = number.unwrap_or("9600").parse::<u32>().ok()?;
            if !(300..=4_000_000).contains(&baud_rate) {
                return None;
            }
            (
                ImportedSessionKind::Serial {
                    port: host,
                    baud_rate,
                },
                131,
            )
        }
        _ => return None,
    };
    Some(ImportPreview::Session(ImportedSession {
        name: name.into(),
        folder: folder.map(str::to_owned),
        icon_nr: if icon_nr > 0 { icon_nr } else { icon },
        kind,
        warnings: bookmark_warnings(code, settings),
    }))
}

/// Parse literal OpenSSH aliases and global defaults, preserving first values.
/// Never follow Include files or execute Match/ProxyCommand directives.
fn parse_openssh<'a>(content: &'a str) -> Result<Vec<ImportedSession>, String> {
    #[derive(Default, Clone)]
    struct Options<'a> {
        hostname: Option<&'a str>,
        port: Option<&'a str>,
        user: Option<&'a str>,
        warnings: Vec<ImportWarning>,
    }
    let mut aliases = Vec::new();
    let mut options = HashMap::<&str, Options>::new();
    let mut defaults = Options::default();
    let mut global = true;
    let mut current = Vec::new();
    let mut first = HashSet::new();
    for line in content.lines() {
        let line = line.split('#').next().unwrap_or_default().trim();
        let Some((key, args)) = line.split_once(|c: char| c.is_whitespace() || c == '=') else {
            continue;
        };
        let args = args.trim_start().trim_start_matches('=').trim();
        let key = key.to_ascii_lowercase();
        if key == "match" || key == "host" {
            current.clear();
            first.clear();
            global = key == "host" && args == "*";
            if key == "host" && !global {
                for alias in args
                    .split_whitespace()
                    .map(|a| a.trim_matches('"'))
                    .filter(|a| valid_host(a))
                {
                    if !first.insert(alias.to_owned()) {
                        continue;
                    }
                    if !options.contains_key(alias) {
                        if aliases.len() >= MAX_SESSIONS {
                            return Err(too_many());
                        }
                        aliases.push(alias);
                        options.insert(alias, defaults.clone());
                    }
                    current.push(alias);
                }
                first.clear();
            }
            continue;
        }
        let value = args.trim_matches('"');
        let warning = match key.as_str() {
            "proxyjump" => Some(ImportWarning::Gateway),
            "proxycommand" => Some(ImportWarning::Proxy),
            "identityfile" => Some(ImportWarning::IdentityFile),
            "remotecommand" | "localcommand" => Some(ImportWarning::StartupCommand),
            "include" | "localforward" | "remoteforward" | "dynamicforward" => {
                Some(ImportWarning::OmittedFields)
            }
            _ => None,
        };
        if let Some(warning) = warning {
            if !value.eq_ignore_ascii_case("none") && first.insert(key) {
                let warn = |opts: &mut Options<'a>| {
                    if !opts.warnings.contains(&warning) {
                        opts.warnings.push(warning);
                    }
                };
                if global {
                    warn(&mut defaults);
                } else {
                    for alias in &current {
                        if let Some(opts) = options.get_mut(alias) {
                            warn(opts);
                        }
                    }
                }
            }
            continue;
        }
        if value.is_empty()
            || value.contains(char::is_whitespace)
            || value.len() > 512
            || !matches!(key.as_str(), "user" | "hostname" | "port")
            || !first.insert(key.clone())
        {
            continue;
        }
        let set = |opts: &mut Options<'a>| match key.as_str() {
            "hostname" => {
                opts.hostname.get_or_insert(value);
            }
            "port" => {
                opts.port.get_or_insert(value);
            }
            "user" => {
                opts.user.get_or_insert(value);
            }
            _ => {}
        };
        if global {
            set(&mut defaults);
        } else {
            for alias in &current {
                if let Some(opts) = options.get_mut(alias) {
                    set(opts);
                }
            }
        }
    }

    Ok(aliases
        .into_iter()
        .filter_map(|alias| {
            let opts = options.remove(alias)?;
            let host = opts
                .hostname
                .or(defaults.hostname)
                .unwrap_or(alias)
                .replace("%h", alias);
            let port = opts
                .port
                .or(defaults.port)
                .unwrap_or("22")
                .parse::<u16>()
                .ok()?;
            let username = opts.user.or(defaults.user);
            if !valid_host(&host) || port == 0 || username.is_some_and(|u| !valid_user(u)) {
                return None;
            }
            let mut warnings = opts.warnings;
            for warning in &defaults.warnings {
                if !warnings.contains(warning) {
                    warnings.push(*warning);
                }
            }
            Some(ImportedSession {
                name: alias.to_owned(),
                icon_nr: 109,
                folder: None,
                warnings,
                kind: ImportedSessionKind::Ssh {
                    host,
                    port,
                    username: username.map(str::to_owned),
                },
            })
        })
        .collect())
}
#[cfg(test)]
mod tests {
    use super::*;

    fn parse_session_line(line: &str) -> Option<ImportedSession> {
        preview_bookmark(line, None)?.into_session()
    }

    // T1: Basic SSH session parses correctly
    #[test]
    fn t1_ssh_basic() {
        let line = "My Server#109#0%192.168.1.10%22%admin%";
        let session = parse_session_line(line).unwrap();
        assert_eq!(session.name, "My Server");
        assert_eq!(session.icon_nr, 109);
        assert!(matches!(
            session.kind,
            ImportedSessionKind::Ssh {
                ref host,
                port: 22,
                username: Some(ref u),
            } if host == "192.168.1.10" && u == "admin"
        ));
    }

    // T2: SSH with non-standard port
    #[test]
    fn t2_ssh_nonstandard_port() {
        let line = "DevBox#109#0%dev.example.com%2222%root%";
        let session = parse_session_line(line).unwrap();
        assert!(matches!(
            session.kind,
            ImportedSessionKind::Ssh { port: 2222, .. }
        ));
    }

    // T3: RDP session type=4
    #[test]
    fn t3_rdp() {
        let line = "Windows Server#91#4%win2022.local%3389%Administrator%";
        let session = parse_session_line(line).unwrap();
        assert!(matches!(
            session.kind,
            ImportedSessionKind::Rdp {
                port: 3389,
                username: Some(_),
                ..
            }
        ));
        assert_eq!(session.icon_nr, 91);
    }

    // T4: VNC session type=5
    #[test]
    fn t4_vnc() {
        let line = "Linux Desktop#128#5%ubuntu-desktop%5900%%";
        let session = parse_session_line(line).unwrap();
        assert!(matches!(
            session.kind,
            ImportedSessionKind::Vnc { port: 5900, .. }
        ));
    }

    // T5: SFTP standalone type=7
    #[test]
    fn t5_sftp() {
        let line = "FTP Server#140#7%files.example.com%22%ftpuser%";
        let session = parse_session_line(line).unwrap();
        assert!(matches!(
            session.kind,
            ImportedSessionKind::Sftp { port: 22, .. }
        ));
    }

    // T6: Serial type=8
    #[test]
    fn t6_serial() {
        let line = "Router Console#131#8%/dev/ttyUSB0%115200%%";
        let session = parse_session_line(line).unwrap();
        assert!(matches!(
            session.kind,
            ImportedSessionKind::Serial {
                baud_rate: 115200,
                ..
            }
        ));
    }

    // T7: <default> username is filtered → None
    #[test]
    fn t7_default_username_filtered() {
        let line = "No Auth#109#0%myhost%22%<default>%";
        let session = parse_session_line(line).unwrap();
        assert!(matches!(
            session.kind,
            ImportedSessionKind::Ssh { username: None, .. }
        ));
    }

    // T8: SSH with missing port defaults to 22
    #[test]
    fn t8_ssh_default_port() {
        let line = "No Port#109#0%myhost%%admin%";
        let session = parse_session_line(line).unwrap();
        assert!(matches!(
            session.kind,
            ImportedSessionKind::Ssh { port: 22, .. }
        ));
    }

    // T9: Full file parse — skips headers and empty lines, returns correct count
    #[test]
    fn t9_full_file_parse() {
        let content = r#"
[Bookmarks]
SubRep=
ImgNum=42

server1#109#0%host1%22%user1%
server2#91#4%host2%3389%Admin%

[Bookmarks_0]
SubRep=Servers
server3#128#5%host3%5901%%
"#;
        let sessions = parse_mxtsessions(content);
        assert_eq!(
            sessions.len(),
            3,
            "Expected 3 sessions, got {}",
            sessions.len()
        );
        assert_eq!(sessions[0].name, "server1");
        assert_eq!(sessions[2].name, "server3");
    }

    #[test]
    fn real_exports_keep_folders_and_drop_unrelated_data() {
        let file = "\u{feff}[Bookmarks]\r\nSubRep=Group\\Lab\r\nVPN=; logout#109#0%dev.test%2222%admin%never-import#Font%11\r\n\
        [Credentials]\r\nFake= #109#0%hidden%22%user\r\n\
        [Bookmarks_8]\r\nSubRep=\r\nDesktop= #91#4%desktop.test%3389%ACME\\Amy#Font\r\n";
        let imported = parse(file, "auto").unwrap();
        assert_eq!(imported.len(), 2);
        assert_eq!(imported[0].name, "VPN");
        assert_eq!(imported[0].folder.as_deref(), Some("Group/Lab"));
        assert_eq!(imported[1].name, "Desktop");
        assert_eq!(imported[1].folder, None);
        assert!(!serde_json::to_string(&imported)
            .unwrap()
            .contains("never-import"));
    }

    #[test]
    fn unsupported_or_invalid_entries_are_skipped() {
        let imported = parse_mxtsessions("[Bookmarks]\nBrowser= #313#11%https://example.test%1\nBad= #109#0%host%99999\nEmpty= #109#0%%%\nValid= #98#1%router%23");
        assert_eq!(imported.len(), 1);
        assert_eq!(imported[0].name, "Valid");
    }

    #[test]
    fn moba_preview_warns_without_exposing_omitted_fields() {
        let input = concat!(
            "[Bookmarks]\nSubRep=Servers\\Test\n",
            "Jump= #109#0%app.test%22%alex%%-1%-1%private-command%private-gateway%22%private-user%0%0%0%private-path%%-1%0%0%2%private-proxy%1080#private-font\n",
            "Web= #313#11%https://private-url.test/%private-data\n",
            "[Credentials]\nprivate-bookmark= #109#0%hidden%22%user\n"
        );
        let rows = serde_json::to_value(preview(input, "auto").unwrap()).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 2);
        assert_eq!(
            rows[0]["warnings"],
            serde_json::json!(["startup_command", "gateway", "identity_file", "proxy"])
        );
        assert_eq!(rows[0]["kind"]["host"], "app.test");
        assert_eq!(
            rows[1],
            serde_json::json!({
                "name":"Web", "icon_nr":313, "folder":"Servers/Test",
                "kind":{"type":"unknown"}, "warnings":["unsupported_protocol"]
            })
        );
        assert!(!rows.to_string().contains("private-"));
        assert_eq!(parse(input, "auto").unwrap().len(), 1);
        let selected: ImportedSession = serde_json::from_value(rows[0].clone()).unwrap();
        let stored = serde_json::to_value(SessionProfile::from(selected)).unwrap();
        assert!(stored.get("warnings").is_none());
        assert!(serde_json::from_value::<ImportedSession>(rows[1].clone()).is_err());
    }

    #[test]
    fn warnings_follow_per_protocol_options_and_ignore_defaults() {
        use ImportWarning::*;
        let sample = |code: &str, options: &[(usize, &str)]| {
            let mut fields = [""; 22];
            fields[0] = code;
            fields[1] = "host.test";
            for (index, value) in options {
                fields[*index] = value;
            }
            parse_session_line(&format!("Test= #109#{}", fields.join("%"))).unwrap()
        };
        let defaults = sample(
            "0",
            &[(7, "<none>"), (8, "<default>"), (19, "0"), (21, "1080")],
        );
        let legacy = serde_json::to_value(&defaults).unwrap();
        assert!(legacy.get("warnings").is_none());
        assert_eq!(
            serde_json::from_value::<ImportedSession>(legacy).unwrap(),
            defaults
        );
        assert_eq!(
            sample("4", &[(12, "cmd"), (13, "jump"), (20, "rdg")]).warnings,
            [StartupCommand, Gateway]
        );
        assert_eq!(
            sample("5", &[(5, "jump"), (11, "-1"), (13, "1")]).warnings,
            [Gateway, TlsTunnel, Proxy]
        );
        let sftp = sample(
            "7",
            &[(9, "private-key"), (10, "2"), (14, "private-password")],
        );
        assert_eq!(sftp.warnings, [IdentityFile, Proxy]);
        assert!(!serde_json::to_string(&sftp).unwrap().contains("private-"));
        assert!(sample("7", &[(10, "0"), (12, "1080")]).warnings.is_empty());
    }

    #[test]
    fn openssh_literal_hosts_only() {
        let imported = parse("Host dev alt\n HostName = \"lab.test\" # internal\n Port 2222\n Port 1000\nProxyCommand fake-secret\nHost prod\n User Jane\nMatch exec foo\n Port 42\nHost *.test\n User hidden\nHost *\n User admin\n", "auto").unwrap();
        assert_eq!(imported.len(), 3);
        assert_eq!(imported[1].name, "alt");
        assert!(
            matches!(&imported[1].kind, ImportedSessionKind::Ssh { host, username, port:2222 } if host=="lab.test" && username.as_deref()==Some("admin"))
        );
        assert!(
            matches!(&imported[2].kind, ImportedSessionKind::Ssh { host, username, port:22 } if host=="prod" && username.as_deref()==Some("Jane"))
        );
    }

    #[test]
    fn openssh_warns_for_ignored_route_key_command_and_global_defaults() {
        use ImportWarning::*;
        let rows = parse(concat!(
            "Host web\n ProxyJump hidden\n IdentityFile /hidden/key\n RemoteCommand hidden argument\n",
            "Host direct\n ProxyCommand none\n",
            "Host *\n LocalForward 2222 hidden:22\n",
        ), "openssh").unwrap();
        assert_eq!(
            rows[0].warnings,
            [Gateway, IdentityFile, StartupCommand, OmittedFields]
        );
        assert_eq!(rows[1].warnings, [OmittedFields]);
        assert!(!serde_json::to_string(&rows).unwrap().contains("hidden"));
    }

    #[test]
    fn previews_exclude_credential_pairs_invalid_devices_and_deceptive_hosts() {
        for (format, data) in [
            ("openssh", "Host bad\n User alice:omitted"),
            ("openssh", "Host bad\n HostName lab\u{202e}.example"),
            ("mobaxterm", "bad= #109#0%host%22%alice:omitted"),
            ("mobaxterm", "bad= #109#8%/tmp/omitted%9600"),
            (
                "putty",
                r#"[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Lab]
"Protocol"="ssh"
"HostName"="lab.test"
"UserName"="alice:omitted""#,
            ),
        ] {
            assert!(preview(data, format).unwrap().is_empty());
        }
        assert!(preview("<sessions><session type='ssh' name='bad' host='host' username='alice:omitted'/></sessions>", "xml").is_err());
    }

    #[test]
    fn oversized_previews_fail_without_truncation() {
        let large = "Lab= #109#0%host%22%alice\n".repeat(MAX_SESSIONS + 1);
        assert!(preview(&large, "auto").is_err());
        let aliases = (0..=MAX_SESSIONS)
            .map(|i| format!("Host lab{i}\n"))
            .collect::<String>();
        assert!(preview(&aliases, "openssh").is_err());
    }

    #[test]
    fn backups_never_replace_or_reuse_local_credentials() {
        let mut original =
            SessionProfile::from(parse_session_line("A= #109#0%host%22%user").unwrap());
        original.id = "old".into();
        if let SessionKind::Ssh { vault_id, .. } = &mut original.session {
            *vault_id = Some("private-id".into());
        }
        let mut profiles = vec![original.clone()];
        let mut second = original.clone();
        second.name = "B".into();
        assert_eq!(
            merge(
                &mut profiles,
                vec![original.clone(), second.clone(), second]
            ),
            1
        );
        assert_eq!(profiles[0], original);
        assert_ne!(profiles[1].id, "old");
        assert!(!serde_json::to_string(&profiles[1])
            .unwrap()
            .contains("private-id"));
        let mut json = serde_json::to_value(original).unwrap();
        json["session"]["password"] = "injected".into();
        assert!(serde_json::from_value::<SessionProfile>(json).is_err());
    }

    #[test]
    fn backup_retains_route_without_credentials_or_automatic_retry() {
        let json = serde_json::json!({
            "id":"a","name":"Workstation","tags":[],"icon_nr":0,
            "session":{"type":"x11","host":"internal.test","username":"alice","port":22,
            "auth_kind":"vault","vault_id":"target-key"},
            "gateway":{"host":"gateway.test","username":"bob","port":2222,
            "auth_kind":"vault","vault_id":"jump-key"},"reconnect":true
        });
        let mut item: SessionProfile = serde_json::from_value(json.clone()).unwrap();
        strip_credentials(&mut item);
        let backup = serde_json::to_value(&item).unwrap();
        assert_eq!(backup["gateway"]["host"], "gateway.test");
        assert_eq!(backup["gateway"]["auth_kind"], "password");
        assert_eq!(backup["session"]["auth_kind"], "password");
        assert!(backup["gateway"]["vault_id"].is_null() && backup["session"]["vault_id"].is_null());
        assert!(backup.get("reconnect").is_none());
        let mut chain = json.clone();
        chain["gateway"] = serde_json::json!([
            json["gateway"],
            {"host":"inner.test","username":"bob","port":22,"auth_kind":"agent","vault_id":"inner-key"}
        ]);
        let mut multi: SessionProfile = serde_json::from_value(chain.clone()).unwrap();
        strip_credentials(&mut multi);
        let clean = serde_json::to_value(multi).unwrap();
        assert!(clean.get("reconnect").is_none());
        assert_eq!(clean["gateway"][0]["host"], "gateway.test");
        assert_eq!(clean["gateway"][1]["host"], "inner.test");
        for hop in clean["gateway"].as_array().unwrap() {
            assert!(hop["vault_id"].is_null());
            assert_eq!(hop["auth_kind"], "password");
        }
        chain["gateway"][1]["password"] = "forbidden".into();
        assert!(serde_json::from_value::<SessionProfile>(chain).is_err());
        let mut injected = json;
        injected["gateway"]["password"] = "forbidden".into();
        assert!(serde_json::from_value::<SessionProfile>(injected).is_err());
    }
}
