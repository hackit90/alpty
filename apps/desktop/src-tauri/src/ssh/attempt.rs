//! Allocate an identity before the first network operation, including every
//! host-trust retry. A closed tab can cancel even between the two IPC calls.
use parking_lot::Mutex;
use std::{
    collections::HashMap,
    future::Future,
    time::{Duration, Instant},
};
use tauri::State;
use tokio::sync::oneshot;
use uuid::Uuid;

enum Phase {
    Reserved(Instant),
    Connecting(oneshot::Sender<()>),
}
#[derive(Default)]
pub struct Attempts(Mutex<HashMap<Uuid, Phase>>);

fn cancelled() -> String {
    crate::ui_text("SSH connection cancelled.", "SSH-Verbindung abgebrochen.").to_owned()
}
impl Attempts {
    pub(super) fn reserve(&self) -> Result<Uuid, String> {
        let mut all = self.0.lock();
        all.retain(|_, v| !matches!(v,Phase::Reserved(at) if at.elapsed()>Duration::from_secs(60)));
        if all.len() >= 256 {
            return Err(crate::ui_text(
                "Too many pending SSH connections.",
                "Zu viele ausstehende SSH-Verbindungen.",
            )
            .to_owned());
        }
        let ticket = Uuid::new_v4();
        all.insert(ticket, Phase::Reserved(Instant::now()));
        Ok(ticket)
    }
    pub(super) fn cancel(&self, ticket: Uuid) {
        if let Some(Phase::Connecting(notify)) = self.0.lock().remove(&ticket) {
            let _ = notify.send(());
        }
    }
    pub(super) async fn run<T>(
        &self,
        ticket: Uuid,
        login: impl Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        let (notify, stop) = oneshot::channel();
        {
            let mut all = self.0.lock();
            match all.get_mut(&ticket) {
                Some(entry @ Phase::Reserved(_)) => *entry = Phase::Connecting(notify),
                _ => return Err(cancelled()),
            }
        }
        struct Cleanup<'a>(&'a Attempts, Uuid);
        impl Drop for Cleanup<'_> {
            fn drop(&mut self) {
                self.0.cancel(self.1);
            }
        }
        let _cleanup = Cleanup(self, ticket);
        tokio::select! {
          biased;
          _=stop=>Err(cancelled()),
          result=login=>result,
        }
    }
}
#[tauri::command]
pub fn ssh_reserve(attempts: State<'_, Attempts>) -> Result<Uuid, String> {
    attempts.reserve()
}
#[tauri::command]
pub fn ssh_cancel_login(attempts: State<'_, Attempts>, ticket: Uuid) {
    attempts.cancel(ticket)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn cancelled_or_reused_attempt_never_starts_authentication() {
        let attempts = Attempts::default();
        let id = attempts.reserve().unwrap();
        attempts.cancel(id);
        assert!(attempts
            .run::<()>(id, async { panic!("cancelled login started") })
            .await
            .is_err());
        let id = attempts.reserve().unwrap();
        attempts.run(id, async { Ok(()) }).await.unwrap();
        assert!(attempts
            .run::<()>(id, async { panic!("replayed login") })
            .await
            .is_err());
        assert!(attempts.0.lock().is_empty());
    }
    #[tokio::test]
    async fn closing_during_a_delayed_hop_prevents_downstream_authentication() {
        let attempts = Attempts::default();
        let id = attempts.reserve().unwrap();
        let (started, wait) = oneshot::channel();
        let (release, proceed) = oneshot::channel();
        let login = attempts.run::<()>(id, async {
            let _ = started.send(());
            let _ = proceed.await;
            panic!("downstream authentication ran after cancellation")
        });
        let (result, ()) = tokio::join!(login, async {
            wait.await.unwrap();
            attempts.cancel(id);
            let _ = release.send(());
        });
        assert!(result.is_err());
        assert!(attempts.0.lock().is_empty());
    }
}
