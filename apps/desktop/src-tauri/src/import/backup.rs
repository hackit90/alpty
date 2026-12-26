//! Alpine Ty backups carry only portable profile metadata. The preview and
//! final selection cross the IPC boundary separately, so validate both.
use super::{
    strip_credentials, valid_host, valid_serial, valid_text, valid_user, MAX_IMPORT_BYTES,
};
use crate::{storage, ui_text, SessionKind, SessionProfile};
use std::path::Path;

pub(super) fn size_limit() -> String {
    ui_text(
        "The file exceeds 16 MiB.",
        "Die Datei ist größer als 16 MiB.",
    )
    .into()
}

fn valid_profile(profile: &mut SessionProfile) -> bool {
    // Source IDs, automatic retries and authentication choices must never
    // determine which credentials are used on the destination machine.
    profile.id.clear();
    strip_credentials(profile);
    if profile.name.trim().is_empty()
        || !valid_text(&profile.name, 1024)
        || profile.tags.iter().any(|tag| !valid_text(tag, 1024))
        || profile.folder.as_ref().is_some_and(|folder| {
            !valid_text(folder, 1024)
                || folder.split(['/', '\\']).filter(|s| !s.is_empty()).count() > 32
        })
        || profile.validate_route().is_err()
    {
        return false;
    }
    if let Some(route) = &mut profile.gateway {
        if route
            .iter_mut()
            .any(|hop| !valid_host(&hop.host) || !valid_user(&hop.username))
        {
            return false;
        }
    }
    use SessionKind::*;
    match &profile.session {
        Ssh {
            host,
            port,
            username,
            ..
        }
        | Sftp {
            host,
            port,
            username,
            ..
        }
        | X11 {
            host,
            port,
            username,
            ..
        } => *port != 0 && valid_host(host) && valid_user(username),
        Rdp {
            host,
            port,
            username,
            ..
        } => *port != 0 && valid_host(host) && username.as_deref().is_none_or(valid_user),
        Telnet { host, port } | Vnc { host, port } => *port != 0 && valid_host(host),
        Mosh { host, username } => valid_host(host) && valid_user(username),
        Serial {
            port,
            baud_rate,
            data_bits,
            stop_bits,
            parity,
            flow_control,
            ..
        } => {
            valid_serial(port)
                && (300..=4_000_000).contains(baud_rate)
                && (5..=8).contains(data_bits)
                && matches!(stop_bits.as_str(), "1" | "2")
                && matches!(parity.as_str(), "none" | "even" | "odd")
                && matches!(
                    flow_control.as_deref(),
                    None | Some("none" | "software" | "hardware")
                )
        }
        LocalShell => true,
    }
}

pub(crate) fn prepare_backup(items: &mut [SessionProfile]) -> Result<(), String> {
    if items.len() > super::MAX_SESSIONS {
        return Err(super::too_many());
    }
    for (index, profile) in items.iter_mut().enumerate() {
        if !valid_profile(profile) {
            let number = index + 1;
            return Err(format!(
                "{} {number}. {}",
                ui_text(
                    "Invalid session at position",
                    "Ungültige Sitzung an Position"
                ),
                ui_text(
                    "Check the name, address, username and connection settings.",
                    "Prüfe Namen, Adresse, Benutzernamen und Verbindungseinstellungen."
                )
            ));
        }
    }
    Ok(())
}

pub(crate) fn parse_backup(content: &str) -> Result<Vec<SessionProfile>, String> {
    if content.len() > MAX_IMPORT_BYTES {
        return Err(size_limit());
    }
    let mut items: Vec<SessionProfile> =
        serde_json::from_str(content.trim_start_matches('\u{feff}')).map_err(|e| {
            // Serde errors can include the rejected field or value.
            format!(
                "{} {}.",
                ui_text(
                    "Invalid Alpine Ty session file. Check line",
                    "Ungültige Alpine Ty-Sitzungsdatei. Prüfe Zeile"
                ),
                e.line()
            )
        })?;
    prepare_backup(&mut items)?;
    Ok(items)
}

pub(crate) fn export_data(mut profiles: Vec<SessionProfile>) -> Result<Vec<u8>, String> {
    prepare_backup(&mut profiles)?;
    let data = serde_json::to_vec_pretty(&profiles).map_err(|e| e.to_string())?;
    if data.len() > MAX_IMPORT_BYTES {
        return Err(size_limit());
    }
    Ok(data)
}

pub(crate) fn write_backup(app_dir: &Path, path: &Path, data: &[u8]) -> Result<(), String> {
    let invalid = ui_text(
        "Choose a new JSON file outside the app data folder.",
        "Wähle eine neue JSON-Datei außerhalb des App-Datenordners.",
    );
    let parent = path
        .parent()
        .ok_or(invalid)?
        .canonicalize()
        .map_err(|_| invalid)?;
    let app = app_dir.canonicalize().map_err(|_| invalid)?;
    if parent.starts_with(app)
        || !path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("json"))
    {
        return Err(invalid.into());
    }
    let destination = parent.join(path.file_name().ok_or(invalid)?);
    storage::atomic_create(&destination, data).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            ui_text(
                "This file already exists. Choose a new file name.",
                "Diese Datei existiert bereits. Wähle einen neuen Dateinamen.",
            )
            .into()
        } else {
            e.to_string()
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::fs;

    fn sample() -> Value {
        json!({
            "id":"omitted-id", "name":"Lab", "tags":["qa"], "folder":"Group/Lab", "icon_nr":109,
            "session":{"type":"ssh","host":"lab.example","port":22,"username":"alice","auth_kind":"agent"},
            "reconnect":true,
            "gateway":{"host":"jump.example","port":2222,"username":"bob","auth_kind":"vault","vault_id":"omitted-ref"}
        })
    }

    #[test]
    fn previews_and_exports_reset_automatic_authentication_and_ids_without_losing_routes() {
        let original = sample();
        let data = export_data(vec![serde_json::from_value(original.clone()).unwrap()]).unwrap();
        let text = String::from_utf8(data).unwrap();
        assert!(!text.contains("omitted-"));
        let exported = parse_backup(&text).unwrap();
        let preview = parse_backup(&json!([original]).to_string()).unwrap();
        assert_eq!(exported, preview);
        let clean = serde_json::to_value(&preview[0]).unwrap();
        assert_eq!(clean["session"]["auth_kind"], "password");
        assert_eq!(clean["gateway"]["host"], "jump.example");
        assert_eq!(clean["gateway"]["auth_kind"], "password");
        assert_eq!(clean["tags"], json!(["qa"]));
        assert!(clean.get("reconnect").is_none());
        assert_eq!(clean["id"], "");
    }

    #[test]
    fn oversized_session_json_cannot_bypass_the_preview_limit() {
        let rows = vec![sample(); super::super::MAX_SESSIONS + 1];
        let input = serde_json::to_string(&rows).unwrap();
        assert!(input.len() < MAX_IMPORT_BYTES);
        assert_eq!(parse_backup(&input).unwrap_err(), super::super::too_many());
    }

    #[test]
    fn invalid_backups_never_echo_data_or_return_a_partial_selection() {
        for (key, value) in [
            ("type", json!("omitted-protocol")),
            ("username", json!("alice:omitted-value")),
            ("port", json!(0)),
            ("host", json!("omitted.example:2222")),
            ("host", json!("omitted\u{202e}.example")),
            ("omitted-field", json!("omitted-value")),
        ] {
            let mut item = sample();
            item["session"][key] = value;
            item["gateway"] = Value::Null;
            let error = parse_backup(&json!([sample(), item]).to_string()).unwrap_err();
            assert!(!error.contains("omitted"));
        }
        let mut item = sample();
        item["gateway"]["username"] = "bob:omitted-value".into();
        assert!(parse_backup(&json!([item]).to_string()).is_err());
        let mut deep = sample();
        deep["folder"] = "lab/".repeat(33).into();
        assert!(parse_backup(&json!([deep]).to_string()).is_err());
    }

    #[test]
    fn export_is_exclusive_and_resolves_the_parent_before_writing() {
        let root = std::env::temp_dir().join(format!("alpty-export-{}", uuid::Uuid::new_v4()));
        let app = root.join("data");
        fs::create_dir_all(app.join("nested")).unwrap();
        let file = root.join("sessions.JSON");
        write_backup(&app, &file, b"original").unwrap();
        assert!(write_backup(&app, &file, b"replacement").is_err());
        assert_eq!(fs::read(file).unwrap(), b"original");
        assert!(write_backup(&app, &root.join("other.txt"), b"x").is_err());
        assert!(write_backup(&app, &app.join("nested/backup.json"), b"x").is_err());
        assert!(write_backup(&app, &root.join("data/../data/backup.json"), b"x").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&app, root.join("alias")).unwrap();
            assert!(write_backup(&app, &root.join("alias/backup.json"), b"x").is_err());
            assert!(!app.join("backup.json").exists());
        }
        fs::remove_dir_all(root).unwrap();
    }
}
