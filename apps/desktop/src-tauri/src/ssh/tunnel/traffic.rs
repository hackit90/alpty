//! Count application payload as it is written, even for long-lived clients.
//! The direction follows the displayed listener → destination arrow in all modes.
use std::{
    io,
    pin::Pin,
    sync::atomic::{AtomicU64, Ordering},
    task::{Context, Poll},
};
use tokio::io::{copy_bidirectional, AsyncRead, AsyncWrite, ReadBuf};

#[derive(Default)]
pub(in crate::ssh) struct Traffic {
    forward: AtomicU64,
    returned: AtomicU64,
}

impl Traffic {
    pub(super) fn snapshot(&self) -> (u64, u64) {
        (
            self.forward.load(Ordering::Relaxed),
            self.returned.load(Ordering::Relaxed),
        )
    }

    pub(super) async fn relay(
        &self,
        source: impl AsyncRead + AsyncWrite + Unpin,
        target: impl AsyncRead + AsyncWrite + Unpin,
    ) -> io::Result<()> {
        let mut source = Meter(source, &self.returned);
        let mut target = Meter(target, &self.forward);
        copy_bidirectional(&mut source, &mut target)
            .await
            .map(|_| ())
    }
}

struct Meter<'a, T>(T, &'a AtomicU64);

impl<T: AsyncRead + Unpin> AsyncRead for Meter<'_, T> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        dest: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.0).poll_read(cx, dest)
    }
}

impl<T: AsyncWrite + Unpin> AsyncWrite for Meter<'_, T> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let result = Pin::new(&mut self.0).poll_write(cx, buf);
        if let Poll::Ready(Ok(written)) = result {
            self.1.fetch_add(written as u64, Ordering::Relaxed);
        }
        result
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.0).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.0).poll_shutdown(cx)
    }
}
