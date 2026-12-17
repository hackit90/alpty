//! Manual, session-local clipboard and Display Control.
//! There is no OS clipboard bridge. Only explicit user text is ever advertised,
//! and a server request consumes the offer once. No files or images are served.
use super::{screen::invalid_pdu, Client, Event, Failure};
#[cfg(test)]
pub(super) mod tests;
use ironrdp::{
    cliprdr::{
        backend::CliprdrBackend,
        pdu::{
            ClipboardFormat, ClipboardFormatId, ClipboardGeneralCapabilityFlags as Flags,
            FileContentsRequest, FileContentsResponse, FormatDataRequest, FormatDataResponse,
            LockDataId, OwnedFormatDataResponse,
        },
        CliprdrClient,
    },
    connector::ClientConnector,
    displaycontrol::client::DisplayControlClient,
    dvc::DrdynvcClient,
    session::ActiveStage,
    svc::SvcProcessorMessages,
};
use serde::{Deserialize, Serialize};
use std::{fmt, time::Duration};
use tokio::time::Instant;
use zeroize::Zeroizing;

const TEXT: ClipboardFormatId = ClipboardFormatId::CF_UNICODETEXT;
const LIMIT: usize = 64 * 1024;
const LIFETIME: Duration = Duration::from_secs(60);
const READ_TIMEOUT: Duration = Duration::from_secs(15);

pub(super) fn attach(connector: &mut ClientConnector) {
    connector.attach_static_channel(CliprdrClient::new(Box::<Clipboard>::default()));
    connector.attach_static_channel(
        DrdynvcClient::new()
            .with_max_transport_message_size(64 * 1024)
            .with_dynamic_channel(DisplayControlClient::new(|_| Ok(Vec::new()))),
    );
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Action {
    Offer {
        text: String,
    },
    Read {
        request: u32,
    },
    Clear,
    Resize {
        width: u16,
        height: u16,
        scale: Option<u32>,
    },
}

impl Action {
    pub(super) fn valid(&self) -> bool {
        match self {
            Self::Offer { text } => !text.is_empty() && text.len() <= LIMIT && !text.contains('\0'),
            Self::Read { request } => *request != 0,
            Self::Clear => true,
            Self::Resize {
                width,
                height,
                scale,
            } => {
                (800..=4096).contains(width)
                    && width % 2 == 0
                    && (600..=2160).contains(height)
                    && scale.is_none_or(|n| (100..=500).contains(&n))
            }
        }
    }
}

#[derive(Serialize, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Expired,
    Rejected,
    Supplied,
    Received,
    Failed,
    Timeout,
    Unavailable,
    ResizeFailed,
}

struct Reply {
    status: Status,
    text: Option<String>,
    request: Option<u32>,
}

impl From<Status> for Reply {
    fn from(status: Status) -> Self {
        Self {
            status,
            text: None,
            request: None,
        }
    }
}

#[derive(Default)]
struct Clipboard {
    initialize: bool,
    remote_text: bool,
    offer: Option<(Zeroizing<String>, Instant)>,
    read: Option<(u32, Instant)>,
    // CLIPRDR replies have no correlation IDs. After cancelling a read,
    // consume the outstanding response before issuing any new read.
    discard_reply: bool,
    answer: Option<OwnedFormatDataResponse>,
    reply: Option<Reply>,
}

impl fmt::Debug for Clipboard {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ManualClipboard")
    }
}
ironrdp::core::impl_as_any!(Clipboard);

fn decode_text(response: &FormatDataResponse<'_>) -> Option<String> {
    let bytes = response.data();
    if response.is_error() || bytes.len() > 4 * LIMIT + 2 || bytes.len() % 2 != 0 {
        return None;
    }
    let payload = bytes.strip_suffix(&[0, 0])?;
    let words = payload
        .as_chunks::<2>()
        .0
        .iter()
        .copied()
        .map(u16::from_le_bytes);
    let value = char::decode_utf16(words)
        .collect::<Result<String, _>>()
        .ok()?;
    // Windows may pad a GlobalAlloc buffer after the terminator. Only
    // trailing nulls are padding. Never truncate an embedded second value.
    let value = value.trim_end_matches('\0');
    if value.contains('\0') {
        return None;
    }
    let text = value.replace("\r\n", "\n");
    (text.len() <= LIMIT).then_some(text)
}

impl Clipboard {
    fn expire(&mut self, now: Instant) {
        if self.offer.as_ref().is_some_and(|(_, end)| *end <= now) {
            self.offer = None;
            self.reply = Some(Status::Expired.into());
        }
        if self.read.is_some_and(|(_, end)| end <= now) {
            self.reply = Some(Reply {
                status: Status::Timeout,
                request: self.read.take().map(|r| r.0),
                text: None,
            });
            self.discard_reply = true;
        }
    }

    fn clear(&mut self) {
        self.offer = None;
        if self.answer.is_some() {
            self.answer = Some(OwnedFormatDataResponse::new_error());
        }
        self.discard_reply |= self.read.take().is_some();
        self.reply = None;
    }
}

impl CliprdrBackend for Clipboard {
    fn temporary_directory(&self) -> &str {
        ""
    }
    fn client_capabilities(&self) -> Flags {
        Flags::empty()
    }
    fn on_ready(&mut self) {}
    fn on_request_format_list(&mut self) {
        self.clear();
        self.remote_text = false;
        self.initialize = true;
    }
    fn on_format_list_response(&mut self, ok: bool) {
        if !ok && self.offer.take().is_some() {
            self.reply = Some(Status::Rejected.into());
        }
    }
    fn on_process_negotiated_capabilities(&mut self, _: Flags) {}
    fn on_remote_copy(&mut self, formats: &[ClipboardFormat]) {
        self.offer = None;
        if let Some((request, _)) = self.read.take() {
            self.discard_reply = true;
            self.reply = Some(Reply {
                status: Status::Failed,
                request: Some(request),
                text: None,
            });
        }
        self.remote_text = formats.iter().any(|format| format.id() == TEXT);
    }
    fn on_format_data_request(&mut self, request: FormatDataRequest) {
        self.expire(Instant::now());
        let offered = if request.format == TEXT {
            self.offer.take()
        } else {
            None
        };
        self.answer = Some(if let Some((text, _)) = offered {
            self.reply = Some(Status::Supplied.into());
            OwnedFormatDataResponse::new_unicode_string(&text)
        } else {
            OwnedFormatDataResponse::new_error()
        });
    }
    fn on_format_data_response(&mut self, response: FormatDataResponse<'_>) {
        self.expire(Instant::now());
        if std::mem::take(&mut self.discard_reply) {
            return;
        }
        let Some((request, _)) = self.read.take() else {
            return;
        };
        let text = decode_text(&response);
        self.reply = Some(Reply {
            status: if text.is_some() {
                Status::Received
            } else {
                Status::Failed
            },
            request: Some(request),
            text,
        });
    }
    fn on_file_contents_request(&mut self, _: FileContentsRequest) {}
    fn on_file_contents_response(&mut self, _: FileContentsResponse<'_>) {}
    fn on_lock(&mut self, _: LockDataId) {}
    fn on_unlock(&mut self, _: LockDataId) {}
}

#[derive(Default, PartialEq, Eq)]
struct Capabilities {
    clipboard: bool,
    text: bool,
    resize: bool,
    offered: bool,
    reading: bool,
}

pub(super) struct Tools {
    epoch: String,
    last: Capabilities,
}
impl Default for Tools {
    fn default() -> Self {
        Self {
            epoch: uuid::Uuid::new_v4().to_string(),
            last: Capabilities::default(),
        }
    }
}

fn backend(stage: &mut ActiveStage) -> Option<&mut Clipboard> {
    stage
        .get_svc_processor_mut::<CliprdrClient>()?
        .downcast_backend_mut::<Clipboard>()
}

fn encode(
    stage: &ActiveStage,
    messages: SvcProcessorMessages<CliprdrClient>,
) -> Result<Option<Vec<u8>>, Failure> {
    stage
        .process_svc_processor_messages(messages)
        .map(Some)
        .map_err(|_| invalid_pdu())
}

impl Tools {
    pub(super) fn revoke(&mut self, stage: &mut ActiveStage, (epoch, ack): super::Revoke) {
        if epoch == self.epoch {
            if let Some(clip) = backend(stage) {
                clip.clear();
            }
            // Invalidate every pending clipboard action from the old grant,
            // even when a queued offer has not reached the desktop task yet.
            self.epoch = uuid::Uuid::new_v4().to_string();
            self.last = Capabilities::default();
        }
        // A stale epoch is already revoked. It cannot affect a newer grant.
        let _ = ack.send(());
    }

    pub(super) fn deadline(&self, stage: &mut ActiveStage) -> Option<Instant> {
        let clip = backend(stage)?;
        clip.offer
            .as_ref()
            .map(|(_, end)| *end)
            .into_iter()
            .chain(clip.read.map(|(_, end)| end))
            .min()
    }

    fn notify(&self, client: &Client, reply: Reply) -> Result<(), Failure> {
        client
            .events
            .send(Event::Clipboard {
                epoch: self.epoch.clone(),
                status: reply.status,
                request: reply.request,
                text: reply.text,
            })
            .map_err(|_| Failure::closed())
    }

    pub(super) fn flush(
        &mut self,
        stage: &mut ActiveStage,
        client: &Client,
    ) -> Result<Option<Vec<u8>>, Failure> {
        let mut state = Capabilities {
            resize: stage.display_control_capabilities().is_some(),
            ..Default::default()
        };
        let mut messages = None;
        if let Some(channel) = stage.get_svc_processor_mut::<CliprdrClient>() {
            state.clipboard = channel.is_ready();
            let clip = channel
                .downcast_backend_mut::<Clipboard>()
                .ok_or_else(invalid_pdu)?;
            clip.expire(Instant::now());
            state.text = state.clipboard && clip.remote_text && !clip.discard_reply;
            state.offered = clip.offer.is_some();
            state.reading = clip.read.is_some();
            if let Some(reply) = clip.reply.take() {
                self.notify(client, reply)?;
            }
            if std::mem::take(&mut clip.initialize) {
                messages = Some(channel.initiate_copy(&[]).map_err(|_| invalid_pdu())?);
            } else if let Some(answer) = clip.answer.take() {
                if state.clipboard {
                    messages = Some(
                        channel
                            .submit_format_data(answer)
                            .map_err(|_| invalid_pdu())?,
                    );
                }
            }
        }
        if state != self.last {
            client
                .events
                .send(Event::Tools {
                    epoch: self.epoch.clone(),
                    clipboard: state.clipboard,
                    text: state.text,
                    resize: state.resize,
                    offered: state.offered,
                    reading: state.reading,
                })
                .map_err(|_| Failure::closed())?;
            self.last = state;
        }
        match messages {
            Some(m) => encode(stage, m),
            None => Ok(None),
        }
    }

    pub(super) fn apply(
        &self,
        stage: &mut ActiveStage,
        client: &Client,
        epoch: &str,
        action: Action,
    ) -> Result<Option<Vec<u8>>, Failure> {
        if epoch != self.epoch || !action.valid() {
            return Ok(None);
        }
        if let Action::Resize {
            width,
            height,
            scale,
        } = action
        {
            if let Some(Ok(data)) = stage.encode_resize(width.into(), height.into(), scale, None) {
                return Ok(Some(data));
            }
            self.notify(client, Status::ResizeFailed.into())?;
            return Ok(None);
        }
        let Some(channel) = stage
            .get_svc_processor_mut::<CliprdrClient>()
            .filter(|c| c.is_ready())
        else {
            self.notify(client, Status::Unavailable.into())?;
            return Ok(None);
        };
        let clip = channel
            .downcast_backend_mut::<Clipboard>()
            .ok_or_else(invalid_pdu)?;
        let messages = match action {
            Action::Clear => {
                clip.clear();
                return Ok(None);
            }
            Action::Offer { text } if clip.read.is_none() && clip.offer.is_none() => {
                let text = Zeroizing::new(text);
                let normalized = Zeroizing::new(
                    text.replace("\r\n", "\n")
                        .replace('\r', "\n")
                        .replace('\n', "\r\n"),
                );
                clip.offer = Some((normalized, Instant::now() + LIFETIME));
                clip.remote_text = false;
                channel.initiate_copy(&[ClipboardFormat::new(TEXT)])
            }
            Action::Read { request }
                if clip.remote_text && clip.read.is_none() && !clip.discard_reply =>
            {
                clip.read = Some((request, Instant::now() + READ_TIMEOUT));
                channel.initiate_paste(TEXT)
            }
            _ => {
                self.notify(client, Status::Unavailable.into())?;
                return Ok(None);
            }
        }
        .map_err(|_| invalid_pdu())?;
        encode(stage, messages)
    }
}
