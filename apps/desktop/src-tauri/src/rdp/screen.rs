//! Decode into one framebuffer. Coalesce damage while a frame is in transit
//! instead of queueing desktop-sized IPC messages behind a slow webview.
use super::{transport, ui_text, Client, Event, Failure, Input};
use ironrdp::{
    connector::{
        connection_activation::{ConnectionActivationFactory, ConnectionActivationState},
        ConnectionResult, DesktopSize,
    },
    core::WriteBuf,
    graphics::image_processing::PixelFormat,
    input::{Database, MouseButton, MousePosition, Operation, Scancode, WheelRotations},
    pdu::{
        geometry::{InclusiveRectangle as Rect, Rectangle as _},
        input::{
            fast_path::{FastPathInputEvent as Fast, KeyboardFlags},
            scan_code, unicode, InputEvent, InputEventPdu, ScanCodePdu, UnicodePdu,
        },
        rdp::{
            capability_sets::InputFlags, headers::ShareDataPdu,
            session_info::LogonErrorNotificationType as Logon,
        },
    },
    session::{
        image::DecodedImage, ActiveStage, ActiveStageBuilder, ActiveStageOutput as Output,
        DrawingOrdersConfig,
    },
};
use ironrdp_tokio::FramedWrite as _;
use std::time::Duration;
use tauri::ipc::Response;
use tokio::time::{sleep_until, timeout, Instant};
use transport::Stream;

pub(super) fn invalid_pdu() -> Failure {
    Failure::stop(ui_text(
        "Unsupported or invalid RDP data.",
        "Nicht unterstützte oder ungültige RDP-Daten.",
    ))
}

fn image(size: DesktopSize) -> Result<DecodedImage, Failure> {
    let DesktopSize { width, height } = size;
    if width == 0 || height == 0 || width > 4096 || height > 2160 {
        return Err(Failure::stop(ui_text(
            "Unsupported RDP desktop size (maximum 4096 × 2160).",
            "Nicht unterstützte RDP-Desktopgröße (maximal 4096 × 2160).",
        )));
    }
    Ok(DecodedImage::new(PixelFormat::RgbA32, width, height))
}

fn clipped(mut rect: Rect, image: &DecodedImage) -> Option<Rect> {
    rect.right = rect.right.min(image.width() - 1);
    rect.bottom = rect.bottom.min(image.height() - 1);
    (rect.left <= rect.right && rect.top <= rect.bottom).then_some(rect)
}

fn frame(image: &DecodedImage, rect: Rect) -> Vec<u8> {
    let width = rect.right - rect.left + 1;
    let height = rect.bottom - rect.top + 1;
    let row_len = usize::from(width) * 4;
    let mut data = Vec::with_capacity(8 + row_len * usize::from(height));
    for value in [rect.left, rect.top, width, height] {
        data.extend_from_slice(&value.to_le_bytes());
    }
    for y in rect.top..=rect.bottom {
        let start = usize::from(y) * image.stride() + usize::from(rect.left) * 4;
        data.extend_from_slice(&image.data()[start..start + row_len]);
    }
    // The fourth byte can be padding rather than alpha in RDP bitmaps.
    for alpha in data[11..].iter_mut().step_by(4) {
        *alpha = 255;
    }
    data
}

fn translate(db: &mut Database, events: Vec<Input>, image: &DecodedImage) -> Vec<Fast> {
    let mut out = Vec::with_capacity(events.len());
    for event in events {
        let op = match event {
            Input::Tool { .. } => continue,
            Input::Move { x, y } => Operation::MouseMove(MousePosition {
                x: x.min(image.width() - 1),
                y: y.min(image.height() - 1),
            }),
            Input::Button { button, down } => {
                let Some(button) = MouseButton::from_web_button(button) else {
                    continue;
                };
                if down {
                    Operation::MouseButtonPressed(button)
                } else {
                    Operation::MouseButtonReleased(button)
                }
            }
            Input::Wheel { delta, horizontal } => Operation::WheelRotations(WheelRotations {
                is_vertical: !horizontal,
                rotation_units: delta,
            }),
            Input::Key { scancode, down } => {
                let key = Scancode::from_u16(scancode);
                if down {
                    Operation::KeyPressed(key)
                } else {
                    Operation::KeyReleased(key)
                }
            }
            Input::Text { text } => {
                out.extend(db.apply(text.chars().flat_map(|ch| {
                    [
                        Operation::UnicodeKeyPressed(ch),
                        Operation::UnicodeKeyReleased(ch),
                    ]
                })));
                continue;
            }
            Input::Release => {
                out.extend(db.release_all());
                continue;
            }
        };
        out.extend(db.apply([op]));
    }
    out
}

// Older servers do not always advertise fast-path input support.
fn slow_event(event: Fast) -> Option<InputEvent> {
    match event {
        Fast::KeyboardEvent(key, code) => {
            let mut flags = scan_code::KeyboardFlags::empty();
            flags.set(
                scan_code::KeyboardFlags::EXTENDED,
                key.contains(KeyboardFlags::EXTENDED),
            );
            flags.set(
                scan_code::KeyboardFlags::EXTENDED_1,
                key.contains(KeyboardFlags::EXTENDED1),
            );
            flags.set(
                scan_code::KeyboardFlags::RELEASE,
                key.contains(KeyboardFlags::RELEASE),
            );
            Some(InputEvent::ScanCode(ScanCodePdu {
                flags,
                key_code: code.into(),
            }))
        }
        Fast::UnicodeKeyboardEvent(key, unicode_code) => {
            let mut flags = unicode::KeyboardFlags::empty();
            flags.set(
                unicode::KeyboardFlags::RELEASE,
                key.contains(KeyboardFlags::RELEASE),
            );
            Some(InputEvent::Unicode(UnicodePdu {
                flags,
                unicode_code,
            }))
        }
        Fast::MouseEvent(pdu) => Some(InputEvent::Mouse(pdu)),
        Fast::MouseEventEx(pdu) => Some(InputEvent::MouseX(pdu)),
        _ => None,
    }
}

fn input_frames(
    stage: &mut ActiveStage,
    image: &mut DecodedImage,
    flags: InputFlags,
    events: Vec<Fast>,
) -> Result<Vec<Output>, Failure> {
    if flags.intersects(InputFlags::FASTPATH_INPUT | InputFlags::FASTPATH_INPUT_2) {
        return stage
            .process_fastpath_input(image, &events)
            .map_err(|_| invalid_pdu());
    }
    let mut frames = Vec::new();
    for chunk in events.chunks(32) {
        let events = chunk.iter().cloned().filter_map(slow_event).collect();
        let mut data = WriteBuf::new();
        stage
            .encode_static(&mut data, ShareDataPdu::Input(InputEventPdu(events)))
            .map_err(|_| invalid_pdu())?;
        frames.push(Output::ResponseFrame(data.into_inner()));
    }
    Ok(frames)
}

async fn write(stream: &mut Stream, data: &[u8]) -> Result<(), Failure> {
    timeout(Duration::from_secs(15), stream.write_all(data))
        .await
        .map_err(|_| Failure::network())?
        .map_err(io_failure)
}

fn io_failure(error: std::io::Error) -> Failure {
    use std::io::ErrorKind::*;
    match error.kind() {
        UnexpectedEof | BrokenPipe | ConnectionAborted | ConnectionReset | TimedOut
        | NotConnected | NetworkDown | NetworkUnreachable | HostUnreachable => Failure::network(),
        _ => invalid_pdu(),
    }
}

struct Desktop {
    image: DecodedImage,
    flags: InputFlags,
    refresh: bool,
    suppress: bool,
}

impl Desktop {
    fn ready(&self, client: &Client) -> Result<(), Failure> {
        client
            .events
            .send(Event::Ready {
                width: self.image.width(),
                height: self.image.height(),
            })
            .map_err(|_| Failure::closed())
    }
}

// Windows may deactivate and renegotiate the desktop after logon or resize.
async fn reactivate(
    stream: &mut Stream,
    stage: &mut ActiveStage,
    factory: &ConnectionActivationFactory,
) -> Result<Desktop, Failure> {
    let mut activation = factory.create();
    let mut buf = WriteBuf::new();
    loop {
        ironrdp_tokio::single_sequence_step(stream, &mut activation, &mut buf)
            .await
            .map_err(|_| invalid_pdu())?;
        match activation.connection_activation_state() {
            ConnectionActivationState::Redirected { .. } => return Err(transport::redirection()),
            ConnectionActivationState::Finalized {
                desktop_size,
                share_id,
                input_flags,
                enable_server_pointer,
                pointer_software_rendering,
                static_channel_chunk_size,
                window_support_level,
                drawing_orders_color_depth,
                refresh_rect_support,
                suppress_output_support,
                ..
            } => {
                if !stage.reactivate(
                    activation.io_channel_id(),
                    activation.user_channel_id(),
                    share_id,
                    enable_server_pointer,
                    pointer_software_rendering,
                    static_channel_chunk_size,
                ) {
                    return Err(invalid_pdu());
                }
                stage.set_window_support_level(window_support_level);
                stage.set_drawing_orders(
                    drawing_orders_color_depth
                        .map(|color_depth| DrawingOrdersConfig { color_depth }),
                );
                return Ok(Desktop {
                    image: image(desktop_size)?,
                    flags: input_flags,
                    refresh: refresh_rect_support,
                    suppress: suppress_output_support,
                });
            }
            _ => {}
        }
    }
}

pub(super) async fn run(
    client: &mut Client,
    mut stream: Stream,
    connection: ConnectionResult,
) -> Result<(), Failure> {
    let mut desktop = Desktop {
        image: image(connection.desktop_size)?,
        flags: connection.input_flags,
        refresh: connection.refresh_rect_support,
        suppress: connection.suppress_output_support,
    };
    let mut stage = ActiveStageBuilder {
        static_channels: connection.static_channels,
        user_channel_id: connection.user_channel_id,
        io_channel_id: connection.io_channel_id,
        message_channel_id: connection.message_channel_id,
        share_id: connection.share_id,
        compression_type: connection.compression_type,
        enable_server_pointer: connection.enable_server_pointer,
        pointer_software_rendering: connection.pointer_software_rendering,
    }
    .build();
    stage.set_window_support_level(connection.window_support_level);
    stage.set_drawing_orders(
        connection
            .drawing_orders_color_depth
            .map(|color_depth| DrawingOrdersConfig { color_depth }),
    );
    let mut db = Database::new();
    let mut dirty: Option<Rect> = None;
    let mut pending = false;
    let mut next_frame = Instant::now();
    let mut tools = super::tools::Tools::default();
    desktop.ready(client)?;
    loop {
        // Process revocation before a prepared clipboard reply can leave the
        // client, including when a server packet won the select below.
        if let Ok(request) = client.revoke.try_recv() {
            tools.revoke(&mut stage, request);
        }
        if let Some(data) = tools.flush(&mut stage, client)? {
            write(&mut stream, &data).await?;
        }
        let deadline = tools.deadline(&mut stage);
        let outputs = tokio::select! {
            packet = stream.read_pdu() => {
                let (action, data) = packet.map_err(io_failure)?;
                stage.process(&mut desktop.image, action, &data, stream.last_read_at()).map_err(|_| invalid_pdu())?
            }
            request = client.revoke.recv() => {
                tools.revoke(&mut stage, request.ok_or_else(Failure::closed)?);
                continue;
            }
            input = client.input.recv() => {
                let mut input = input.ok_or_else(Failure::closed)?;
                if matches!(input.first(),Some(Input::Tool{..})) {
                    if let Some(Input::Tool { epoch, action }) = input.pop() {
                        if let Some(data) = tools.apply(&mut stage, client, &epoch, action)? {
                            write(&mut stream, &data).await?;
                        }
                    }
                    continue;
                }
                input.retain(|event| match event {
                    Input::Wheel { horizontal: true, .. } => desktop.flags.contains(InputFlags::TS_MOUSE_HWHEEL),
                    Input::Button { button: 3.., .. } => desktop.flags.contains(InputFlags::MOUSEX),
                    Input::Text { .. } => desktop.flags.contains(InputFlags::UNICODE),
                    _ => true,
                });
                let events = translate(&mut db, input, &desktop.image);
                input_frames(&mut stage, &mut desktop.image, desktop.flags, events)?
            }
            _ = sleep_until(deadline.unwrap_or(next_frame)), if deadline.is_some() => continue,
            ack = client.ack.recv(), if pending => {
                ack.ok_or_else(Failure::closed)?;
                pending = false;
                continue;
            }
            _ = sleep_until(next_frame), if !pending && dirty.is_some() => {
                if let Some(rect) = dirty.take() {
                    client.frames.send(Response::new(frame(&desktop.image, rect))).map_err(|_| Failure::closed())?;
                    pending = true;
                    next_frame = Instant::now() + Duration::from_millis(33);
                }
                continue;
            }
            _ = sleep_until(next_frame + Duration::from_secs(120)), if pending => {
                return Err(Failure::closed());
            }
        };
        for output in outputs {
            match output {
                Output::ResponseFrame(data) => write(&mut stream, &data).await?,
                Output::GraphicsUpdate(rect) => {
                    if let Some(rect) = clipped(rect, &desktop.image) {
                        dirty = Some(match dirty.take() {
                            Some(prev) => prev.union(&rect),
                            None => rect,
                        });
                    }
                }
                Output::DeactivateAll => {
                    desktop = timeout(
                        Duration::from_secs(30),
                        reactivate(&mut stream, &mut stage, &connection.activation_factory),
                    )
                    .await
                    .map_err(|_| Failure::network())??;
                    dirty = None;
                    if pending {
                        // The status and pixel channels are independent. An old
                        // frame must be drawn before the canvas is resized.
                        timeout(Duration::from_secs(30), client.ack.recv())
                            .await
                            .map_err(|_| Failure::closed())?
                            .ok_or_else(Failure::closed)?;
                        pending = false;
                    }
                    desktop.ready(client)?;
                }
                Output::LogonErrors(info)
                    if matches!(
                        info.error_type,
                        Logon::AccessDenied | Logon::NoPermission | Logon::NtStatus(_)
                    ) =>
                {
                    return Err(Failure::stop(ui_text(
                        "RDP sign-in denied.",
                        "RDP-Anmeldung verweigert.",
                    )));
                }
                Output::Terminate(_) => return Ok(()),
                Output::ServerRedirection(_) => return Err(transport::redirection()),
                _ => {}
            }
        }
        if stage.take_bitmap_recovery_request() {
            let frames = stage
                .request_full_redraw(
                    desktop.image.width(),
                    desktop.image.height(),
                    desktop.refresh,
                    desktop.suppress,
                )
                .map_err(|_| invalid_pdu())?;
            for data in frames {
                write(&mut stream, &data).await?;
            }
        }
    }
}
