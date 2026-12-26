//! What a window's files are got with.
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
};

use futures_channel::oneshot;
use gpui::{App, SharedString};
use paper::{ViewMessage, files::OPENED};

use crate::{Out, view::Send};

type Got = Result<Vec<u8>, String>;

/// One that's kept in memory until it's whole.
struct Going {
    bytes: Vec<u8>,
    done: oneshot::Sender<Got>,
}

/// The files that one window's views get.
#[derive(Clone)]
pub struct Fetches(Rc<Own>);

struct Own {
    last: Cell<u32>,
    going: RefCell<HashMap<u32, Going>>,
    send: Send,
    lang: SharedString,
}

impl Fetches {
    pub fn new(send: Send, lang: SharedString) -> Self {
        Self(Rc::new(Own { last: Cell::default(), going: RefCell::default(), send, lang }))
    }

    /// A stream's. They go down from the last there can be, as what the app itself fetches goes up from
    /// the first.
    pub fn number(&self) -> u32 {
        self.0.last.set(self.0.last.get() + 1);
        OPENED - self.0.last.get()
    }

    pub fn say(&self, message: ViewMessage, cx: &mut App) {
        let send = self.0.send.clone();
        // Later, as it can be while the window is drawn
        cx.defer(move |cx| send(Out::Say(message), cx));
    }

    /// All of a file, or its first `upto` bytes. Letting go of what this returns stops it.
    pub fn whole(&self, file: String, upto: Option<u64>, cx: &mut App) -> impl Future<Output = Got> + 'static {
        let (stream, (done, got)) = (self.number(), oneshot::channel());
        self.0.going.borrow_mut().insert(stream, Going { bytes: Vec::new(), done });
        self.say(ViewMessage::Fetch { stream, file, from: 0, upto, lang: self.0.lang.to_string() }, cx);
        async move { got.await.unwrap_or_else(|gone| Err(gone.to_string())) }
    }

    pub fn has(&self, stream: u32) -> bool {
        self.0.going.borrow().contains_key(&stream)
    }

    pub fn fail(&self, stream: u32, why: &str) -> bool {
        // quiet: nobody wants it anymore
        self.0.going.borrow_mut().remove(&stream).map(|own| drop(own.done.send(Err(why.into())))).is_some()
    }

    /// Bytes for one of them, and none at its end. False when it's of something else.
    pub fn read(&self, stream: u32, bytes: &[u8], cx: &mut App) -> bool {
        let mut going = self.0.going.borrow_mut();
        let Some(own) = going.get_mut(&stream) else { return false };
        if own.done.is_canceled() {
            going.remove(&stream);
            self.say(ViewMessage::Unwatch { stream }, cx);
        } else if bytes.is_empty() {
            // quiet: the same, just now
            going.remove(&stream).map(|own| own.done.send(Ok(own.bytes)));
        } else {
            own.bytes.extend(bytes);
        }
        true
    }
}
