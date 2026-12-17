//! Small, attribute-only XML interchange format, independent of any vendor.
//! Only the six connection types in the setup dialog can become profiles.
use super::{
    valid_host, ImportPreview, ImportWarning, ImportedSession, ImportedSessionKind, PreviewOnlyKind,
};
use quick_xml::{
    events::{BytesStart, Event},
    Reader, XmlVersion,
};
use std::collections::BTreeMap;

const MAX_SESSIONS: usize = 4096;
const MAX_DEPTH: usize = 32;

pub(super) fn preview(content: &str) -> Result<Vec<ImportPreview>, String> {
    // Do not forward parser errors containing fragments of credentials.
    read(content).ok_or_else(|| crate::ui_text(
        "Invalid session XML. Use Sessions with Folder and Session elements. Check names, addresses, ports and limits.",
        "Ungültige Sitzungs-XML. Verwende Sessions mit Folder- und Session-Elementen. Prüfe Namen, Adressen, Ports und Grenzwerte.",
    ).to_string())
}

fn read(content: &str) -> Option<Vec<ImportPreview>> {
    let mut reader = Reader::from_str(content);
    reader.config_mut().enable_all_checks(true);
    reader.config_mut().expand_empty_elements = true;
    let mut rows = vec![];
    let mut path = String::new();
    let mut parents = vec![];
    let mut started = false;
    let mut finished = false;
    let mut session = false;
    let mut first = true;
    loop {
        match reader.read_event().ok()? {
            Event::Decl(decl) if first && decl.version().ok()? == "1.0" => {}
            Event::Comment(_) => {}
            Event::Text(text) if text.trim().is_empty() => {}
            Event::Start(tag) if !finished && !session => {
                let mut fields = attributes(&tag)?;
                match tag.name().0.to_ascii_lowercase().as_str() {
                    "sessions" if !started && fields.is_empty() => started = true,
                    "folder" if started && parents.len() < MAX_DEPTH && fields.len() == 1 => {
                        parents.push(path.len());
                        append_folder(&mut path, fields.remove("name")?.as_str())?;
                    }
                    "session" if started && rows.len() < MAX_SESSIONS => {
                        rows.push(row(fields, path.clone())?);
                        session = true;
                    }
                    _ => return None,
                }
            }
            // quick-xml checks opening and closing names including case.
            Event::End(_) if session => session = false,
            Event::End(_) if !parents.is_empty() => path.truncate(parents.pop()?),
            Event::End(_) if started && !finished => finished = true,
            Event::Eof if finished => return Some(rows),
            // No DTDs, processing instructions, entities, CDATA, nested session
            // elements or partial imports of malformed documents.
            _ => return None,
        }
        first = false;
    }
}

type Fields = BTreeMap<String, String>;

fn attributes(tag: &BytesStart<'_>) -> Option<Fields> {
    let mut fields = Fields::new();
    for attr in tag.attributes() {
        let attr = attr.ok()?;
        if fields.len() >= 32 || attr.value.len() > 4096 || attr.value.contains('<') {
            return None;
        }
        let key = attr.key.0;
        if key.len() > 64
            || !key.starts_with(|c: char| c.is_ascii_alphabetic())
            || !key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        {
            return None;
        }
        let key = key.to_ascii_lowercase();
        let key = match key.as_str() {
            "type" => "protocol",
            "hostname" => "host",
            "user" => "username",
            "baudrate" | "baud_rate" => "baud",
            "xmlns" => return None,
            _ => &key,
        };
        let value = attr.normalized_value(XmlVersion::Explicit1_0).ok()?;
        if value.contains(|c: char| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        }) || fields
            .insert(key.to_owned(), value.trim().to_owned())
            .is_some()
        {
            return None;
        }
    }
    Some(fields)
}

fn append_folder(path: &mut String, segment: &str) -> Option<()> {
    if matches!(segment, "" | "." | "..") || segment.contains(['/', '\\']) {
        return None;
    }
    if !path.is_empty() {
        path.push('/');
    }
    path.push_str(segment);
    (path.len() <= 1024).then_some(())
}

fn row(mut fields: Fields, mut path: String) -> Option<ImportPreview> {
    use ImportedSessionKind::*;
    let name = fields
        .remove("name")
        .filter(|v| !v.is_empty() && v.len() <= 1024)?;
    let protocol = fields
        .remove("protocol")
        .filter(|v| !v.is_empty())?
        .to_ascii_lowercase();
    if let Some(subfolder) = fields.remove("folder").filter(|v| !v.is_empty()) {
        for segment in subfolder.split(['/', '\\']) {
            append_folder(&mut path, segment)?;
        }
        if path.split('/').count() > MAX_DEPTH {
            return None;
        }
    }
    let folder = (!path.is_empty()).then_some(path);
    let (kind, icon_nr) = match protocol.as_str() {
        "serial" => {
            let port = fields.remove("port")?;
            let com = port
                .to_ascii_uppercase()
                .strip_prefix("COM")
                .is_some_and(|n| n.parse::<u16>().is_ok_and(|n| n > 0));
            if !com
                && !((port.starts_with("/dev/tty") || port.starts_with("/dev/cu."))
                    && port[5..]
                        .chars()
                        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_')))
            {
                return None;
            }
            let baud_rate = fields
                .remove("baud")
                .as_deref()
                .unwrap_or("9600")
                .parse()
                .ok()?;
            if !(300..=4_000_000).contains(&baud_rate) {
                return None;
            }
            (Serial { port, baud_rate }, 131)
        }
        "ssh" | "sftp" | "rdp" | "vnc" | "telnet" => {
            let host = fields.remove("host").filter(|v| valid_host(v))?;
            let port = match fields.remove("port") {
                Some(p) => p.parse::<u16>().ok().filter(|p| *p != 0)?,
                None => match protocol.as_str() {
                    "rdp" => 3389,
                    "vnc" => 5900,
                    "telnet" => 23,
                    _ => 22,
                },
            };
            let username = if matches!(protocol.as_str(), "ssh" | "sftp" | "rdp") {
                fields.remove("username").filter(|name| !name.is_empty())
            } else {
                None
            };
            if username.as_ref().is_some_and(|v| v.len() > 256) {
                return None;
            }
            match protocol.as_str() {
                "ssh" => (
                    Ssh {
                        host,
                        port,
                        username,
                    },
                    109,
                ),
                "sftp" => (
                    Sftp {
                        host,
                        port,
                        username,
                    },
                    140,
                ),
                "rdp" => (
                    Rdp {
                        host,
                        port,
                        username,
                    },
                    91,
                ),
                "vnc" => (Vnc { host, port }, 128),
                _ => (Telnet { host, port }, 98),
            }
        }
        _ => {
            return Some(ImportPreview::Unsupported {
                name,
                icon_nr: 0,
                folder,
                kind: PreviewOnlyKind::Unknown,
                warnings: ["unsupported_protocol"],
            })
        }
    };
    let mut warnings = Vec::new();
    for key in fields.keys() {
        let warning = match key.as_str() {
            "gateway" | "jumphost" | "proxyjump" => ImportWarning::Gateway,
            "proxy" | "proxycommand" => ImportWarning::Proxy,
            "tlstunnel" => ImportWarning::TlsTunnel,
            "command" | "startupcommand" => ImportWarning::StartupCommand,
            "identityfile" | "keyfile" => ImportWarning::IdentityFile,
            _ => ImportWarning::OmittedFields,
        };
        if !warnings.contains(&warning) {
            warnings.push(warning);
        }
    }
    Some(ImportPreview::Session(ImportedSession {
        name,
        folder,
        icon_nr,
        kind,
        warnings,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::{parse, preview as import_preview};

    #[test]
    fn folders_and_flat_aliases_keep_types_and_ports() {
        let s = r#"<?xml version="1.0" encoding="utf-8"?>
        <Sessions>
          <Folder name="Lab &amp; Demo">
            <Folder name="Racks">
              <Session Name="Build" Type="SSH" Hostname="build.test" user="alice" port="2222"/>
              <session name="Console" protocol="serial" port="COM4" baudRate="115200"></session>
            </Folder>
            <session name="Remote" protocol="rdp" host="pc.test" username="DOMAIN\user"/>
          </Folder>
          <session name="Viewer" protocol="VNC" host="::1"/>
          <session name="Test" protocol="Telnet" host="local.test"/>
          <session name="Transfer" protocol="SFTP" host="share.test" folder="Lab\Services"/>
        </Sessions>"#;
        let rows = parse(s, "auto").unwrap();
        assert_eq!(rows, parse(s, "xml").unwrap());
        assert_eq!(rows.len(), 6);
        assert!(rows.iter().all(|r| r.warnings.is_empty()));
        assert_eq!(rows[0].folder.as_deref(), Some("Lab & Demo/Racks"));
        assert_eq!(rows[2].folder.as_deref(), Some("Lab & Demo"));
        assert!(rows[3].folder.is_none());
        assert_eq!(rows[5].folder.as_deref(), Some("Lab/Services"));
        let json = serde_json::to_value(&rows).unwrap();
        for (i, (kind, port)) in [
            ("ssh", 2222),
            ("rdp", 3389),
            ("vnc", 5900),
            ("telnet", 23),
            ("sftp", 22),
        ]
        .into_iter()
        .enumerate()
        {
            let row = &json[if i == 0 { 0 } else { i + 1 }]["kind"];
            assert_eq!(row["type"], kind);
            assert_eq!(row["port"], port);
        }
        assert_eq!(json[0]["kind"]["username"], "alice");
        assert_eq!(json[1]["kind"]["port"], "COM4");
        assert_eq!(json[1]["kind"]["baud_rate"], 115200);
        assert_eq!(json[2]["kind"]["username"], r"DOMAIN\user");
    }

    #[test]
    fn warnings_never_contain_secrets_and_unsupported_protocols_are_preview_only() {
        let data = r#"<sessions>
          <Session name="demo" type="ssh" host="lab.test" Password="SECRET1"
            KeyFile="SECRET2" Gateway="SECRET3" Command="SECRET4" vault_id="SECRET5" reconnect="true"/>
          <Session name="unknown" type="other" host="SECRET6"/>
        </sessions>"#;
        let rows = import_preview(data, "auto").unwrap();
        let preview = serde_json::to_string(&rows).unwrap();
        assert!(!preview.contains("SECRET"));
        for warning in [
            "gateway",
            "identity_file",
            "startup_command",
            "omitted_fields",
            "unsupported_protocol",
        ] {
            assert!(preview.contains(warning));
        }
        let sessions = parse(data, "xml").unwrap();
        assert_eq!(sessions.len(), 1);
        let profile: crate::SessionProfile = sessions.into_iter().next().unwrap().into();
        assert!(profile.gateway.is_none() && profile.reconnect.is_none());
        assert!(!serde_json::to_string(&profile).unwrap().contains("SECRET"));
    }

    #[test]
    fn rejects_ambiguous_invalid_or_active_xml_without_partial_results() {
        for body in [
            r#"<!DOCTYPE sessions [<!ENTITY x SYSTEM "file:///invalid">]><sessions/>"#,
            r#"<?probe foo?><sessions/>"#,
            "<sessions/><sessions/>",
            "<sessions><folder name='Lab'></sessions>",
            "<sessions><session name='Test' host='test' type='ssh'/>",
            "<sessions><session name='Test' type='ssh' host='test'/><command/></sessions>",
            "<sessions><session name='Test' host='test' type='ssh'><password>SECRET</password></session></sessions>",
            "<sessions><session name='Test' hostname='test' host='other' type='ssh'/></sessions>",
            "<sessions><session name='Test' host='user@host' type='ssh'/></sessions>",
            "<sessions><session name='Test' host='test' type='ssh' port='0'/></sessions>",
            "<sessions><session name='Test' host='test' type='ssh' port='65536'/></sessions>",
            "<sessions><session name='Test' host='test' type='ssh' token='&custom;'/></sessions>",
            "<sessions><session name='Test' host='test' type='ssh' username='ab&#x202e;'/></sessions>",
            "<sessions><session name='Test' type='serial' port='/tmp/invalid'/></sessions>",
            "<sessions><session name='Test' type='serial' port='COM1' baud='123'/></sessions>",
            "<sessions><folder name='..'/></sessions>",
            "<sessions>&word;</sessions>",
            "<sessions><![CDATA[odd]]></sessions>",
            "<sessions><session name='SSH' type='ssh' host='host'/></sessions><",
        ] {
            let error=preview(body).expect_err(body);
            assert!(!error.contains("SECRET"));
        }
    }

    #[test]
    fn prevents_unbounded_folder_and_preview_growth() {
        let deep = format!(
            "<Sessions>{}{}</Sessions>",
            "<Folder name='group'>".repeat(MAX_DEPTH + 1),
            "</Folder>".repeat(MAX_DEPTH + 1)
        );
        assert!(preview(&deep).is_err());
        let many = format!(
            "<sessions>{}</sessions>",
            "<session name='a' type='ssh' host='host'/>".repeat(MAX_SESSIONS + 1)
        );
        assert!(preview(&many).is_err());
    }
}
