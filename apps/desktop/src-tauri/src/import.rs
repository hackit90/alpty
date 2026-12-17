//! Import only connection metadata. Never interpret remote commands, credentials,
//! proxy settings, key paths, includes, macros, or terminal configuration.
//! MobaXterm format reference: https://gist.github.com/Ruzgfpegk/ab597838e4abbe8de30d7224afd062ea
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

use crate::{SessionKind, SessionProfile};

mod putty;

pub const MAX_IMPORT_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportedSession {
    pub name: String,
    pub icon_nr: i32,
    pub folder: Option<String>,
    pub kind: ImportedSessionKind,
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
            },
            Telnet { host, port } => SessionKind::Telnet { host, port },
        };
        SessionProfile {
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
    match &mut profile.session {
        SessionKind::Sftp {
            auth_kind,
            vault_id,
            ..
        }
        | SessionKind::Ssh {
            vault_id,
            auth_kind,
            ..
        } => {
            if vault_id.take().is_some() || auth_kind == "vault" {
                *auth_kind = "password".into();
            }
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
    if content.len() > MAX_IMPORT_BYTES {
        return Err("Die Datei ist größer als 16 MiB.".into());
    }
    let content = content.trim_start_matches('\u{feff}');
    match format {
        "mobaxterm" => Ok(parse_mxtsessions(content)),
        "openssh" => Ok(parse_openssh(content)),
        "putty" => Ok(putty::parse(content)),
        "auto" if putty::looks_like_registry(content) => Ok(putty::parse(content)),
        "auto" => {
            // A MobaXterm.ini file can contain unrelated sensitive sections.
            if content
                .lines()
                .any(|s| s.trim_start().starts_with('[') || parse_session_line(s).is_some())
            {
                Ok(parse_mxtsessions(content))
            } else {
                Ok(parse_openssh(content))
            }
        }
        _ => Err("Unbekanntes Importformat.".into()),
    }
}

/// Supports .mxtsessions, the Bookmarks sections of MobaXterm.ini, and
/// individual .moba exports. Ignore all non-bookmark INI sections.
pub fn parse_mxtsessions(content: &str) -> Vec<ImportedSession> {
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
                folder = (!path.is_empty() && path.len() <= 1024).then_some(path);
                continue;
            }
        }
        if let Some(mut session) = parse_session_line(line) {
            session.folder.clone_from(&folder);
            sessions.push(session);
        }
    }
    sessions
}

fn field(text: &str) -> Option<&str> {
    let value = text.trim();
    (!value.is_empty() && !value.eq_ignore_ascii_case("<default>")).then_some(value)
}

fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 512
        && !host.starts_with('-')
        && !host.contains(['@', '/', '\\', '%', '?', '*', '!', '$', '"', '\''])
        && !host.contains(|c: char| c.is_control() || c.is_whitespace())
}

fn parse_session_line(line: &str) -> Option<ImportedSession> {
    let mut parts = line.split('#');
    let prefix = parts.next()?.trim();
    let name = prefix.split_once('=').map_or(prefix, |(n, _)| n).trim();
    if name.is_empty() || name.len() > 1024 {
        return None;
    }
    let icon_nr = parts.next()?.trim().parse::<i32>().ok()?;
    let mut fields = parts.next()?.trim().split('%');
    let code = fields.next()?;
    let host = field(fields.next()?)?.to_owned();
    if code != "8" && !valid_host(&host) {
        return None;
    }
    let number = fields.next().and_then(field);
    let port = |default| match number {
        Some(s) => s.parse::<u16>().ok().filter(|p| *p != 0),
        None => Some(default),
    };
    let username = fields.next().and_then(field).map(str::to_owned);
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
    Some(ImportedSession {
        name: name.into(),
        folder: None,
        icon_nr: if icon_nr > 0 { icon_nr } else { icon },
        kind,
    })
}

/// Parse literal OpenSSH aliases and global defaults, preserving first values.
/// Never follow Include files or execute Match/ProxyCommand directives.
fn parse_openssh<'a>(content: &'a str) -> Vec<ImportedSession> {
    #[derive(Default, Clone)]
    struct Options<'a> {
        hostname: Option<&'a str>,
        port: Option<&'a str>,
        user: Option<&'a str>,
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
                    if !options.contains_key(alias) {
                        aliases.push(alias);
                        options.insert(alias, defaults.clone());
                    }
                    current.push(alias);
                }
            }
            continue;
        }
        let value = args.trim_matches('"');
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

    aliases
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
            if !valid_host(&host) || port == 0 {
                return None;
            }
            Some(ImportedSession {
                name: alias.to_owned(),
                icon_nr: 109,
                folder: None,
                kind: ImportedSessionKind::Ssh {
                    host,
                    port,
                    username: opts.user.or(defaults.user).map(str::to_owned),
                },
            })
        })
        .collect()
}
#[cfg(test)]
mod tests {
    use super::*;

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
}
