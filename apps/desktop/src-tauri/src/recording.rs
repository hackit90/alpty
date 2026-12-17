//! Output-only asciicast v2 export. The WebView supplies data only. The path
//! comes from the native save dialog and must refer to a new recording.

use std::{fs::OpenOptions, io::Write, path::Path};

use crate::ui_text;

const MAX_BYTES: usize = 64 * 1024 * 1024;

#[derive(serde::Deserialize)]
struct Header {
    version: u8,
    width: u16,
    height: u16,
}

fn validate(content: &str) -> Result<(), &'static str> {
    if content.len() > MAX_BYTES {
        return Err(ui_text(
            "The recording exceeds 64 MiB.",
            "Die Aufnahme ist grösser als 64 MiB.",
        ));
    }
    let mut lines = content.lines();
    let header: Header = serde_json::from_str(lines.next().unwrap_or_default())
        .map_err(|_| ui_text("Invalid recording header.", "Ungültiger Aufnahmeheader"))?;
    if header.version != 2 || header.width == 0 || header.height == 0 {
        return Err(ui_text(
            "Expected an Asciicast v2 file with valid terminal dimensions.",
            "Asciicast v2 mit gültiger Terminalgrösse erwartet.",
        ));
    }
    let mut last = 0.0;
    for line in lines {
        let (time, kind, _): (f64, char, String) = serde_json::from_str(line)
            .map_err(|_| ui_text("Invalid recording event.", "Ungültiges Aufnahmeereignis"))?;
        if !matches!(kind, 'o' | 'r' | 'm') || time < last {
            return Err(ui_text(
                "Recordings can contain only output, resizes and markers in chronological order.",
                "Nur Ausgabe, Grössenänderungen und Markierungen in zeitlicher Reihenfolge erlaubt.",
            ));
        }
        last = time;
    }
    Ok(())
}

fn save_new(path: &Path, content: &str) -> Result<(), String> {
    if path.extension().and_then(|s| s.to_str()) != Some("cast") {
        return Err(ui_text(
            "Use the .cast file extension.",
            "Bitte die Dateiendung .cast verwenden.",
        )
        .into());
    }
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            ui_text(
                "This file already exists. Choose another name.",
                "Die Datei existiert bereits. Bitte einen neuen Namen wählen.",
            )
            .to_string()
        } else {
            e.to_string()
        }
    })?;
    file.write_all(content.as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn recording_save(content: String) -> Result<bool, String> {
    let content = tokio::task::spawn_blocking(move || validate(&content).map(|_| content))
        .await
        .map_err(|e| e.to_string())??;
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title(ui_text(
            "Save terminal recording",
            "Terminalaufnahme speichern",
        ))
        .add_filter("Asciicast v2", &["cast"])
        .set_file_name("Alpine Ty.cast")
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let path = file.path().to_owned();
    tokio::task::spawn_blocking(move || save_new(&path, &content))
        .await
        .map_err(|e| e.to_string())??;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    const CAST: &str = "{\"version\":2,\"width\":80,\"height\":24}\n[0.1,\"o\",\"hello\\r\\n\"]\n";

    #[test]
    fn validate_output_only_cast() {
        assert!(validate(CAST).is_ok());
        assert!(validate(&CAST.replace("\"o\"", "\"i\"")).is_err());
        assert!(validate(&format!("{CAST}[0.01,\"o\",\"earlier\"]")).is_err());
        assert!(validate("[]").is_err());
    }

    #[test]
    fn refuses_overwrite_and_wrong_extension() {
        let path = std::env::temp_dir().join(format!("{}.cast", uuid::Uuid::new_v4()));
        assert!(save_new(&path.with_extension("rc"), CAST).is_err());
        save_new(&path, CAST).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let permissions = std::fs::metadata(&path).unwrap().permissions();
            assert_eq!(permissions.mode() & 0o777, 0o600);
        }
        assert!(save_new(&path, "").is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), CAST);
        std::fs::remove_file(path).unwrap();
    }
}
