//! A connection to another of Paperboard's programs.
use std::{io, path::Path};

use tokio::{
    io::{AsyncRead, AsyncWrite, AsyncWriteExt, BufReader, split},
    sync::mpsc,
};

use crate::{Frame, local};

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

pub struct Reader(BufReader<Box<dyn AsyncRead + Send + Unpin>>);

impl Reader {
    pub fn new(from: impl AsyncRead + Send + Unpin + 'static) -> Self {
        Self(BufReader::with_capacity(64 * 1024, Box::new(from)))
    }

    /// The next frame, or `None` once the connection has closed.
    pub async fn next(&mut self) -> io::Result<Option<Frame>> {
        Frame::read(&mut self.0).await
    }
}

pub async fn connect(socket: &Path) -> io::Result<(Sender, Reader)> {
    let (read, write) = split(local::connect(socket).await?);
    Ok(open(read, write))
}

/// Starts sending and receiving, over anything that carries bytes in order. The other side hears
/// the end once every `Sender` is dropped.
pub fn open(read: impl AsyncRead + Send + Unpin + 'static, mut write: impl AsyncWrite + Send + Unpin + 'static) -> (Sender, Reader) {
    let (sender, mut waiting) = mpsc::unbounded_channel::<Frame>();
    tokio::spawn(async move {
        let mut out = Vec::new();
        while let Some(frame) = waiting.recv().await {
            frame.append_to(&mut out);
            while out.len() < BATCH {
                let Ok(frame) = waiting.try_recv() else { break };
                frame.append_to(&mut out);
            }
            // An encrypted connection says that it has written what it still holds, when the network took only a part
            if write.write_all(&out).await.is_err() || write.flush().await.is_err() {
                return;
            }
            out.clear();
        }
        // quiet: whoever is gone doesn't need to hear it
        let _ = Frame::end(&mut write).await;
    });
    (Sender(sender), Reader::new(read))
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use tokio::{
        io::{BufWriter, duplex},
        time::timeout,
    };

    use super::*;
    use crate::FrameKind;

    #[tokio::test]
    async fn nothing_waits_for_what_comes_after_it() {
        let (here, there) = duplex(1024);
        let (read, write) = split(here);
        // It holds on to what it's given, as an encrypted connection can
        let (sender, _reader) = open(read, BufWriter::new(write));
        let sent = Frame { kind: FrameKind::Control, view: 7, body: b"the end of a file".to_vec() };
        sender.send(sent.clone());
        let heard = timeout(Duration::from_secs(5), Reader::new(there).next()).await.expect("it's still held back");
        assert_eq!(heard.unwrap(), Some(sent));
    }
}
