//! End-to-end test with a private, ephemeral loopback RDP server. No network
//! outside localhost, persisted certificates, credentials or desktop needed.
use super::*;
use crate::vault::{Vault, VaultEntry, VaultSlot};
use ironrdp::{
    connector::DesktopSize,
    core::{decode, encode_vec},
    pdu::{
        bitmap::{BitmapData, BitmapUpdateData, Compression},
        fast_path::{
            EncryptionFlags, FastPathHeader, FastPathUpdatePdu, Fragmentation, UpdateCode,
        },
        geometry::InclusiveRectangle,
        input::{
            fast_path::{FastPathInput, FastPathInputEvent, KeyboardFlags},
            mouse::PointerFlags,
        },
        nego::SecurityProtocol,
        rdp::{capability_sets as caps, client_info::Credentials},
    },
};
use ironrdp_acceptor::{accept_begin, accept_credssp, accept_finalize, Acceptor, BeginResult};
use ironrdp_tokio::{FramedWrite as _, TokioFramed};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::ipc::InvokeResponseBody;
use tokio::{net::TcpListener, time::timeout};
use tokio_rustls::{
    rustls::{pki_types::PrivatePkcs8KeyDer, ServerConfig},
    TlsAcceptor,
};

const ID: &str = "test";
const USER: &str = "loopback-user";
const PASS: &str = "loopback-secret";

fn certificate() -> (TlsAcceptor, Vec<u8>, String) {
    let key = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
    let fingerprint = hex::encode_upper(Sha256::digest(key.cert.der().as_ref()));
    // The fixture uses the same provider as IronRDP, including on Windows.
    #[allow(deprecated)]
    let provider = tokio_rustls::rustls::crypto::ring::default_provider();
    let config = ServerConfig::builder_with_provider(provider.into())
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![key.cert.der().clone()],
            PrivatePkcs8KeyDer::from(key.signing_key.serialize_der()).into(),
        )
        .unwrap();
    (
        TlsAcceptor::from(Arc::new(config)),
        key.signing_key.public_key_raw().to_vec(),
        fingerprint,
    )
}

fn bitmap() -> Vec<u8> {
    let payload = encode_vec(&BitmapUpdateData {
        rectangles: vec![BitmapData {
            rectangle: InclusiveRectangle {
                left: 5,
                top: 3,
                right: 8,
                bottom: 3,
            },
            width: 4,
            height: 1,
            bits_per_pixel: 24,
            compression_flags: Compression::empty(),
            compressed_data_header: None,
            bitmap_data: &[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        }],
    })
    .unwrap();
    let update = encode_vec(&FastPathUpdatePdu {
        fragmentation: Fragmentation::Single,
        update_code: UpdateCode::Bitmap,
        compression_flags: None,
        compression_type: None,
        data: &payload,
    })
    .unwrap();
    let mut frame =
        encode_vec(&FastPathHeader::new(EncryptionFlags::empty(), update.len())).unwrap();
    frame.extend_from_slice(&update);
    frame
}

fn acceptor() -> Acceptor {
    let capabilities = vec![
        caps::CapabilitySet::General(caps::General {
            extra_flags: caps::GeneralExtraFlags::FASTPATH_OUTPUT_SUPPORTED,
            ..Default::default()
        }),
        caps::CapabilitySet::Bitmap(caps::Bitmap {
            pref_bits_per_pix: 32,
            desktop_width: 1024,
            desktop_height: 768,
            desktop_resize_flag: true,
            drawing_flags: caps::BitmapDrawingFlags::empty(),
        }),
        caps::CapabilitySet::Input(caps::Input {
            input_flags: caps::InputFlags::SCANCODES
                | caps::InputFlags::FASTPATH_INPUT
                | caps::InputFlags::UNICODE,
            keyboard_layout: 0,
            keyboard_type: None,
            keyboard_subtype: 0,
            keyboard_function_key: 12,
            keyboard_ime_filename: String::new(),
        }),
    ];
    Acceptor::new(
        SecurityProtocol::HYBRID,
        DesktopSize {
            width: 1024,
            height: 768,
        },
        capabilities,
        Some(Credentials {
            username: USER.into(),
            password: PASS.into(),
            domain: None,
        }),
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Scenario {
    Normal,
    Tools,
    ChangedDuringTrust,
    Reconnect,
    ChangedOnReconnect,
    LoginDeniedOnReconnect,
    VaultLockedOnReconnect,
    VaultRotatedOnReconnect,
    VaultWrongKind,
}

impl Scenario {
    fn reconnect(self) -> bool {
        matches!(
            self,
            Self::Reconnect
                | Self::ChangedOnReconnect
                | Self::LoginDeniedOnReconnect
                | Self::VaultLockedOnReconnect
                | Self::VaultRotatedOnReconnect
        )
    }
}

async fn serve(listener: TcpListener, tls: TlsAcceptor, public_key: Vec<u8>, scenario: Scenario) {
    for connection in 0..3 {
        let mut acceptor = acceptor();
        if scenario == Scenario::Tools {
            tools::tests::attach(&mut acceptor);
        }
        let (tcp, _) = listener.accept().await.unwrap();
        let BeginResult::ShouldUpgrade(tcp) = accept_begin(TokioFramed::new(tcp), &mut acceptor)
            .await
            .unwrap()
        else {
            panic!("Client must require TLS")
        };
        if connection == 0 {
            assert!(
                tls.accept(tcp).await.is_err(),
                "Unverified first connection must be rejected"
            );
            continue;
        }
        if scenario == Scenario::ChangedDuringTrust
            || (connection == 2 && scenario == Scenario::ChangedOnReconnect)
        {
            assert!(
                certificate().0.accept(tcp).await.is_err(),
                "Changed certificate must fail before CredSSP"
            );
            break;
        }
        let mut verified = tls.accept(tcp).await.unwrap();
        if (connection == 2 && scenario == Scenario::VaultLockedOnReconnect)
            || scenario == Scenario::VaultWrongKind
        {
            // The peer can complete TLS, but should receive no CredSSP data.
            use tokio::io::AsyncReadExt;
            assert!(!matches!(verified.read(&mut [0]).await, Ok(1)));
            break;
        }
        let mut stream = TokioFramed::new(verified);
        acceptor.mark_security_upgrade_as_done();
        assert!(acceptor.should_perform_credssp());
        let deny = connection == 2 && scenario == Scenario::LoginDeniedOnReconnect;
        if deny || (connection == 2 && scenario == Scenario::VaultRotatedOnReconnect) {
            acceptor.set_credential_list(vec![Credentials {
                username: USER.into(),
                password: "rotated".into(),
                domain: None,
            }]);
        }
        let login = accept_credssp(
            &mut stream,
            &mut acceptor,
            &mut transport::NoKdc,
            "rdp-client".into(),
            public_key.clone(),
            None,
        )
        .await;
        if deny {
            assert!(login.is_err());
            break;
        }
        login.unwrap();
        let (mut stream, result) = accept_finalize(stream, &mut acceptor).await.unwrap();
        assert_eq!(result.keyboard_layout, 0x0807);
        if scenario == Scenario::Tools {
            tools::tests::serve(&mut stream, result).await;
            // Keep serving through the client's final FormatListResponse.
            while stream.read_pdu().await.is_ok() {}
            break;
        }
        stream.write_all(&bitmap()).await.unwrap();
        let (_, payload) = stream.read_pdu().await.unwrap();
        let events = decode::<FastPathInput>(&payload).unwrap();
        use FastPathInputEvent::{KeyboardEvent, MouseEvent};
        let [MouseEvent(motion), MouseEvent(press), MouseEvent(wheel), KeyboardEvent(key, 0x4b), MouseEvent(release), KeyboardEvent(up, 0x4b)] =
            events.input_events()
        else {
            panic!("Expected pointer, wheel and extended keyboard events")
        };
        assert_eq!((motion.x_position, motion.y_position), (1023, 767));
        assert_eq!(press.flags, PointerFlags::DOWN | PointerFlags::LEFT_BUTTON);
        assert_eq!(wheel.number_of_wheel_rotation_units, -120);
        assert_eq!(release.flags, PointerFlags::LEFT_BUTTON);
        assert_eq!(*key, KeyboardFlags::EXTENDED);
        assert_eq!(*up, KeyboardFlags::EXTENDED | KeyboardFlags::RELEASE);
        if scenario.reconnect() && connection == 1 {
            continue;
        }
        stream.write_all(&bitmap()).await.unwrap();
        // Keep the server open until the client consumes both frames.
        let _ = stream.read_pdu().await;
        break;
    }
}

fn mock_client(
    sessions: &Sessions,
) -> (
    Client,
    mpsc::UnboundedReceiver<Value>,
    mpsc::UnboundedReceiver<Vec<u8>>,
) {
    let (events, rx_events) = mpsc::unbounded_channel();
    let (frames, rx_frames) = mpsc::unbounded_channel();
    let (input, rx_input) = mpsc::channel(4);
    let (revoke, rx_revoke) = mpsc::channel(1);
    let (ack, rx_ack) = mpsc::channel(1);
    let (cancel, _) = oneshot::channel();
    let token = Arc::new(());
    sessions.0.lock().insert(
        ID.into(),
        Handle {
            token: token.clone(),
            _cancel: cancel,
            trust: None,
            input,
            revoke,
            ack,
        },
    );
    let client = Client {
        sessions: Arc::downgrade(&sessions.0),
        id: ID.into(),
        token,
        events: Channel::new(move |body| {
            let InvokeResponseBody::Json(data) = body else {
                panic!("Invalid event")
            };
            let _ = events.send(serde_json::from_str(&data).unwrap());
            Ok(())
        }),
        frames: Channel::new(move |body| {
            let InvokeResponseBody::Raw(data) = body else {
                panic!("Expected binary image")
            };
            let _ = frames.send(data);
            Ok(())
        }),
        input: rx_input,
        revoke: rx_revoke,
        ack: rx_ack,
    };
    (client, rx_events, rx_frames)
}

fn vault_entry(kind: &str, secret: &str) -> VaultEntry {
    VaultEntry {
        id: "rdp".into(),
        label: "Loopback".into(),
        kind: kind.into(),
        username: None,
        secret: secret.into(),
        public_key: None,
    }
}

async fn loopback(scenario: Scenario) {
    let sessions = Sessions::default();
    let (mut client, mut events, mut frames) = mock_client(&sessions);
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let slot = Arc::new(VaultSlot::default());
    let vault_path = std::env::temp_dir().join(format!("alpty-rdp-{}.json", uuid::Uuid::new_v4()));
    let uses_vault = matches!(
        scenario,
        Scenario::VaultLockedOnReconnect
            | Scenario::VaultRotatedOnReconnect
            | Scenario::VaultWrongKind
    );
    if uses_vault {
        let mut vault = Vault::create(&vault_path, "loopback-only").unwrap();
        let kind = if scenario == Scenario::VaultWrongKind {
            "ssh_key"
        } else {
            "password"
        };
        vault.put(vault_entry(kind, PASS)).unwrap();
        *slot.lock() = Some(vault);
    }
    let endpoint = Endpoint {
        host: "127.0.0.1".into(),
        port: listener.local_addr().unwrap().port(),
        username: USER.into(),
        password: Zeroizing::new(if uses_vault {
            String::new()
        } else {
            PASS.into()
        }),
        vault: uses_vault.then(|| (slot.clone(), "rdp".into())),
        keyboard_layout: 0x0807,
        auto_reconnect: scenario.reconnect(),
        width: 1024,
        height: 768,
    };
    let (tls, public_key, fingerprint) = certificate();
    let server = serve(listener, tls, public_key, scenario);
    let observe = async {
        let prompt = events.recv().await.unwrap();
        assert_eq!(prompt["type"], "certificate");
        assert_eq!(prompt["fingerprint"], fingerprint);
        approve(&sessions, ID, &fingerprint).unwrap();
        assert!(approve(&sessions, ID, &fingerprint).is_err());
        if matches!(
            scenario,
            Scenario::ChangedDuringTrust | Scenario::VaultWrongKind
        ) {
            return;
        }
        for attempt in 0..=1 {
            if attempt == 1 {
                assert_eq!(
                    events.recv().await.unwrap(),
                    serde_json::json!({"type":"reconnecting","attempt":1,"seconds":2})
                );
                match scenario {
                    Scenario::VaultLockedOnReconnect => {
                        *slot.lock() = None;
                        return;
                    }
                    Scenario::VaultRotatedOnReconnect => {
                        slot.lock()
                            .as_mut()
                            .unwrap()
                            .put(vault_entry("password", "rotated"))
                            .unwrap();
                    }
                    Scenario::Reconnect => {}
                    _ => return,
                }
            }
            let ready = events.recv().await.unwrap();
            assert_eq!(
                ready,
                serde_json::json!({"type":"ready", "width":1024,"height":768})
            );
            if scenario == Scenario::Tools {
                tools::tests::observe(&sessions, &mut events).await;
                sessions.0.lock().remove(ID);
                break;
            }
            let data = frames.recv().await.unwrap();
            assert_eq!(
                data,
                [
                    5, 0, 3, 0, 4, 0, 1, 0, 3, 2, 1, 255, 6, 5, 4, 255, 9, 8, 7, 255, 12, 11, 10,
                    255
                ]
            );
            sessions.0.lock()[ID]
                .input
                .try_send(vec![
                    Input::Move { x: 1234, y: 900 },
                    Input::Button {
                        button: 0,
                        down: true,
                    },
                    Input::Wheel {
                        delta: -120,
                        horizontal: false,
                    },
                    Input::Key {
                        scancode: 0xe04b,
                        down: true,
                    },
                    Input::Release,
                ])
                .unwrap();
            if attempt == 0 && scenario.reconnect() {
                continue;
            }
            assert!(timeout(Duration::from_millis(100), frames.recv())
                .await
                .is_err());
            sessions.0.lock()[ID].ack.try_send(()).unwrap();
            assert_eq!(frames.recv().await.unwrap(), data);
            sessions.0.lock().remove(ID);
            break;
        }
    };
    let run = async {
        let failure = client.run(endpoint).await.unwrap_err();
        assert!(!failure.retryable, "{failure:?}");
        if scenario == Scenario::VaultLockedOnReconnect {
            assert_eq!(
                failure.message,
                ui_text("The vault is locked.", "Tresor ist gesperrt.")
            );
        }
        if scenario == Scenario::VaultWrongKind {
            assert_eq!(
                failure.message,
                ui_text(
                    "RDP vault password unavailable.",
                    "RDP-Tresorpasswort nicht verfügbar."
                )
            );
        }
        if !matches!(
            scenario,
            Scenario::Normal
                | Scenario::Reconnect
                | Scenario::Tools
                | Scenario::VaultRotatedOnReconnect
        ) {
            assert_ne!(failure.message, Failure::closed().message);
            assert!(sessions.0.lock().contains_key(ID));
        } else {
            assert_eq!(failure.message, Failure::closed().message);
        }
        drop(client);
    };
    timeout(Duration::from_secs(15), async {
        tokio::join!(Box::pin(server), Box::pin(run), Box::pin(observe));
    })
    .await
    .expect("RDP loopback timed out");
    assert!(sessions.0.lock().is_empty());
    if uses_vault {
        std::fs::remove_file(vault_path).unwrap();
    }
}

#[tokio::test]
async fn vault_lock_blocks_reconnect_before_credssp() {
    loopback(Scenario::VaultLockedOnReconnect).await;
}

#[tokio::test]
async fn vault_reconnect_uses_the_updated_password() {
    loopback(Scenario::VaultRotatedOnReconnect).await;
}

#[tokio::test]
async fn vault_key_entry_is_never_used_as_a_password() {
    loopback(Scenario::VaultWrongKind).await;
}

#[tokio::test]
async fn verifies_tls_authenticates_and_renders_through_tauri() {
    loopback(Scenario::Normal).await;
}

#[tokio::test]
async fn refuses_changed_certificate_before_nla() {
    loopback(Scenario::ChangedDuringTrust).await;
}

#[tokio::test]
async fn reconnects_with_original_tls_peer() {
    loopback(Scenario::Reconnect).await;
}

#[tokio::test]
async fn rejects_changed_tls_peer_on_reconnect() {
    loopback(Scenario::ChangedOnReconnect).await;
}

#[tokio::test]
async fn no_retries_after_denied_login() {
    loopback(Scenario::LoginDeniedOnReconnect).await;
}

#[test]
fn stale_task_cannot_remove_reused_session_id() {
    let sessions = Sessions::default();
    let (old, _, _) = mock_client(&sessions);
    let (new, _, _) = mock_client(&sessions);
    drop(old);
    assert!(sessions.0.lock().contains_key(ID));
    drop(new);
    assert!(sessions.0.lock().is_empty());
}

#[test]
fn input_limits() {
    assert!(valid_batch(&[Input::Key {
        scancode: 0xe04b,
        down: true
    }]));
    assert!(!valid_batch(&[Input::Key {
        scancode: 0xffff,
        down: true
    }]));
    assert!(!valid_batch(&[Input::Text {
        text: "x".repeat(65)
    }]));
    assert!(!valid_batch(
        &(0..65).map(|_| Input::Release).collect::<Vec<_>>()
    ));
}

#[tokio::test]
async fn clipboard_and_display_control_over_verified_nla() {
    loopback(Scenario::Tools).await;
}

#[tokio::test]
async fn revocation_bypasses_a_full_input_queue_and_waits_for_confirmation() {
    let sessions = Sessions::default();
    let (mut client, _, _) = mock_client(&sessions);
    for _ in 0..4 {
        dispatch(&sessions, ID, vec![Input::Release]).await.unwrap();
    }
    assert!(dispatch(&sessions, ID, vec![Input::Release]).await.is_err());
    let epoch = uuid::Uuid::new_v4().to_string();
    let request = || {
        vec![Input::Tool {
            epoch: epoch.clone(),
            action: tools::Action::Clear,
        }]
    };
    let mut pending = Box::pin(dispatch(&sessions, ID, request()));
    assert!(timeout(Duration::from_millis(10), &mut pending)
        .await
        .is_err());
    let (requested, ack) = client.revoke.try_recv().unwrap();
    assert_eq!(requested, epoch);
    assert_eq!(client.input.len(), 4);
    ack.send(()).unwrap();
    pending.await.unwrap();
    let mut pending = Box::pin(dispatch(&sessions, ID, request()));
    assert!(timeout(Duration::from_millis(10), &mut pending)
        .await
        .is_err());
    drop(client.revoke.try_recv().unwrap());
    assert!(pending.await.is_err());
}
