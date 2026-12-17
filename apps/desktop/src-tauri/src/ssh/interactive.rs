//! Keyboard-interactive runs before an SSH session is published. Each SSH
//! connection gets its own IPC channel and each challenge a single-use ID.

use std::{collections::HashMap, time::Duration};

use anyhow::{bail, Context, Result};
use parking_lot::Mutex;
use russh::client::{KeyboardInteractiveAuthResponse as Response, Prompt};
use serde::Serialize;
use tauri::{ipc::Channel, State};
use tokio::{sync::oneshot, time::timeout};
use zeroize::Zeroizing;

use super::{AppState, Transport};

const ANSWER_TIMEOUT: Duration = Duration::from_secs(120);
const SERVER_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_ROUNDS: usize = 10;

#[derive(Serialize)]
pub(super) struct Field {
    prompt: String,
    echo: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Challenge {
    request_id: String,
    name: String,
    instructions: String,
    prompts: Vec<Field>,
}

type Answers = Zeroizing<Vec<String>>;

struct Pending {
    count: usize,
    tx: oneshot::Sender<Option<Answers>>,
}

#[derive(Default)]
pub(crate) struct Requests(Mutex<HashMap<String, Pending>>);

// Drop removes the capability on all paths, including a cancelled future,
// IPC failure, a timeout and an SSH transport error.
struct Registration<'a> {
    registry: &'a Requests,
    id: String,
}

impl Drop for Registration<'_> {
    fn drop(&mut self) {
        self.registry.0.lock().remove(&self.id);
    }
}

impl Requests {
    async fn ask(
        &self,
        channel: &Channel<Challenge>,
        name: String,
        instructions: String,
        prompts: Vec<Prompt>,
        wait: Duration,
    ) -> Result<Answers> {
        if prompts.is_empty() {
            return Ok(Zeroizing::new(Vec::new()));
        }
        if prompts.len() > 16
            || name.len() + instructions.len() > 16_384
            || prompts.iter().any(|p| p.prompt.len() > 4096)
        {
            bail!("SSH-Anmeldeabfrage ist zu groß.");
        }
        let (tx, rx) = oneshot::channel();
        let request = Registration {
            registry: self,
            id: uuid::Uuid::new_v4().to_string(),
        };
        self.0.lock().insert(
            request.id.clone(),
            Pending {
                count: prompts.len(),
                tx,
            },
        );
        channel.send(Challenge {
            request_id: request.id.clone(),
            name,
            instructions,
            prompts: prompts
                .into_iter()
                .map(|p| Field {
                    prompt: p.prompt,
                    echo: p.echo,
                })
                .collect(),
        })?;
        let response = timeout(wait, rx)
            .await
            .context("Zeitüberschreitung bei der SSH-Anmeldeabfrage.")?;
        response
            .ok()
            .flatten()
            .context("SSH-Anmeldung abgebrochen.")
    }

    pub(super) fn reply(&self, id: &str, answers: Option<Vec<String>>) -> Result<(), String> {
        let answers = answers.map(Zeroizing::new);
        let stale = "Diese Anmeldeabfrage ist nicht mehr aktiv.";
        let pending = self.0.lock().remove(id).ok_or(stale)?;
        if let Some(values) = &answers {
            if values.len() != pending.count || values.iter().any(|v| v.len() > 16_384) {
                return Err("Ungültige Antwort auf die SSH-Anmeldeabfrage.".into());
            }
        }
        pending.tx.send(answers).map_err(|_| stale.to_string())
    }
}

#[tauri::command]
pub async fn ssh_auth_reply(
    state: State<'_, AppState>,
    request_id: String,
    answers: Option<Vec<String>>,
) -> Result<(), String> {
    state.ssh_auth.reply(&request_id, answers)
}

pub(super) async fn authenticate(
    requests: &Requests,
    channel: &Channel<Challenge>,
    handle: &mut Transport,
    username: &str,
) -> Result<()> {
    let timed_out = "Der SSH-Server antwortet nicht auf die Anmeldung.";
    let mut response = timeout(
        SERVER_TIMEOUT,
        handle.authenticate_keyboard_interactive_start(username, None::<String>),
    )
    .await
    .context(timed_out)??;
    let mut rounds = 0;
    loop {
        match response {
            Response::Success => return Ok(()),
            Response::Failure { .. } => bail!("Interaktive SSH-Anmeldung abgelehnt."),
            Response::InfoRequest {
                name,
                instructions,
                prompts,
            } => {
                rounds += 1;
                if rounds > MAX_ROUNDS {
                    bail!("Zu viele SSH-Anmeldeabfragen.");
                }
                let mut answers = requests
                    .ask(channel, name, instructions, prompts, ANSWER_TIMEOUT)
                    .await?;
                // russh consumes Vec<String>. Transfer ownership directly, with
                // no second plaintext copy in application state or terminal I/O.
                let message =
                    handle.authenticate_keyboard_interactive_respond(std::mem::take(&mut *answers));
                response = timeout(SERVER_TIMEOUT, message)
                    .await
                    .context(timed_out)??;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn timed_out_prompt_is_removed() {
        let registry = Requests::default();
        let channel = Channel::new(|_| Ok(()));
        let prompts = vec![Prompt {
            prompt: "Token".into(),
            echo: false,
        }];
        let res = registry
            .ask(
                &channel,
                String::new(),
                String::new(),
                prompts,
                Duration::from_millis(5),
            )
            .await;
        assert!(res.unwrap_err().to_string().contains("Zeitüberschreitung"));
        assert!(registry.0.lock().is_empty());
    }
}
