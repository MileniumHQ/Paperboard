//! A panel's side of its connection to the daemon.
use std::{collections::HashMap, env, io, path::PathBuf, process};

use tokio::sync::mpsc;

use crate::{
    Control, Frame, FrameKind, Node, PROTOCOL, ViewMessage,
    link::{self, Sender},
    place,
};

pub enum Event {
    /// A window opened this panel, and shows it in this language. One that's already open was away
    /// for a while, and knows nothing of what it showed.
    Opened {
        view: u64,
        lang: String,
    },
    Closed {
        view: u64,
    },
    Said {
        view: u64,
        message: Box<ViewMessage>,
    },
    /// What was typed into a terminal, or sent on another stream.
    Stream {
        view: u64,
        stream: u32,
        bytes: Vec<u8>,
    },
}

pub struct Panel {
    sender: Sender,
    events: mpsc::Receiver<Event>,
    /// What each window shows now.
    shown: HashMap<u64, Node>,
}

impl Panel {
    /// Connects to the daemon that started this program.
    pub async fn connect() -> io::Result<Self> {
        let var = |name| env::var(name).map_err(|_| io::Error::other(format!("{name} isn't set: Paperboard starts this program")));
        let (sender, mut reader) = link::connect(&PathBuf::from(var(place::SOCKET_VAR)?)).await?;
        sender.send(Frame::json(FrameKind::Control, 0, &Control::HelloPanel { protocol: PROTOCOL, token: var(place::TOKEN_VAR)? }));
        let (to, events) = mpsc::channel(64);
        tokio::spawn(async move {
            loop {
                let event = match reader.next().await.map(|frame| frame.map(read)) {
                    Ok(Some(Ok(Some(event)))) => event,
                    Ok(Some(Ok(None))) => continue,
                    Ok(Some(Err(error))) => {
                        eprintln!("not a message: {error}");
                        continue;
                    }
                    Ok(None) => break,
                    Err(error) => {
                        eprintln!("lost the daemon: {error}");
                        break;
                    }
                };
                if to.send(event).await.is_err() {
                    break;
                }
            }
        });
        Ok(Self { sender, events, shown: HashMap::new() })
    }

    /// The folder this panel keeps its data in.
    pub fn data() -> PathBuf {
        match env::var_os(place::DATA_VAR) {
            Some(folder) => folder.into(),
            None => {
                eprintln!("{} isn't set: Paperboard starts this program", place::DATA_VAR);
                process::exit(1)
            }
        }
    }

    /// What happens next, or `None` when it's time to end.
    pub async fn next(&mut self) -> Option<Event> {
        let event = self.events.recv().await;
        if let Some(Event::Closed { view } | Event::Opened { view, .. }) = &event {
            self.shown.remove(view);
        }
        event
    }

    /// Makes a window show this. Nothing is sent when it already does.
    pub fn show(&mut self, view: u64, root: Node) {
        if self.shown.get(&view) != Some(&root) {
            self.say(view, &ViewMessage::Show { root: root.clone() });
            self.shown.insert(view, root);
        }
    }

    pub fn say(&self, view: u64, message: &ViewMessage) {
        self.sender.send(Frame::json(FrameKind::View, view, message));
    }

    pub fn stream(&self, view: u64, stream: u32, bytes: &[u8]) {
        // An empty one says that the stream has ended
        if !bytes.is_empty() {
            self.sender.send(Frame::stream(view, stream, bytes));
        }
    }

    pub fn end_stream(&self, view: u64, stream: u32) {
        self.sender.send(Frame::stream(view, stream, &[]));
    }
}

/// `None` for what this version doesn't know.
fn read(frame: Frame) -> serde_json::Result<Option<Event>> {
    let view = frame.view;
    Ok(match frame.kind {
        FrameKind::Control => match frame.read_json()? {
            Control::OpenView { view, lang, .. } => Some(Event::Opened { view, lang }),
            Control::CloseView { view } => Some(Event::Closed { view }),
            _ => None,
        },
        FrameKind::View => Some(Event::Said { view, message: Box::new(frame.read_json()?) }),
        FrameKind::Stream => frame.read_stream().map(|(stream, bytes)| Event::Stream { view, stream, bytes: bytes.into() }),
    })
}
