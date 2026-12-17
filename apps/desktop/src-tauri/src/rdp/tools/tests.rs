use super::*;
use crate::rdp::{Input, Sessions};
use ironrdp::{
    cliprdr::CliprdrServer,
    core::decode,
    displaycontrol::{pdu::DisplayControlCapabilities, server::DisplayControlServer},
    dvc::DrdynvcServer,
    pdu::{mcs::SendDataRequest, x224::X224},
    svc::server_encode_svc_messages,
};
use ironrdp_acceptor::{Acceptor, AcceptorResult};
use ironrdp_tokio::{FramedWrite as _, TokioFramed};
use serde_json::Value;
use tokio::{net::TcpStream, sync::mpsc::UnboundedReceiver};
use tokio_rustls::server::TlsStream;

const REMOTE: &str = "🚞 Zürich\r\nLuzern";
const LOCAL: &str = "Neuchâtel\nBellinzona 🏔";

pub(in crate::rdp) fn attach(acceptor: &mut Acceptor) {
    acceptor.attach_static_channel(CliprdrServer::new(Box::<Clipboard>::default()));
    acceptor.attach_static_channel(DrdynvcServer::new().with_dynamic_channel(
        DisplayControlServer::new(DisplayControlCapabilities::single_monitor()),
    ));
}

// Drive both optional channels over the same TLS socket as the desktop. The
// server can only request the explicitly offered text once.
pub(in crate::rdp) async fn serve(
    stream: &mut TokioFramed<TlsStream<TcpStream>>,
    result: AcceptorResult,
) {
    let mut channels = result.static_channels.unwrap();
    let clipboard = channels.get_channel_id_by_type::<CliprdrServer>().unwrap();
    let display = channels.get_channel_id_by_type::<DrdynvcServer>().unwrap();
    let uid = result.user_channel_id;
    for channel_id in [clipboard, display] {
        let messages = channels
            .get_by_channel_id_mut(channel_id)
            .unwrap()
            .start()
            .unwrap();
        let frame = server_encode_svc_messages(messages, channel_id, uid).unwrap();
        stream.write_all(&frame).await.unwrap();
    }
    let mut announced = false;
    let mut retrieved = false;
    let mut saw_layout = false;
    let mut replies = 0;
    loop {
        let (_, frame) = stream.read_pdu().await.unwrap();
        let X224(data) = decode::<X224<SendDataRequest<'_>>>(&frame).unwrap();
        let channel = channels.get_by_channel_id_mut(data.channel_id).unwrap();
        let mut messages = channel.process(&data.user_data).unwrap();
        if data.channel_id == clipboard {
            let service = channel
                .channel_processor_downcast_mut::<CliprdrServer>()
                .unwrap();
            if service.is_ready() && !announced {
                announced = true;
                let clip = service.downcast_backend_mut::<Clipboard>().unwrap();
                // The initial handshake must not advertise any text.
                assert!(!clip.remote_text);
                clip.offer = Some((Zeroizing::new(REMOTE.into()), Instant::now() + LIFETIME));
                messages.extend(Vec::from(
                    service
                        .initiate_copy(&[ClipboardFormat::new(TEXT)])
                        .unwrap(),
                ));
            }
            let clip = service.downcast_backend_mut::<Clipboard>().unwrap();
            if let Some(answer) = clip.answer.take() {
                assert!(!answer.is_error());
                assert_eq!(clip.reply.take().unwrap().status, Status::Supplied);
                retrieved = true;
                messages.extend(Vec::from(service.submit_format_data(answer).unwrap()));
            }
            let clip = service.downcast_backend_mut::<Clipboard>().unwrap();
            if clip.remote_text && clip.read.is_none() {
                if let Some(reply) = clip.reply.take() {
                    if replies == 0 {
                        assert_eq!(reply.text.as_deref(), Some(LOCAL));
                    } else {
                        assert_eq!(reply.status, Status::Failed);
                        assert!(reply.text.is_none());
                    }
                    replies += 1;
                }
                if replies < 2 {
                    clip.read = Some((1, Instant::now() + READ_TIMEOUT));
                    messages.extend(Vec::from(service.initiate_paste(TEXT).unwrap()));
                }
            }
        } else {
            assert_eq!(data.channel_id, display);
            let service = channel
                .channel_processor_downcast_mut::<DrdynvcServer>()
                .unwrap();
            let id = service
                .get_channel_id_by_type::<DisplayControlServer>()
                .unwrap();
            if let Some(mut dvc) = service.dvc_by_id_mut::<DisplayControlServer>(id) {
                for layout in dvc.processor_mut().take_monitor_layouts() {
                    assert_eq!(layout.monitors().len(), 1);
                    let screen = &layout.monitors()[0];
                    assert_eq!(screen.dimensions(), (1920, 1080));
                    assert_eq!(screen.desktop_scale_factor(), Some(150));
                    saw_layout = true;
                }
            }
        }
        if !messages.is_empty() {
            stream
                .write_all(&server_encode_svc_messages(messages, data.channel_id, uid).unwrap())
                .await
                .unwrap();
        }
        if saw_layout && retrieved && replies == 2 {
            // The test client waits for this final offer before disconnecting.
            let service = channels
                .get_by_channel_id_mut(clipboard)
                .unwrap()
                .channel_processor_downcast_mut::<CliprdrServer>()
                .unwrap();
            stream
                .write_all(
                    &server_encode_svc_messages(
                        service
                            .initiate_copy(&[ClipboardFormat::new(TEXT)])
                            .unwrap()
                            .into(),
                        clipboard,
                        uid,
                    )
                    .unwrap(),
                )
                .await
                .unwrap();
            break;
        }
    }
}

pub(in crate::rdp) async fn observe(sessions: &Sessions, events: &mut UnboundedReceiver<Value>) {
    let mut resized = false;
    let mut reading = false;
    let mut received = false;
    let mut supplied = false;
    let mut epoch = String::new();
    while let Some(event) = events.recv().await {
        let send = |epoch: &str, action| {
            sessions.0.lock()["test"]
                .input
                .try_send(vec![Input::Tool {
                    epoch: epoch.to_owned(),
                    action,
                }])
                .unwrap()
        };
        match event["type"].as_str().unwrap() {
            "tools" => {
                epoch = event["epoch"].as_str().unwrap().to_owned();
                if event["resize"] == true && !resized {
                    send(
                        &epoch,
                        Action::Resize {
                            width: 1920,
                            height: 1080,
                            scale: Some(150),
                        },
                    );
                    resized = true;
                }
                if event["text"] == true && !reading {
                    send(&epoch, Action::Read { request: 7 });
                    reading = true;
                }
                if event["text"] == true && supplied {
                    assert!(resized && received);
                    return;
                }
            }
            "clipboard" if event["status"] == "received" => {
                assert_eq!(event["request"], 7);
                assert_eq!(event["text"], REMOTE.replace("\r\n", "\n"));
                received = true;
                send(&epoch, Action::Offer { text: LOCAL.into() });
            }
            "clipboard" if event["status"] == "supplied" => supplied = true,
            _ => panic!("Unexpected event {event}"),
        }
    }
    panic!("Tools event stream closed early")
}

#[test]
fn reject_invalid_or_oversized_text_and_dimensions() {
    for bytes in [
        vec![],
        vec![0xff, 0, 0],
        vec![0, 0, 1, 0, 0, 0],
        vec![1, 0xd8, 0, 0],
    ] {
        assert!(decode_text(&FormatDataResponse::new_data(bytes)).is_none());
    }
    assert!(decode_text(&FormatDataResponse::new_unicode_string(
        &"x".repeat(LIMIT + 1)
    ))
    .is_none());
    assert!(!Action::Offer {
        text: "x\0secret".into()
    }
    .valid());
    assert!(!Action::Offer {
        text: "é".repeat(LIMIT / 2 + 1)
    }
    .valid());
    assert!(Action::Offer {
        text: "a".repeat(LIMIT)
    }
    .valid());
    assert!(!Action::Resize {
        width: 1921,
        height: 1080,
        scale: None
    }
    .valid());
    assert!(!Action::Resize {
        width: 1920,
        height: 1080,
        scale: Some(900)
    }
    .valid());
    let mut clip = Clipboard::default();
    clip.on_format_data_response(FormatDataResponse::new_unicode_string(REMOTE));
    assert!(clip.reply.is_none());
    clip.read = Some((7, Instant::now() + READ_TIMEOUT));
    clip.clear();
    clip.on_format_data_response(FormatDataResponse::new_unicode_string(REMOTE));
    assert!(clip.reply.is_none());
    clip.offer = Some((
        Zeroizing::new(LOCAL.into()),
        Instant::now() - Duration::from_secs(1),
    ));
    clip.on_format_data_request(FormatDataRequest { format: TEXT });
    assert!(clip.answer.take().unwrap().is_error());
    assert_eq!(clip.reply.unwrap().status, Status::Expired);
}

#[test]
fn a_changed_clipboard_or_expired_read_cannot_deliver_stale_data() {
    let padded = FormatDataResponse::new_data(vec![b'a', 0, 0, 0, 0, 0]);
    assert_eq!(decode_text(&padded).as_deref(), Some("a"));
    let mut clip = Clipboard {
        read: Some((1, Instant::now() + READ_TIMEOUT)),
        ..Default::default()
    };
    clip.on_remote_copy(&[ClipboardFormat::new(TEXT)]);
    assert_eq!(clip.reply.take().unwrap().status, Status::Failed);
    clip.on_format_data_response(FormatDataResponse::new_unicode_string(REMOTE));
    assert!(clip.reply.is_none());
    assert!(!clip.discard_reply);
    clip.read = Some((2, Instant::now() - Duration::from_secs(1)));
    clip.on_format_data_response(FormatDataResponse::new_unicode_string(REMOTE));
    let timeout = clip.reply.take().unwrap();
    assert_eq!(timeout.status, Status::Timeout);
    assert_eq!(timeout.request, Some(2));
    assert!(timeout.text.is_none());
    clip.offer = Some((Zeroizing::new(LOCAL.into()), Instant::now() + LIFETIME));
    clip.on_format_data_request(FormatDataRequest {
        format: ClipboardFormatId::CF_TEXT,
    });
    assert!(clip.answer.take().unwrap().is_error());
    assert!(clip.offer.is_some());
    clip.on_format_list_response(false);
    assert_eq!(clip.reply.take().unwrap().status, Status::Rejected);
    assert!(clip.offer.is_none());
    assert!(!format!("{clip:?}").contains(LOCAL));
}
