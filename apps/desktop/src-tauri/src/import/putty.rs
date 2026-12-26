//! Read the connection fields of a PuTTY .reg export as inert text. No
//! Windows registry access, external commands, file paths or password fields.
use super::{
    valid_host, valid_serial, valid_user, ImportWarning, ImportedSession, ImportedSessionKind,
};

const SESSIONS: &str = r"HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\";

pub(super) fn looks_like_registry(content: &str) -> bool {
    let first = content.trim_start().lines().next().unwrap_or_default();
    first.starts_with("Windows Registry Editor")
        || first == "REGEDIT4"
        || content
            .lines()
            .any(|line| section_name(line.trim()).is_some())
}

fn section_name(header: &str) -> Option<String> {
    let path = header.strip_prefix('[')?.strip_suffix(']')?;
    if !path.get(..SESSIONS.len())?.eq_ignore_ascii_case(SESSIONS) {
        return None;
    }
    let encoded = &path[SESSIONS.len()..];
    if encoded.is_empty() || encoded.len() > 1024 || encoded.contains('\\') {
        return None;
    }
    let mut bytes = encoded.bytes();
    let mut decoded = Vec::new();
    while let Some(byte) = bytes.next() {
        decoded.push(if byte == b'%' {
            let hi = (bytes.next()? as char).to_digit(16)?;
            let lo = (bytes.next()? as char).to_digit(16)?;
            (hi * 16 + lo) as u8
        } else {
            byte
        });
    }
    let name = String::from_utf8(decoded).unwrap_or_else(|_| encoded.to_owned());
    if name.eq_ignore_ascii_case("Default Settings")
        || !super::valid_text(&name, 1024)
        || name.trim().is_empty()
    {
        return None;
    }
    Some(name)
}

fn quoted(value: &str) -> Option<String> {
    let text = value.strip_prefix('"')?.strip_suffix('"')?;
    if text.len() > 1024 || text.contains(char::is_control) {
        return None;
    }
    let mut decoded = String::new();
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        decoded.push(if c == '\\' { chars.next()? } else { c });
    }
    Some(decoded)
}

fn dword(value: &str) -> Option<u32> {
    let (key, hex) = value.split_once(':')?;
    if !key.eq_ignore_ascii_case("dword") || hex.len() > 8 {
        return None;
    }
    u32::from_str_radix(hex, 16).ok()
}

#[derive(Default)]
struct Record {
    name: String,
    protocol: Option<String>,
    host: Option<String>,
    user: Option<String>,
    port: Option<u32>,
    serial_line: Option<String>,
    speed: Option<u32>,
    warnings: Vec<ImportWarning>,
}

impl Record {
    fn apply(&mut self, line: &str) {
        let Some((key, value)) = line.split_once('=') else {
            return;
        };
        let value = value.trim();
        match key.trim().to_ascii_lowercase().as_str() {
            "\"protocol\"" => self.protocol = quoted(value).map(|s| s.to_ascii_lowercase()),
            "\"hostname\"" => self.host = quoted(value),
            "\"username\"" => self.user = quoted(value).filter(|s| !s.is_empty()),
            "\"portnumber\"" => self.port = Some(dword(value).unwrap_or_default()),
            "\"serialline\"" => self.serial_line = quoted(value),
            "\"serialspeed\"" => self.speed = Some(dword(value).unwrap_or_default()),
            r#""proxymethod""# if dword(value) != Some(0) => self.warn(ImportWarning::Proxy),
            r#""publickeyfile""# if value != r#""""# => self.warn(ImportWarning::IdentityFile),
            r#""remotecommand""# | r#""remotecommand2""# if value != r#""""# => {
                self.warn(ImportWarning::StartupCommand)
            }
            r#""portforwardings""# if value != r#""""# => self.warn(ImportWarning::OmittedFields),
            _ => {}
        }
    }

    fn warn(&mut self, warning: ImportWarning) {
        if !self.warnings.contains(&warning) {
            self.warnings.push(warning);
        }
    }

    fn into_session(self) -> Option<ImportedSession> {
        let protocol = self.protocol.as_deref()?;
        let (kind, icon_nr) = match protocol {
            "ssh" | "telnet" => {
                let raw = self.host?;
                let mut username = self.user;
                let host = match raw.split_once('@') {
                    Some((user, host)) if !user.is_empty() && !user.contains(':') => {
                        username.get_or_insert_with(|| user.to_owned());
                        host.to_owned()
                    }
                    _ => raw,
                };
                if !valid_host(&host) || username.as_deref().is_some_and(|u| !valid_user(u)) {
                    return None;
                }
                let port =
                    u16::try_from(self.port.unwrap_or(if protocol == "ssh" { 22 } else { 23 }))
                        .ok()?;
                if port == 0 {
                    return None;
                }
                if protocol == "ssh" {
                    (
                        ImportedSessionKind::Ssh {
                            host,
                            port,
                            username,
                        },
                        109,
                    )
                } else {
                    (ImportedSessionKind::Telnet { host, port }, 98)
                }
            }
            "serial" => {
                let port = self.serial_line.filter(|s| valid_serial(s))?;
                let baud_rate = self.speed.unwrap_or(9600);
                if !(300..=4_000_000).contains(&baud_rate) {
                    return None;
                }
                (ImportedSessionKind::Serial { port, baud_rate }, 131)
            }
            _ => return None,
        };
        Some(ImportedSession {
            name: self.name,
            folder: None,
            icon_nr,
            kind,
            warnings: self.warnings,
        })
    }
}

pub(super) fn parse(content: &str) -> Result<Vec<ImportedSession>, String> {
    let mut output = Vec::new();
    let mut current: Option<Record> = None;
    for line in content.lines().map(str::trim) {
        if line.starts_with('[') {
            if let Some(session) = current.take().and_then(Record::into_session) {
                output.push(session);
                if output.len() > super::MAX_SESSIONS {
                    return Err(super::too_many());
                }
            }
            current = section_name(line).map(|name| Record {
                name,
                ..Record::default()
            });
        } else if let Some(record) = &mut current {
            record.apply(line);
        }
    }
    if let Some(session) = current.and_then(Record::into_session) {
        output.push(session);
    }
    if output.len() > super::MAX_SESSIONS {
        return Err(super::too_many());
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_import_is_scoped_and_omits_private_settings() {
        let content = r#"Windows Registry Editor Version 5.00

[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Default%20Settings]
"HostName"="ignore"
"Protocol"="ssh"

[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Lab%20SSH]
"HostName"="server.example"
"Protocol"="ssh"
"PortNumber"=dword:000008ae
"UserName"="ACME\\admin"
"ProxyPassword"="hidden"
"ProxyMethod"=dword:00000002
"PublicKeyFile"="C:\\hidden.ppk"
"RemoteCommand"="hidden"

[HKEY_CURRENT_USER\Software\Other\Sessions\Ignore]
"HostName"="hidden"
"Protocol"="ssh"
"#;
        let sessions = crate::import::parse(content, "auto").unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].name, "Lab SSH");
        assert_eq!(
            sessions[0].warnings,
            [
                ImportWarning::Proxy,
                ImportWarning::IdentityFile,
                ImportWarning::StartupCommand
            ]
        );
        assert!(
            matches!(&sessions[0].kind, ImportedSessionKind::Ssh {host, port:2222, username} if host=="server.example" && username.as_deref()==Some(r"ACME\admin"))
        );
        assert!(!serde_json::to_string(&sessions).unwrap().contains("hidden"));
    }

    #[test]
    fn telnet_and_serial_are_recognized_unsupported_records_skipped() {
        let content = r#"[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Device]
"Protocol"="serial"
"SerialLine"="COM4"
"SerialSpeed"=dword:0001c200
[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Broken]
"HostName"="unsupported"
"Protocol"="raw"
[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Router]
"HostName"="lab.test"
"Protocol"="telnet""#;
        let sessions = crate::import::parse(content, "putty").unwrap();
        assert_eq!(sessions.len(), 2);
        assert!(
            matches!(&sessions[0].kind, ImportedSessionKind::Serial {port, baud_rate:115200} if port == "COM4")
        );
        assert!(matches!(
            &sessions[1].kind,
            ImportedSessionKind::Telnet { port: 23, .. }
        ));
    }
}
