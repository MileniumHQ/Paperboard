//! One panel that's the same on every computer. A window shows what all of them have, and what's
//! done there is done by the computer it's about.
//!
//! The panel says how things are here (`own_is`), has changes made where they belong (`ask`) and
//! makes those that are for this computer, whoever wants them. This takes care of the rest: each
//! computer's panel tells the others how things are there, asks them for changes, and carries the
//! streams of its terminals and consoles, and its pictures, to whoever shows them.
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    hash::Hash,
    mem,
    path::PathBuf,
};

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;

use base64::{Engine, prelude::BASE64_STANDARD as BASE64};

use crate::{
    ComputerInfo, Loss, Toast, ToastVariant, Trouble, ViewMessage,
    files::{At, Files, GIVEN, OPENED, OPENER, Source, To, WINDOWS, Wanted, Way, Why},
    lang::Strings,
    panel::{Event, Panel},
    problem::Problem,
};

/// How things are on one computer: all that windows on any of them need to show it.
pub trait State: Clone + Default + PartialEq + Serialize + DeserializeOwned {
    /// Names something there's more to know of than this says, such as one server's players. Only
    /// whoever looks at it hears of that.
    type Look: Clone + Eq + Hash + Serialize + DeserializeOwned;
    /// What there is to know of it.
    type Seen: Clone + PartialEq + Serialize + DeserializeOwned;
    /// The names of what has a stream here, such as a terminal or a console.
    fn streams(&self) -> impl Iterator<Item = &str>;
}

/// Who shows a stream: a window or another computer, and its number for the stream.
pub type Watcher = At;

/// The name of what a window of this computer has, for getting it with `Panel::fetcher`.
pub fn offered(computer: &str, view: u64, file: &str) -> String {
    format!("{computer}/{WINDOWS}{view}/{file}")
}

/// Something on one of the computers, wherever that's named: `<computer>/<name>`.
pub fn key(computer: &str, name: &str) -> String {
    format!("{computer}/{name}")
}

/// The computer and the name in a `key`.
pub fn place_of(key: &str) -> (&str, &str) {
    key.split_once('/').unwrap_or(("", key))
}

/// `keys` with those of the order everyone shares that are `kept` put back, each after the one it follows there.
pub fn keep_places(mut keys: Vec<String>, order: &[String], kept: impl Fn(&str) -> bool) -> Vec<String> {
    let mut after = 0;
    for key in order {
        if let Some(place) = keys.iter().position(|own| own == key) {
            after = place + 1;
        } else if kept(key) {
            keys.insert(after, key.clone());
            after += 1;
        }
    }
    keys
}

/// What a window wants done.
pub struct Asked<A> {
    pub view: u64,
    /// What it's told when it can't be, in its own words. Empty when whoever asked has a place for that.
    pub title: String,
    /// What the panel does in that window afterwards.
    pub then: A,
}

/// Who wants something done here. `Everywhere::did` tells them how that went.
pub enum Asker<A> {
    Window(Asked<A>),
    Computer { line: u64, ask: u32 },
}

/// What there is for the panel to do. `A` is what it noted to do after something it asked for.
#[expect(clippy::large_enum_variant, reason = "it is handed over once and never kept")]
pub enum News<S, C, A> {
    Nothing,
    /// Windows may have something else to show.
    Changed,
    /// It's different on this computer, and was like this.
    State {
        place: usize,
        was: S,
    },
    /// Another computer wants this done here.
    Do {
        asker: Asker<A>,
        change: C,
    },
    /// What this window wanted is done, and whoever did it answered this. When it can't be, the
    /// window has been told why.
    Done {
        view: u64,
        then: A,
        said: Value,
    },
    /// Someone who shows something of this computer's said this about its stream.
    Said {
        name: String,
        by: Watcher,
        message: ViewMessage,
    },
    Typed {
        name: String,
        bytes: Vec<u8>,
    },
    /// They don't show it anymore, or anything when there's no stream. For a window that opened or
    /// closed, this isn't said: the event says it.
    Unwatched {
        view: u64,
        stream: Option<u32>,
    },
    /// Someone wants this file of this computer's, or a part of it. `Everywhere::serve` sends it.
    Fetch {
        by: Watcher,
        file: String,
        from: u64,
        upto: Option<u64>,
        lang: String,
    },
    /// Nothing about other computers.
    Event(Event),
}

/// What two of them say to each other.
#[derive(Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", bound(serialize = "C: Serialize", deserialize = "C: DeserializeOwned"))]
#[expect(clippy::large_enum_variant, reason = "most of what's sent is the large one")]
enum Say<S: State, C> {
    /// All of it, at first and whenever something is different.
    State {
        state: S,
    },
    Do {
        ask: u32,
        change: C,
    },
    /// The answer to the `Do` with this number.
    Did {
        ask: u32,
        error: Option<String>,
        #[serde(default)]
        said: Value,
    },
    /// A window shows this. Everything about it is said with this stream's number from here on, in
    /// the words a panel and a window use.
    Show {
        stream: u32,
        name: String,
        lang: String,
    },
    /// All that windows look at. Each of them is answered, and again whenever it's different.
    Look {
        looks: HashSet<S::Look>,
    },
    Seen {
        look: S::Look,
        seen: S::Seen,
    },
    #[serde(untagged)]
    Window(ViewMessage),
}

/// Why a computer doesn't answer.
#[derive(Clone, Debug, PartialEq)]
pub enum Away {
    /// It hasn't been heard yet.
    Connecting,
    Lost(Loss),
}

pub struct Computer<S: State, A> {
    pub info: ComputerInfo,
    /// As it last said.
    pub state: S,
    /// `None` while it answers. This one always does.
    pub away: Option<Away>,
    /// What windows here know its streams by.
    streams: BTreeMap<String, u32>,
    line: Option<u64>,
    open: bool,
    /// What it was asked, and hasn't answered.
    asked: HashMap<u32, Asked<A>>,
    /// The last number for something said there. Never the same twice, so what was said on a line
    /// that broke isn't taken for something newer.
    last: u32,
    relays: Vec<Relay>,
    /// What windows here look at on it.
    looks: HashSet<S::Look>,
    seen: HashMap<S::Look, S::Seen>,
}

/// Another computer that shows what's here.
struct Caller<L> {
    computer: String,
    /// The name of each of its streams.
    streams: HashMap<u32, String>,
    looks: HashSet<L>,
}

/// Something of another computer's in a window here.
struct Relay {
    by: Watcher,
    name: String,
    /// The number for it on the line.
    there: u32,
    lang: String,
    /// How large the terminal is there.
    size: (u16, u16),
}

pub struct Everywhere<S: State, C, A> {
    /// This one first.
    computers: Vec<Computer<S, A>>,
    /// The windows of this computer, with the language of each.
    windows: HashMap<u64, String>,
    /// What each of them looks at, and on which computer.
    looks: HashMap<u64, Vec<(String, S::Look)>>,
    /// By line.
    callers: HashMap<u64, Caller<S::Look>>,
    files: Files,
    last_stream: u32,
    /// What windows here wanted that wasn't done.
    undone: Vec<(u64, A, String)>,
    busy: bool,
    /// The language of whoever opened something here last.
    pub lang: String,
    /// The panel's own.
    name: &'static str,
    words: &'static Strings,
    said: std::marker::PhantomData<C>,
}

impl<S: State, C: Serialize + DeserializeOwned, A> Everywhere<S, C, A> {
    pub fn new(panel: &Panel, name: &'static str, words: &'static Strings) -> Self {
        let mut computers = vec![Computer { away: None, ..Computer::new(panel.own().clone()) }];
        computers.extend(panel.others().iter().cloned().map(Computer::new));
        Self {
            computers,
            windows: HashMap::new(),
            looks: HashMap::new(),
            callers: HashMap::new(),
            files: Files::default(),
            last_stream: 0,
            undone: Vec::new(),
            busy: false,
            lang: "en".into(),
            name,
            words,
            said: std::marker::PhantomData,
        }
    }

    /// Whether something under way needs the others, also when every window is closed.
    pub fn is_busy(&mut self, panel: &mut Panel, busy: bool) {
        self.busy = busy;
        self.rest(panel);
    }

    /// Lets go of the others once nothing needs them.
    fn rest(&mut self, panel: &mut Panel) {
        if self.busy || !self.windows.is_empty() || self.computers.iter().any(|own| !own.asked.is_empty()) {
            return;
        }
        let needed: HashSet<_> = self.files.needed().collect();
        self.computers[1..].iter_mut().filter(|other| !needed.contains(other.info.id.as_str())).for_each(|other| other.leave(panel));
    }

    /// This one first.
    pub fn computers(&self) -> &[Computer<S, A>] {
        &self.computers
    }

    pub fn place_of(&self, id: &str) -> Option<usize> {
        self.computers.iter().position(|own| own.info.id == id)
    }

    /// How things are here now. Returns how they were, when that's different.
    pub fn own_is(&mut self, panel: &Panel, state: S) -> Option<S> {
        if self.computers[0].state == state {
            return None;
        }
        for line in self.callers.keys() {
            panel.tell(*line, &Say::<_, C>::State { state: state.clone() });
        }
        Some(self.take(panel, 0, state))
    }

    /// All that this window looks at now, and on which computer.
    pub fn look(&mut self, panel: &Panel, view: u64, looks: Vec<(String, S::Look)>) {
        self.looks.insert(view, looks);
        self.tell_looks(panel);
    }

    fn tell_looks(&mut self, panel: &Panel) {
        for computer in &mut self.computers {
            let own = self.looks.values().flatten().filter(|(id, _)| *id == computer.info.id);
            let looks: HashSet<_> = own.map(|(_, look)| look.clone()).collect();
            if looks != computer.looks {
                computer.looks = looks;
                computer.tell_looks::<C>(panel);
            }
        }
        let (own, others) = self.computers.split_first_mut().expect("this one is always there");
        own.seen.retain(|look, _| own.looks.contains(look) || self.callers.values().any(|caller| caller.looks.contains(look)));
        others.iter_mut().for_each(|other| other.seen.retain(|look, _| other.looks.contains(look)));
    }

    /// What anyone looks at here. The panel says what there is to know of each with `seen_is`.
    pub fn looks(&self) -> HashSet<S::Look> {
        self.computers[0].looks.iter().chain(self.callers.values().flat_map(|caller| &caller.looks)).cloned().collect()
    }

    pub fn seen_is(&mut self, panel: &Panel, look: S::Look, seen: S::Seen) {
        if self.computers[0].seen(&look) == Some(&seen) {
            return;
        }
        for (line, _) in self.callers.iter().filter(|(_, caller)| caller.looks.contains(&look)) {
            panel.tell(*line, &Say::<S, C>::Seen { look: look.clone(), seen: seen.clone() });
        }
        self.computers[0].seen.insert(look, seen);
    }

    /// Has something done on one of the computers. When that's this one, the panel is to do it now.
    pub fn ask(&mut self, panel: &Panel, place: usize, change: C, asked: Asked<A>) -> Option<(Asker<A>, C)> {
        if place == 0 {
            return Some((Asker::Window(asked), change));
        }
        let computer = &mut self.computers[place];
        match computer.open_line() {
            Some(line) if computer.away.is_none() => {
                computer.last += 1;
                computer.asked.insert(computer.last, asked);
                panel.tell(line, &Say::<S, C>::Do { ask: computer.last, change });
            }
            _ => self.refuse(panel, place, asked),
        }
        None
    }

    /// How something went that the panel was to do here, with an answer if there's one to give. How
    /// things are now has to be said first. Returns what's next in the window that wanted it, if
    /// that's one of this computer's.
    pub fn did(&mut self, panel: &Panel, asker: Asker<A>, went: Result<Value, String>) -> Option<(u64, A, Value)> {
        match (asker, went) {
            (Asker::Window(asked), Ok(said)) => return Some((asked.view, asked.then, said)),
            (Asker::Window(asked), Err(error)) => {
                self.fell_through(panel, asked, error);
            }
            (Asker::Computer { line, ask }, Ok(said)) => panel.tell(line, &Say::<S, C>::Did { ask, error: None, said }),
            (Asker::Computer { line, ask }, Err(error)) => panel.tell(line, &Say::<S, C>::Did { ask, error: Some(error), said: Value::Null }),
        }
        None
    }

    /// The computer that would do it is away.
    fn refuse(&mut self, panel: &Panel, place: usize, asked: Asked<A>) {
        let lang = self.windows.get(&asked.view).unwrap_or(&self.lang);
        let why = self.computers[place].why_not(lang, self.name).map(|(title, message)| [title, message].join(". "));
        self.fell_through(panel, asked, why.unwrap_or_default());
    }

    /// Says why, unless whoever asked has a place for that: then it had no title.
    fn fell_through(&mut self, panel: &Panel, asked: Asked<A>, why: String) {
        let untold = if asked.title.is_empty() {
            why
        } else {
            if !why.is_empty() {
                Self::say_failed(panel, asked.view, asked.title, why);
            }
            String::new()
        };
        self.undone.push((asked.view, asked.then, untold));
    }

    /// What windows wanted that wasn't done since this was last asked, for what they'd have done
    /// next. They've been told why, or that's with it.
    pub fn undone(&mut self) -> Vec<(u64, A, String)> {
        mem::take(&mut self.undone)
    }

    /// Tells a window that something couldn't be done. `title` is the key of its words.
    pub fn toast(&self, panel: &Panel, view: u64, title: &str, message: String) {
        let Some(lang) = self.windows.get(&view) else { return };
        Self::say_failed(panel, view, self.words.get(lang, title, &[]), message);
    }

    /// The same in words of its own.
    pub fn say_failed(panel: &Panel, view: u64, title: String, message: String) {
        eprintln!("{title}: {message}");
        panel.say(view, &ViewMessage::Toast(Toast { title, message, variant: ToastVariant::Danger, ..Default::default() }));
    }

    /// Sends a file to whoever asked for it (`News::Fetch`).
    pub fn serve(&mut self, panel: &Panel, by: Watcher, source: impl Future<Output = Result<Source, Why>> + Send + 'static) {
        self.files.send(panel.sender().clone(), by, source);
    }

    /// Asks for the files that aren't on their way, where they are.
    fn begin_files(&mut self, panel: &mut Panel) {
        for id in self.files.needed().map(String::from).collect::<Vec<_>>() {
            // Nobody may be looking at that computer, or have this one's panel open there
            if let Some(other) = self.computers[1..].iter_mut().find(|other| other.info.id == id)
                && other.line.is_none()
            {
                other.line = Some(panel.call(&other.info.id));
            }
        }
        let own = &self.computers[0].info.id;
        self.files.begin(panel.sender(), |file| {
            let (computer, name) = place_of(file);
            if computer == own {
                let (view, name) = name.trim_start_matches(WINDOWS).split_once('/').unwrap_or_default();
                return match view.parse() {
                    Ok(view) if self.windows.contains_key(&view) => Way::By(view, OPENED, name.into()),
                    _ => Way::Never,
                };
            }
            let Some(other) = self.computers.iter().find(|other| other.info.id == computer) else { return Way::Never };
            let caller = self.callers.iter().find(|(_, caller)| caller.computer == computer);
            match (other.open_line(), caller) {
                (Some(line), _) => Way::By(line, OPENER, name.into()),
                (None, Some((line, _))) => Way::By(*line, OPENED, name.into()),
                (None, None) => Way::Wait,
            }
        });
    }

    /// What a window or another computer said, when it's about a file.
    fn on_file(&mut self, panel: &mut Panel, view: u64, message: &ViewMessage) -> Option<News<S, C, A>> {
        let ViewMessage::Fetch { stream, file, from, upto, lang } = message else {
            return self.files.hear(panel.sender(), view, message).then_some(News::Nothing);
        };
        let (by, from, upto) = ((view, *stream), *from, *upto);
        let own = &self.computers[0].info.id;
        let (file, lang) = match self.windows.get(&view) {
            Some(lang) => (file.clone(), lang.clone()),
            // Another computer asks for what's here
            None => {
                if let Some(path) = file.strip_prefix(GIVEN).map(PathBuf::from) {
                    let lang = lang.clone();
                    let open = async move { Source::open(&path, from, upto).await.map_err(|error| Problem::from(error).say(&lang)) };
                    self.files.send(panel.sender().clone(), by, open);
                    return Some(News::Nothing);
                }
                (key(own, file), lang.clone())
            }
        };
        Some(match place_of(&file) {
            (computer, name) if computer == own && !name.starts_with(WINDOWS) => News::Fetch { by, file: name.into(), from, upto, lang },
            _ => {
                self.files.want(Wanted { file, from, upto, lang, to: To::Stream(by) });
                self.begin_files(panel);
                News::Nothing
            }
        })
    }

    /// This view shows what's on every computer. That's known of windows, and a panel says it of its widgets.
    pub fn shows(&mut self, panel: &mut Panel, view: u64, lang: &str) {
        self.lang = lang.into();
        self.unwatch(panel, view);
        self.windows.insert(view, lang.into());
        self.call(panel);
        self.files.gone(panel.sender(), view);
        self.begin_files(panel);
    }

    pub fn hear(&mut self, panel: &mut Panel, event: Event) -> News<S, C, A> {
        match event {
            Event::Wanted(wanted) => {
                self.files.want(wanted);
                self.begin_files(panel);
                News::Nothing
            }
            Event::Opened { view, ref lang, .. } => {
                self.shows(panel, view, lang);
                News::Event(event)
            }
            Event::Closed { view } => {
                self.unwatch(panel, view);
                self.windows.remove(&view);
                self.looks.remove(&view);
                self.undone.retain(|(own, ..)| *own != view);
                self.tell_looks(panel);
                self.files.gone(panel.sender(), view);
                self.begin_files(panel);
                self.rest(panel);
                News::Event(event)
            }
            Event::Computers => {
                self.meet(panel);
                News::Changed
            }
            Event::Line { line, computer } => {
                match self.computers.iter_mut().find(|other| other.line == Some(line)) {
                    Some(other) => other.begin::<C>(panel),
                    None => {
                        eprintln!("{computer} shows what's here");
                        self.callers.insert(line, Caller { computer, streams: HashMap::new(), looks: HashSet::new() });
                        panel.tell(line, &Say::<_, C>::State { state: self.computers[0].state.clone() });
                    }
                }
                self.begin_files(panel);
                News::Nothing
            }
            Event::Lost { line, why } => {
                self.files.gone(panel.sender(), line);
                let called = self.callers.remove(&line).is_some();
                let place = self.computers.iter().position(|other| other.line == Some(line));
                if let Some(place) = place {
                    let other = &mut self.computers[place];
                    (other.open, other.away) = (false, Some(Away::Lost(why)));
                }
                // There may be another way to what came by this one
                self.begin_files(panel);
                if called {
                    return News::Unwatched { view: line, stream: None };
                }
                let Some(place) = place else { return News::Nothing };
                let other = &mut self.computers[place];
                mem::take(&mut other.asked).into_values().for_each(|asked| self.refuse(panel, place, asked));
                News::Changed
            }
            Event::Heard { line, message } => match serde_json::from_value(message) {
                Ok(said) => self.on_said(panel, line, said),
                Err(error) => {
                    eprintln!("this panel on another computer said something else: {error}");
                    News::Nothing
                }
            },
            Event::Stream { view, stream, bytes } => {
                if self.files.bytes(panel.sender(), (view, stream), &bytes) {
                    return News::Nothing;
                }
                if let Some(other) = self.computers.iter_mut().find(|other| other.line == Some(view)) {
                    other.printed(panel, stream, &bytes);
                    return News::Nothing;
                }
                match self.find((view, stream)) {
                    Some((0, name)) => News::Typed { name, bytes },
                    Some((place, _)) => {
                        self.computers[place].typed(panel, (view, stream), &bytes);
                        News::Nothing
                    }
                    None => News::Nothing,
                }
            }
            Event::Said { view, message } => match stream_of(&message) {
                _ if let Some(news) = self.on_file(panel, view, &message) => news,
                Some(stream) => self.on_window(panel, (view, stream), *message),
                // One that isn't of this computer, so one of the others has it
                None if matches!(*message, ViewMessage::AskPicture { .. }) => {
                    self.computers.iter().filter_map(Computer::open_line).for_each(|line| panel.say(line, &message));
                    News::Nothing
                }
                None => News::Event(Event::Said { view, message }),
            },
            other => News::Event(other),
        }
    }

    /// The computer and the name of what's shown there.
    fn find(&self, by: Watcher) -> Option<(usize, String)> {
        if let Some(caller) = self.callers.get(&by.0) {
            return Some((0, caller.streams.get(&by.1)?.clone()));
        }
        let name_of = |computer: &Computer<S, A>| computer.streams.iter().find(|(_, own)| **own == by.1).map(|(name, _)| name.clone());
        self.computers.iter().enumerate().find_map(|(place, computer)| Some((place, name_of(computer)?)))
    }

    fn on_window(&mut self, panel: &Panel, by: Watcher, message: ViewMessage) -> News<S, C, A> {
        match self.find(by) {
            Some((0, _)) if matches!(message, ViewMessage::Unwatch { .. }) => News::Unwatched { view: by.0, stream: Some(by.1) },
            Some((0, name)) => News::Said { name, by, message },
            Some((place, name)) => {
                self.computers[place].on_window::<C>(panel, by, name, &self.lang, message);
                News::Nothing
            }
            None => News::Nothing,
        }
    }

    fn on_said(&mut self, panel: &mut Panel, line: u64, said: Say<S, C>) -> News<S, C, A> {
        if let Say::Window(message) = &said
            && let Some(news) = self.on_file(panel, line, message)
        {
            return news;
        }
        if let Some(caller) = self.callers.get_mut(&line) {
            return match said {
                Say::Show { stream, name, lang } => {
                    caller.streams.insert(stream, name);
                    self.lang = lang;
                    News::Nothing
                }
                Say::Look { looks } => {
                    // What's known already is said now, and the rest once the panel knows it
                    for look in looks.difference(&caller.looks) {
                        if let Some(seen) = self.computers[0].seen(look) {
                            panel.tell(line, &Say::<S, C>::Seen { look: look.clone(), seen: seen.clone() });
                        }
                    }
                    caller.looks = looks;
                    News::Changed
                }
                Say::Window(message) => match stream_of(&message) {
                    Some(stream) => {
                        let news = self.on_window(panel, (line, stream), message);
                        if let (News::Unwatched { .. }, Some(caller)) = (&news, self.callers.get_mut(&line)) {
                            caller.streams.remove(&stream);
                        }
                        news
                    }
                    None => {
                        if let ViewMessage::AskPicture { name } = message {
                            panel.give_picture(line, name);
                        }
                        News::Nothing
                    }
                },
                Say::Do { ask, change } => News::Do { asker: Asker::Computer { line, ask }, change },
                Say::State { .. } | Say::Did { .. } | Say::Seen { .. } => News::Nothing,
            };
        }
        let Some(place) = self.computers.iter().position(|other| other.line == Some(line)) else { return News::Nothing };
        match said {
            Say::State { state } => {
                self.computers[place].away = None;
                News::State { place, was: self.take(panel, place, state) }
            }
            Say::Did { ask, error, said } => match self.computers[place].asked.remove(&ask) {
                Some(asked) => match self.did(panel, Asker::Window(asked), error.map_or(Ok(said), Err)) {
                    Some((view, then, said)) => News::Done { view, then, said },
                    None => News::Nothing,
                },
                None => News::Nothing,
            },
            Say::Seen { look, seen } => {
                let computer = &mut self.computers[place];
                // It may not be looked at anymore by now
                if computer.looks.contains(&look) {
                    computer.seen.insert(look, seen);
                }
                News::Changed
            }
            Say::Window(ViewMessage::Screen { stream: there, cols, rows, past }) => {
                if let Some(Relay { by: (view, stream), .. }) = self.computers[place].relays.iter().find(|relay| relay.there == there) {
                    panel.say(*view, &ViewMessage::Screen { stream: *stream, cols, rows, past });
                }
                News::Nothing
            }
            Say::Window(ViewMessage::Picture { name, data }) => {
                match BASE64.decode(data) {
                    Ok(file) => panel.take_picture(name, file),
                    Err(error) => eprintln!("{name} isn't a picture: {error}"),
                }
                News::Nothing
            }
            Say::Window(_) | Say::Do { .. } | Say::Show { .. } | Say::Look { .. } => News::Nothing,
        }
    }

    fn take(&mut self, panel: &Panel, place: usize, state: S) -> S {
        let computer = &mut self.computers[place];
        let names: HashSet<&str> = state.streams().collect();
        // What nobody shows can go without a word on its stream, so this is how a window hears so
        computer.relays.retain(|relay| {
            let there = names.contains(relay.name.as_str());
            if !there {
                panel.end_stream(relay.by.0, relay.by.1);
            }
            there
        });
        computer.streams.retain(|name, _| names.contains(name.as_str()));
        for name in names {
            if !computer.streams.contains_key(name) {
                self.last_stream += 1;
                computer.streams.insert(name.into(), self.last_stream);
            }
        }
        mem::replace(&mut computer.state, state)
    }

    /// The group changed.
    fn meet(&mut self, panel: &mut Panel) {
        self.computers[0].info = panel.own().clone();
        let others = panel.others().to_vec();
        for mut gone in self.computers.extract_if(1.., |own| others.iter().all(|other| other.id != own.info.id)) {
            gone.line.inspect(|line| self.files.gone(panel.sender(), *line));
            gone.leave(panel);
        }
        for info in others {
            match self.computers.iter_mut().find(|own| own.info.id == info.id) {
                Some(known) => known.info = info,
                None => self.computers.push(Computer::new(info)),
            }
        }
        if !self.windows.is_empty() {
            self.call(panel);
        }
        self.begin_files(panel);
    }

    fn call(&mut self, panel: &mut Panel) {
        for other in self.computers[1..].iter_mut().filter(|other| other.line.is_none()) {
            other.line = Some(panel.call(&other.info.id));
        }
    }

    /// A window is gone, or knows nothing anymore of what it showed.
    fn unwatch(&mut self, panel: &Panel, view: u64) {
        for other in &mut self.computers[1..] {
            let line = other.open_line();
            for relay in other.relays.extract_if(.., |relay| relay.by.0 == view) {
                if let Some(line) = line {
                    panel.say(line, &ViewMessage::Unwatch { stream: relay.there });
                }
            }
        }
    }
}

impl<S: State, A> Computer<S, A> {
    fn new(info: ComputerInfo) -> Self {
        Self {
            info,
            state: S::default(),
            away: Some(Away::Connecting),
            streams: BTreeMap::new(),
            line: None,
            open: false,
            asked: HashMap::new(),
            last: 0,
            relays: Vec::new(),
            looks: HashSet::new(),
            seen: HashMap::new(),
        }
    }

    /// What there is to know of what a window looks at, as last heard. `None` until it is.
    pub fn seen(&self, look: &S::Look) -> Option<&S::Seen> {
        self.seen.get(look)
    }

    fn tell_looks<C: Serialize>(&self, panel: &Panel) {
        if let Some(line) = self.open_line() {
            panel.tell(line, &Say::<S, C>::Look { looks: self.looks.clone() });
        }
    }

    /// What a window shows this with. 0 for what isn't there.
    pub fn stream(&self, name: &str) -> u32 {
        self.streams.get(name).copied().unwrap_or_default()
    }

    /// Why nothing can be done there: a title and a message.
    pub fn why_not(&self, lang: &str, panel: &str) -> Option<(String, String)> {
        let connecting = Loss::Away { why: Trouble::Unreachable { detail: String::new() } };
        let why = match self.away.as_ref()? {
            Away::Connecting => &connecting,
            Away::Lost(why) => why,
        };
        Some(why.say(lang, panel, &self.info.name))
    }

    /// The line, while something can be said on it.
    fn open_line(&self) -> Option<u64> {
        self.line.filter(|_| self.open)
    }

    /// The line is there, so everything that windows here show is asked for.
    fn begin<C: Serialize>(&mut self, panel: &Panel) {
        self.open = true;
        let Some(line) = self.line else { return };
        for name in panel.missing_pictures() {
            panel.say(line, &ViewMessage::AskPicture { name: name.into() });
        }
        for relay in &mut self.relays {
            self.last += 1;
            relay.there = self.last;
            relay.begin::<S, C>(panel, line);
        }
        if !self.looks.is_empty() {
            self.tell_looks::<C>(panel);
        }
    }

    /// What a window said about something there.
    fn on_window<C: Serialize>(&mut self, panel: &Panel, by: Watcher, name: String, lang: &str, message: ViewMessage) {
        let line = self.open_line();
        let known = self.relays.iter().position(|relay| relay.by == by);
        if matches!(message, ViewMessage::Unwatch { .. }) {
            if let Some(place) = known {
                let relay = self.relays.swap_remove(place);
                if let Some(line) = line {
                    panel.say(line, &ViewMessage::Unwatch { stream: relay.there });
                }
            }
            return;
        }
        let Some(place) = known else {
            // Nothing is said of one before how large it is
            let ViewMessage::Resize { cols, rows, .. } = message else { return };
            self.last += 1;
            let relay = Relay { by, name, there: self.last, lang: lang.into(), size: (cols, rows) };
            if let Some(line) = line {
                relay.begin::<S, C>(panel, line);
            }
            return self.relays.push(relay);
        };
        let relay = &mut self.relays[place];
        if let ViewMessage::Resize { cols, rows, .. } = message {
            relay.size = (cols, rows);
        }
        let Some(line) = line else { return };
        let stream = relay.there;
        panel.say(
            line,
            &match message {
                ViewMessage::Resize { cols, rows, .. } => ViewMessage::Resize { stream, cols, rows },
                ViewMessage::Drawn { bytes, .. } => ViewMessage::Drawn { stream, bytes },
                ViewMessage::Answer { text, .. } => ViewMessage::Answer { stream, text },
                _ => return,
            },
        );
    }

    fn typed(&self, panel: &Panel, by: Watcher, bytes: &[u8]) {
        if let (Some(line), Some(relay)) = (self.open_line(), self.relays.iter().find(|relay| relay.by == by)) {
            panel.stream(line, relay.there, bytes);
        }
    }

    /// What's on a stream there, for the window that shows it. Nothing at all means it ended.
    fn printed(&mut self, panel: &Panel, there: u32, bytes: &[u8]) {
        let Some(place) = self.relays.iter().position(|relay| relay.there == there) else { return };
        let (view, stream) = self.relays[place].by;
        if bytes.is_empty() {
            panel.end_stream(view, stream);
            self.relays.swap_remove(place);
        } else {
            panel.stream(view, stream, bytes);
        }
    }

    /// It isn't one of the group anymore, or nobody looks.
    fn leave(&mut self, panel: &mut Panel) {
        for relay in self.relays.drain(..) {
            panel.end_stream(relay.by.0, relay.by.1);
        }
        if let Some(line) = self.line.take() {
            panel.hang_up(line);
            (self.open, self.away) = (false, Some(Away::Connecting));
            self.asked.clear();
        }
    }
}

impl Relay {
    fn begin<S: State, C: Serialize>(&self, panel: &Panel, line: u64) {
        let stream = self.there;
        panel.tell(line, &Say::<S, C>::Show { stream, name: self.name.clone(), lang: self.lang.clone() });
        let (cols, rows) = self.size;
        panel.say(line, &ViewMessage::Resize { stream, cols, rows });
    }
}

/// The stream that a window's message is about.
fn stream_of(message: &ViewMessage) -> Option<u32> {
    match message {
        ViewMessage::Resize { stream, .. }
        | ViewMessage::Drawn { stream, .. }
        | ViewMessage::Answer { stream, .. }
        | ViewMessage::Screen { stream, .. }
        | ViewMessage::Unwatch { stream } => Some(*stream),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_not_known_keeps_its_place_in_an_order() {
        let keys = |text: &str| text.split(' ').map(String::from).collect::<Vec<_>>();
        let kept = |key: &str| key.starts_with('x');
        assert_eq!(keep_places(keys("b a"), &keys("x1 a x2 gone b x3"), kept), keys("x1 b x3 a x2"));
    }

    #[test]
    fn a_windows_words_travel_as_they_are() {
        #[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
        struct Own;
        impl State for Own {
            type Look = ();
            type Seen = ();
            fn streams(&self) -> impl Iterator<Item = &str> {
                std::iter::empty()
            }
        }
        type Said = Say<Own, u32>;
        let said = ViewMessage::Drawn { stream: 3, bytes: 9 };
        let text = serde_json::to_string(&Said::Window(said.clone())).unwrap();
        assert_eq!(text, serde_json::to_string(&said).unwrap());
        assert!(matches!(serde_json::from_str(&text).unwrap(), Said::Window(read) if read == said));
        assert!(matches!(serde_json::from_str(r#"{"is":"do","ask":1,"change":4}"#).unwrap(), Said::Do { change: 4, .. }));
    }
}
