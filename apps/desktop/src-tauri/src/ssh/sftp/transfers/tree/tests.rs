use super::*;

#[test]
fn folder_plan_rejects_paths_devices_and_excessive_growth() -> Result<()> {
    let mut plan = Plan::default();
    for name in [
        "",
        ".",
        "..",
        "dir/name",
        "dir\\name",
        "file:stream",
        "con.txt",
        "Lpt1",
        "bad\nname",
    ] {
        assert!(plan.push("sub", name, None).is_err(), "{name:?}");
    }
    assert!(plan.push(&"a/".repeat(MAX_DEPTH), "name", None).is_err());
    assert!(plan
        .push("root", &"a".repeat(MAX_PATH_BYTES), None)
        .is_err());
    plan.push("", "last", Some(MAX_BYTES))?;
    assert!(plan.push("", "excess", Some(1)).is_err());
    assert!(plan.push("", "overflow", Some(u64::MAX)).is_err());
    assert_eq!(plan.bytes, MAX_BYTES);
    for i in 1..MAX_ENTRIES {
        plan.push("", &i.to_string(), None)?;
    }
    assert!(plan.push("", "last", None).is_err());
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod openssh {
    use super::*;
    use std::os::unix::fs::symlink;
    use tauri::ipc::InvokeResponseBody;
    use tokio::{
        io::{AsyncRead, AsyncWrite},
        process::Child,
    };
    use uuid::Uuid;

    struct Fixture(PathBuf);
    impl Fixture {
        async fn new() -> Result<Fixture> {
            let dir = std::env::temp_dir().join(format!("alpty-folders-{}", Uuid::new_v4()));
            create_local_dir(&dir).await?;
            Ok(Self(fs::canonicalize(dir).await?))
        }
        fn server(&self) -> Result<(Child, impl AsyncRead + AsyncWrite + Unpin + Send + 'static)> {
            crate::ssh::sftp::test_server(&self.0, &[])
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn reporter(channel: &Channel<Progress>) -> Reporter<'_> {
        Reporter {
            verify: false,
            channel,
            last: None,
        }
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn linux_rejects_links_in_any_component_and_special_files() -> Result<()> {
        use rustix::fs::{mkfifoat, Mode, CWD};
        use std::os::unix::fs::PermissionsExt;
        let f = Fixture::new().await?;
        let real = f.0.join("original");
        let alias = f.0.join("alias");
        create_local_dir(&real).await?;
        symlink(&real, &alias)?;
        let source = real.join("source");
        let file = create_local_file(&source, false, true).await?;
        assert_eq!(file.metadata().await?.permissions().mode() & 0o077, 0);
        assert_eq!(fs::metadata(&real).await?.permissions().mode() & 0o077, 0);
        symlink(&source, real.join("link"))?;
        assert!(staging::identify(&real.join("link")).await.is_err());
        assert!(staging::identify(&alias.join("source")).await.is_err());
        assert!(open_local(&alias.join("source")).await.is_err());
        assert!(create_local_file(&alias.join("extra"), false, true)
            .await
            .is_err());
        assert!(create_local_dir(&alias.join("extra-dir")).await.is_err());
        assert!(publish(&alias.join("source"), &alias.join("published")).is_err());
        assert!(unlink(&alias.join("source"), false).await.is_err());
        assert!(source.exists());
        assert_eq!(std::fs::read_dir(&real)?.count(), 2);
        let fifo = real.join("fifo");
        mkfifoat(CWD, &fifo, Mode::RUSR | Mode::WUSR)?;
        assert!(staging::identify(&fifo).await.is_err());
        assert!(open_local(&fifo).await.is_err());
        Ok(())
    }

    #[tokio::test]
    async fn openssh_roundtrip_keeps_empty_folders_hidden_files_and_counters() -> Result<()> {
        let f = Fixture::new().await?;
        let local = f.0.join("source");
        let data: Vec<_> = (0..=255_u8).cycle().take(512_097).collect();
        fs::create_dir_all(local.join("sub/empty")).await?;
        fs::write(local.join(".env"), "test").await?;
        fs::write(local.join("sub/zero"), "").await?;
        fs::write(local.join("sub/Grüße.txt"), &data).await?;
        let (server, pipe) = f.server()?;
        let sftp = SftpSession::new(pipe).await?;
        let (events, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let channel = Channel::new(move |event| {
            if let InvokeResponseBody::Json(body) = event {
                events
                    .send(serde_json::from_str::<serde_json::Value>(&body).unwrap())
                    .unwrap();
            }
            Ok(())
        });
        let mut progress = reporter(&channel);
        progress.verify = true;
        let (_tx, mut cancel) = oneshot::channel();
        let plan = scan_local(&local, &mut progress).await?;
        assert_eq!(plan.entries.len(), 5);
        assert_eq!(plan.bytes, data.len() as u64 + 4);
        let tree = Tree {
            local: &local,
            remote: "uploaded",
            sftp: &sftp,
            plan: &plan,
        };
        assert_eq!(tree.upload(&mut progress, &mut cancel).await?, plan.bytes);
        assert!(tree.upload(&mut progress, &mut cancel).await.is_err());
        assert_eq!(fs::read(f.0.join("uploaded/sub/Grüße.txt")).await?, data);
        let (_list, pipes) = f.server()?;
        let raw = RawSftpSession::new(pipes);
        raw.init().await?;
        let remote = scan_remote(&raw, "uploaded", &mut progress).await?;
        assert_eq!(remote.bytes, plan.bytes);
        assert_eq!(remote.entries.len(), 5);
        let dest = f.0.join("saved");
        let download = Tree {
            local: &dest,
            remote: "uploaded",
            sftp: &sftp,
            plan: &remote,
        };
        assert_eq!(
            download.download(&mut progress, &mut cancel).await?,
            plan.bytes
        );
        assert!(dest.join("sub/empty").is_dir());
        assert_eq!(fs::read(dest.join("sub/Grüße.txt")).await?, data);
        assert_eq!(fs::read(dest.join(".env")).await?, b"test");
        assert_eq!(fs::read(dest.join("sub/zero")).await?, b"");
        let mut last = rx.try_recv()?;
        while let Ok(value) = rx.try_recv() {
            last = value;
        }
        assert_eq!(last["tree"]["items"], 5);
        assert_eq!(last["tree"]["count"], 5);
        assert_eq!(last["bytes"], data.len() + 4);
        drop(server);
        Ok(())
    }

    #[tokio::test]
    async fn links_are_refused_including_after_a_successful_scan() -> Result<()> {
        let f = Fixture::new().await?;
        let local = f.0.join("source");
        fs::create_dir_all(local.join("sub")).await?;
        fs::write(f.0.join("outside"), "outside").await?;
        fs::write(local.join("sub/file"), "inside!").await?;
        let (_server, pipe) = f.server()?;
        let sftp = SftpSession::new(pipe).await?;
        let (_reader, scanpipe) = f.server()?;
        let raw = RawSftpSession::new(scanpipe);
        raw.init().await?;
        let events = Channel::new(|_| Ok(()));
        let mut progress = reporter(&events);
        let plan = scan_local(&local, &mut progress).await?;
        fs::remove_file(local.join("sub/file")).await?;
        symlink("../../outside", local.join("sub/file"))?;
        assert!(scan_local(&local, &mut progress).await.is_err());
        assert!(scan_remote(&raw, "source", &mut progress).await.is_err());
        let (_tx, mut cancel) = oneshot::channel();
        let tree = Tree {
            local: &local,
            remote: "uploaded",
            sftp: &sftp,
            plan: &plan,
        };
        assert!(tree.upload(&mut progress, &mut cancel).await.is_err());
        assert!(!f.0.join("uploaded/sub/file").exists());
        let dest = f.0.join("saved");
        let tree = Tree {
            local: &dest,
            remote: "source",
            sftp: &sftp,
            plan: &plan,
        };
        assert!(tree.download(&mut progress, &mut cancel).await.is_err());
        assert!(!dest.exists());
        assert_eq!(std::fs::read_dir(&f.0)?.count(), 3);
        assert_eq!(fs::read(f.0.join("outside")).await?, b"outside");
        Ok(())
    }

    #[tokio::test]
    async fn competing_local_destination_remains_intact_and_download_cleans_staging() -> Result<()>
    {
        let f = Fixture::new().await?;
        let source = f.0.join("source");
        create_local_dir(&source).await?;
        fs::write(source.join("a"), b"abc").await?;
        let (_server, pipe) = f.server()?;
        let sftp = SftpSession::new(pipe).await?;
        let dest = f.0.join("saved");
        let competing = dest.clone();
        let events = Channel::new(move |_| {
            if !competing.exists() {
                std::fs::create_dir(&competing).unwrap();
            }
            Ok(())
        });
        let mut progress = reporter(&events);
        let mut plan = Plan::default();
        plan.push("", "a", Some(3))?;
        let (_tx, mut cancel) = oneshot::channel();
        let copy = Tree {
            local: &dest,
            remote: "source",
            sftp: &sftp,
            plan: &plan,
        };
        assert!(copy.download(&mut progress, &mut cancel).await.is_err());
        assert!(dest.is_dir());
        assert_eq!(std::fs::read_dir(&dest)?.count(), 0);
        assert_eq!(std::fs::read_dir(&f.0)?.count(), 2);
        Ok(())
    }

    #[tokio::test]
    async fn mid_transfer_conflict_keeps_competing_file_and_completed_siblings() -> Result<()> {
        let f = Fixture::new().await?;
        let local = f.0.join("source");
        create_local_dir(&local).await?;
        let (_server, pipe) = f.server()?;
        let sftp = SftpSession::new(pipe).await?;
        let mut plan = Plan::default();
        for name in ["first", "competing"] {
            plan.push("", name, Some(4))?;
            fs::write(local.join(name), "ours").await?;
        }
        let other = f.0.join("remote/competing");
        let competing = other.clone();
        let events = Channel::new(move |_| {
            if !competing.exists() {
                std::fs::write(&competing, b"other writer").unwrap();
            }
            Ok(())
        });
        let copy = Tree {
            local: &local,
            remote: "remote",
            sftp: &sftp,
            plan: &plan,
        };
        let (_tx, mut cancel) = oneshot::channel();
        assert!(copy
            .upload(&mut reporter(&events), &mut cancel)
            .await
            .is_err());
        assert_eq!(fs::read(&other).await?, b"other writer");
        assert_eq!(fs::read(other.with_file_name("first")).await?, b"ours");
        assert_eq!(std::fs::read_dir(f.0.join("remote"))?.count(), 2);
        Ok(())
    }

    #[tokio::test]
    async fn a_replaced_child_survives_a_late_upload_or_download_failure() -> Result<()> {
        let f = Fixture::new().await?;
        let source = f.0.join("source");
        create_local_dir(&source).await?;
        fs::write(source.join("file"), "ours").await?;
        let (_server, pipe) = f.server()?;
        let sftp = SftpSession::new(pipe).await?;
        let mut plan = Plan::default();
        plan.push("", "file", Some(4))?;
        let (_tx, mut cancel) = oneshot::channel();
        for upload in [true, false] {
            let base = f.0.clone();
            let swapped = std::sync::Arc::new(parking_lot::Mutex::new(None));
            let marker = swapped.clone();
            // A competing writer atomically replaces our completed child
            // before an IPC error causes the transfer to abort.
            let events = Channel::new(move |body| {
                if let InvokeResponseBody::Json(data) = body {
                    let p = serde_json::from_str::<serde_json::Value>(&data).unwrap();
                    if p["tree"]["items"] == 1 {
                        let root = if upload {
                            base.join("uploaded")
                        } else {
                            std::fs::read_dir(&base)
                                .unwrap()
                                .map(|e| e.unwrap().path())
                                .find(|p| p.extension().is_some_and(|x| x == "part"))
                                .unwrap()
                        };
                        let target = root.join("file");
                        assert_eq!(std::fs::read(&target).unwrap(), b"ours");
                        let temp = base.join("competitor");
                        std::fs::write(&temp, "theirs").unwrap();
                        std::fs::rename(&temp, &target).unwrap();
                        *marker.lock() = Some(target);
                        return Err(io::Error::other("IPC closed").into());
                    }
                }
                Ok(())
            });
            let dest = f.0.join("dest");
            let task = Tree {
                local: if upload { &source } else { &dest },
                remote: if upload { "uploaded" } else { "source" },
                sftp: &sftp,
                plan: &plan,
            };
            let error = if upload {
                task.upload(&mut reporter(&events), &mut cancel)
                    .await
                    .unwrap_err()
            } else {
                task.download(&mut reporter(&events), &mut cancel)
                    .await
                    .unwrap_err()
            };
            let target = swapped.lock().take().expect("replacement happened");
            assert!(error.to_string().contains(
                target
                    .parent()
                    .unwrap()
                    .file_name()
                    .unwrap()
                    .to_str()
                    .unwrap()
            ));
            assert_eq!(fs::read(target).await?, b"theirs");
        }
        Ok(())
    }

    #[tokio::test]
    async fn a_replaced_staging_root_is_never_removed() -> Result<()> {
        let f = Fixture::new().await?;
        let stage = Staging::new(&f.0.join("target")).await?;
        fs::rename(&stage.root, f.0.join("original")).await?;
        create_local_dir(&stage.root).await?;
        assert!(stage.cleanup().await.is_err());
        assert!(stage.root.is_dir());
        Ok(())
    }

    #[tokio::test]
    async fn cancellation_keeps_competing_entry_and_cleans_private_staging() -> Result<()> {
        let f = Fixture::new().await?;
        let local = f.0.join("source");
        create_local_dir(&local).await?;
        let (_server, pipe) = f.server()?;
        let sftp = SftpSession::new(pipe).await?;
        let mut plan = Plan::default();
        plan.push("", "ours", Some(4))?;
        fs::write(local.join("ours"), "ours").await?;
        let other = f.0.join("remote/other");
        let competing = other.clone();
        let (tx, mut cancel) = oneshot::channel();
        let sender = parking_lot::Mutex::new(Some(tx));
        let events = Channel::new(move |event| {
            if let InvokeResponseBody::Json(body) = event {
                if serde_json::from_str::<serde_json::Value>(&body).unwrap()["tree"]["items"] == 0 {
                    std::fs::write(&competing, b"independent").unwrap();
                    drop(sender.lock().take());
                }
            }
            Ok(())
        });
        let copy = Tree {
            local: &local,
            remote: "remote",
            sftp: &sftp,
            plan: &plan,
        };
        assert!(copy
            .upload(&mut reporter(&events), &mut cancel)
            .await
            .is_err());
        assert_eq!(fs::read(&other).await?, b"independent");
        assert_eq!(std::fs::read_dir(f.0.join("remote"))?.count(), 1);
        let dest = f.0.join("download");
        let download = Tree {
            local: &dest,
            remote: "source",
            sftp: &sftp,
            plan: &plan,
        };
        let (tx, mut cancel) = oneshot::channel();
        let sender = parking_lot::Mutex::new(Some(tx));
        let events = Channel::new(move |_| {
            drop(sender.lock().take());
            Ok(())
        });
        assert!(download
            .download(&mut reporter(&events), &mut cancel)
            .await
            .is_err());
        assert!(!dest.exists());
        assert_eq!(std::fs::read_dir(&f.0)?.count(), 2);
        Ok(())
    }

    #[tokio::test]
    async fn exclusive_creates_preserve_distinct_names_and_refuse_collisions() -> Result<()> {
        let f = Fixture::new().await?;
        let source = f.0.join("source");
        create_local_dir(&source).await?;
        let (_server, pipe) = f.server()?;
        let sftp = SftpSession::new(pipe).await?;
        let (_tx, mut cancel) = oneshot::channel();
        let events = Channel::new(|_| Ok(()));
        for (first, second) in [("A", "a"), ("é", "e\u{301}")] {
            fs::write(source.join(first), "same").await?;
            let collision = source.join(second).exists();
            if !collision {
                fs::write(source.join(second), "more").await?;
            }
            let mut plan = Plan::default();
            plan.push("", first, Some(4))?;
            plan.push("", second, Some(4))?;
            let dest = f.0.join("saved");
            let copy = Tree {
                local: &dest,
                remote: "source",
                sftp: &sftp,
                plan: &plan,
            };
            let result = copy.download(&mut reporter(&events), &mut cancel).await;
            if collision {
                assert!(result.is_err());
                assert!(!dest.exists());
            } else {
                assert_eq!(result?, 8);
                assert_eq!(fs::read(dest.join(first)).await?, b"same");
                assert_eq!(fs::read(dest.join(second)).await?, b"more");
                fs::remove_dir_all(&dest).await?;
            }
            assert_eq!(std::fs::read_dir(&f.0)?.count(), 1);
        }
        Ok(())
    }
}
