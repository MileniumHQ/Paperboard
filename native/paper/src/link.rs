//! A connection to another of Paperboard's programs.
use std::{io, path::Path};

use tokio::{
    io::{AsyncWriteExt, BufReader},
    net::{UnixStream, unix::OwnedReadHalf},
    sync::mpsc,
};

use crate::Frame;

/// How much is gathered into one write when a lot is waiting.
const BATCH: usize = 256 * 1024;

/// The sending end. Frames leave in order; sending to a connection that closed does nothing, since
/// the reader hears about that.
#[derive(Clone, Debug)]
pub struct Sender(mpsc::UnboundedSender<Frame>);

impl Sender {
    pub fn send(&self, frame: Frame) {
        // quiet: the reader of this connection sees it close and acts on it
        let _ = self.0.send(frame);
    }
}

pub struct Reader(BufReader<OwnedReadHalf>);

impl Reader {
    /// The next frame, or `None` once the connection has closed.
    pub async fn next(&mut self) -> io::Result<Option<Frame>> {
        Frame::read(&mut self.0).await
    }
}

pub async fn connect(socket: &Path) -> io::Result<(Sender, Reader)> {
    Ok(open(UnixStream::connect(socket).await?))
}

/// Starts sending and receiving on a connected socket. It closes once every `Sender` is dropped.
pub fn open(stream: UnixStream) -> (Sender, Reader) {
    let (read, mut write) = stream.into_split();
    let (sender, mut waiting) = mpsc::unbounded_channel::<Frame>();
    tokio::spawn(async move {
        let mut out = Vec::new();
        while let Some(frame) = waiting.recv().await {
            frame.append_to(&mut out);
            while out.len() < BATCH {
                let Ok(frame) = waiting.try_recv() else { break };
                frame.append_to(&mut out);
            }
            if write.write_all(&out).await.is_err() {
                return;
            }
            out.clear();
        }
    });
    (Sender(sender), Reader(BufReader::with_capacity(64 * 1024, read)))
}
