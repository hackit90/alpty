//! Macro definitions are data. This module has no terminal or process handles.
//! Nothing is recorded to disk until the user reviews and saves it.
use crate::{storage::atomic_create, ui_text, AppState};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Step {
    text: String,
    enter: bool,
    delay_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    wait_for: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Macro {
    id: Uuid,
    name: String,
    steps: Vec<Step>,
}

fn invalid() -> String {
    ui_text(
        "Invalid macro or size limit exceeded.",
        "Ungültiges Makro oder Größenlimit überschritten.",
    )
    .into()
}

fn conflict() -> String {
    ui_text("The macro changed or its name is taken. Refresh the list and check the name.",
            "Das Makro wurde geändert oder der Name ist vergeben. Aktualisiere die Liste und prüfe den Namen.").into()
}

pub(crate) fn valid_text(text: &str) -> bool {
    static HIDDEN: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]").expect("valid character classes")
    });
    !HIDDEN.is_match(text)
}

fn validate(items: &[Macro]) -> Result<(), String> {
    if items.len() > 256 {
        return Err(invalid());
    }
    let mut ids = std::collections::HashSet::new();
    let mut names = std::collections::HashSet::new();
    let mut total = 0;
    for item in items {
        if !ids.insert(item.id) || !names.insert(item.name.to_lowercase()) {
            return Err(conflict());
        }
        if item.name.is_empty()
            || item.name.trim() != item.name
            || item.name.chars().count() > 80
            || !valid_text(&item.name)
            || !(1..=256).contains(&item.steps.len())
        {
            return Err(invalid());
        }
        let mut bytes = 0;
        let mut delay = 0;
        let mut emits = false;
        let mut matches = 0;
        for step in &item.steps {
            let input = step.enter || !step.text.is_empty();
            if (!input && step.delay_ms == 0)
                || !valid_text(&step.text)
                || step.text.len() > 4096
                || step.delay_ms > 60000
            {
                return Err(invalid());
            }
            if let Some(needle) = &step.wait_for {
                matches += 1;
                if !input
                    || matches > 20
                    || needle.trim().is_empty()
                    || needle.len() > 128
                    || !valid_text(needle)
                {
                    return Err(invalid());
                }
                bytes += needle.len();
            }
            delay += step.delay_ms;
            bytes += step.text.len();
            emits |= input;
        }
        total += bytes;
        if !emits || delay > 600000 || bytes > 65536 || total > 4 * 1024 * 1024 {
            return Err(invalid());
        }
    }
    Ok(())
}

// Edits and deletions compare the previous value before replacing it. Imports
// can only append, and validation covers the full batch before publication.
fn change(
    items: &mut Vec<Macro>,
    previous: Option<Macro>,
    additions: Vec<Macro>,
) -> Result<Vec<Macro>, String> {
    let mut next = items.clone();
    if let Some(old) = previous {
        let index = next
            .iter()
            .position(|item| item == &old)
            .ok_or_else(conflict)?;
        match additions.as_slice() {
            [] => {
                next.remove(index);
            }
            [new] if new.id == old.id => next[index] = new.clone(),
            _ => return Err(invalid()),
        }
    } else {
        if additions.is_empty() {
            return Err(invalid());
        }
        next.extend(additions);
    }
    validate(&next)?;
    items.clone_from(&next);
    Ok(next)
}

#[tauri::command]
pub async fn macro_list(state: State<'_, AppState>) -> Result<Vec<Macro>, String> {
    let items = state.macros.list()?;
    validate(&items)?;
    Ok(items)
}

#[tauri::command]
pub async fn macro_commit(
    state: State<'_, AppState>,
    previous: Option<Macro>,
    additions: Vec<Macro>,
) -> Result<Vec<Macro>, String> {
    state
        .macros
        .try_update(|items| change(items, previous, additions))
}

#[derive(Serialize)]
struct Portable<'a> {
    name: &'a str,
    steps: &'a [Step],
}

fn export(items: &[Macro]) -> Result<Vec<u8>, String> {
    validate(items)?;
    if items.is_empty() {
        return Err(invalid());
    }
    let entries: Vec<_> = items
        .iter()
        .map(|m| Portable {
            name: &m.name,
            steps: &m.steps,
        })
        .collect();
    serde_json::to_vec_pretty(
        &serde_json::json!({"format":"alpine-ty/macros","version":1,"macros":entries}),
    )
    .map_err(|_| invalid())
}

#[tauri::command]
pub async fn macro_export(items: Vec<Macro>) -> Result<bool, String> {
    let content = export(&items)?;
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title(ui_text("Export macros", "Makros exportieren"))
        .add_filter("Alpine Ty", &["json"])
        .set_file_name("Alpine-Ty.macros.json")
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let path = file.path().to_owned();
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
    {
        return Err(ui_text("Choose a .json file.", "Wähle eine .json-Datei.").into());
    }
    tokio::task::spawn_blocking(move || atomic_create(&path, &content))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|err| {
            if err.kind() == std::io::ErrorKind::AlreadyExists {
                ui_text("Choose a new filename.", "Wähle einen neuen Dateinamen.").to_owned()
            } else {
                err.to_string()
            }
        })?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn example() -> Macro {
        Macro {
            id: Uuid::new_v4(),
            name: "Overview".into(),
            steps: vec![Step {
                text: "pwd".into(),
                enter: true,
                delay_ms: 500,
                wait_for: None,
            }],
        }
    }
    #[test]
    fn literal_output_check_roundtrip_and_limits() {
        let mut m = example();
        m.steps[0].wait_for = Some("ready".into());
        let json: serde_json::Value =
            serde_json::from_slice(&export(&[m.clone()]).unwrap()).unwrap();
        assert_eq!(json["macros"][0]["steps"][0]["waitFor"], "ready");
        for bad in ["", " ", "x\r", &"x".repeat(129)] {
            m.steps[0].wait_for = Some(bad.into());
            assert!(validate(&[m.clone()]).is_err());
        }
    }

    #[test]
    fn rejects_ambiguous_macros_and_unsafe_controls() {
        let mut m = example();
        assert!(validate(&[m.clone()]).is_ok());
        for text in [
            "pwd\r",
            "ls\n",
            "a\u{202e}b",
            "\u{1b}[A",
            "\t",
            "a\u{2028}b",
        ] {
            m.steps[0].text = text.into();
            assert!(validate(&[m.clone()]).is_err());
        }
        m.steps[0].text = "a".repeat(4097);
        assert!(validate(&[m.clone()]).is_err());
        m.steps[0].text.clear();
        m.steps[0].enter = false;
        assert!(validate(&[m.clone()]).is_err());
        m.steps[0].enter = true;
        m.steps[0].delay_ms = 60001;
        assert!(validate(&[m]).is_err());
    }
    #[test]
    fn atomic_batch_and_stale_edits() {
        let original = example();
        let mut items = vec![original.clone()];
        let mut update = original.clone();
        update.name = "Changed".into();
        let mut extra = example();
        extra.name = "New".into();
        assert!(change(&mut items, None, vec![extra, example()]).is_err());
        assert!(items == [original.clone()]);
        change(&mut items, Some(original.clone()), vec![update.clone()]).unwrap();
        assert!(change(&mut items, Some(original), vec![]).is_err());
        assert!(items == [update.clone()]);
        change(&mut items, Some(update), vec![]).unwrap();
        assert!(items.is_empty());
    }
    #[test]
    fn export_contains_no_session_or_local_id() {
        let json: serde_json::Value =
            serde_json::from_slice(&export(&[example()]).unwrap()).unwrap();
        assert_eq!(json["version"], 1);
        assert_eq!(
            json["macros"][0],
            serde_json::json!({"name":"Overview","steps":[{"text":"pwd","enter":true,"delayMs":500}]})
        );
    }
}
