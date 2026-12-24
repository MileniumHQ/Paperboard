//! How messages are told apart on a connection: one after the other, each with its length first.
//!
//! | bytes | |
//! |---|---|
//! | 4 | length of what follows, little endian; 0 when nothing more comes |
//! | 1 | kind |
//! | 8 | view ID, 0 for control |
//! | rest | JSON, or for a stream its number (4 bytes) and then its bytes |
use std::io;

use serde::{Serialize, de::DeserializeOwned};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// The largest frame anyone may send. Anything bigger travels as a stream.
pub const MAX_FRAME: usize = 16 * 1024 * 1024;
const HEAD: usize = 9;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum FrameKind {
    Control = 0,
    View = 1,
    Stream = 2,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Frame {
    pub kind: FrameKind,
    pub view: u64,
    pub body: Vec<u8>,
}

impl Frame {
    pub fn json(kind: FrameKind, view: u64, message: &impl Serialize) -> Self {
        let body = serde_json::to_vec(message).expect("our own messages are JSON");
        Self { kind, view, body }
    }

    pub fn stream(view: u64, stream: u32, bytes: &[u8]) -> Self {
        let mut body = Vec::with_capacity(4 + bytes.len());
        body.extend(stream.to_le_bytes());
        body.extend(bytes);
        Self { kind: FrameKind::Stream, view, body }
    }

    pub fn read_json<T: DeserializeOwned>(&self) -> serde_json::Result<T> {
        serde_json::from_slice(&self.body)
    }

    /// A stream frame's number and bytes.
    pub fn read_stream(&self) -> Option<(u32, &[u8])> {
        let (stream, bytes) = self.body.split_first_chunk()?;
        Some((u32::from_le_bytes(*stream), bytes))
    }

    pub fn append_to(&self, out: &mut Vec<u8>) {
        out.reserve(4 + HEAD + self.body.len());
        out.extend(((HEAD + self.body.len()) as u32).to_le_bytes());
        out.push(self.kind as u8);
        out.extend(self.view.to_le_bytes());
        out.extend(&self.body);
    }

    /// Says that nothing more comes. Not everything that carries frames can close in one direction.
    pub async fn end(to: &mut (impl AsyncWrite + Unpin)) -> io::Result<()> {
        to.write_all(&0u32.to_le_bytes()).await?;
        to.shutdown().await
    }

    /// The next frame, or `None` when the other side is done or gone.
    pub async fn read(from: &mut (impl AsyncRead + Unpin)) -> io::Result<Option<Self>> {
        let bad = |why: &str| io::Error::new(io::ErrorKind::InvalidData, why);
        let length = match from.read_u32_le().await {
            Ok(0) => return Ok(None),
            Ok(length) => length as usize,
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
            Err(error) => return Err(error),
        };
        if !(HEAD..=MAX_FRAME).contains(&length) {
            return Err(bad("a frame of an impossible size"));
        }
        let kind = match from.read_u8().await? {
            0 => FrameKind::Control,
            1 => FrameKind::View,
            2 => FrameKind::Stream,
            _ => return Err(bad("a frame of an unknown kind")),
        };
        let view = from.read_u64_le().await?;
        let mut body = vec![0; length - HEAD];
        from.read_exact(&mut body).await?;
        Ok(Some(Self { kind, view, body }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn frames_arrive_whole_and_in_order() {
        let sent = [Frame::stream(7, 3, b"$ ls"), Frame { kind: FrameKind::Control, view: 0, body: vec![] }];
        let mut wire = Vec::new();
        sent.iter().for_each(|frame| frame.append_to(&mut wire));
        let mut from = wire.as_slice();
        for frame in &sent {
            assert_eq!(Frame::read(&mut from).await.unwrap().as_ref(), Some(frame));
        }
        assert_eq!(Frame::read(&mut from).await.unwrap(), None);
        assert_eq!(sent[0].read_stream(), Some((3, b"$ ls".as_slice())));
    }

    #[tokio::test]
    async fn an_impossible_size_is_refused_before_any_room_is_made() {
        let wire = u32::MAX.to_le_bytes();
        assert!(Frame::read(&mut wire.as_slice()).await.is_err());
    }
}
