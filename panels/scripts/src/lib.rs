//! Scripts that go on without anyone: each computer's are kept in a folder there, started with Paperboard, and shown with
//! what they do, how they're doing and who made them. Agents write them, over MCP, or someone adds a file.
mod blocks;
mod language;
mod life;
mod saved;
mod window;
mod words;

use std::{
    collections::{HashMap, HashSet},
    env, io,
    path::PathBuf,
    process::ExitCode,
    sync::LazyLock,
    time::{Duration, Instant},
};

use paper::{
    FilesOffered, ViewMessage, Words,
    blocks::Blocks,
    console,
    everywhere::{Asked, Asker, Everywhere, News, offered, place_of},
    keep::Kept,
    lang::Strings,
    panel::{Event, Panel},
    place,
    problem::Problem,
    strings,
};
use serde_json::Value;
use tokio::{sync::mpsc, time::sleep_until};

use crate::{
    blocks::{Wait, offer},
    language::Language,
    life::{Life, Next, Told, now},
    saved::Script,
    window::{Act, Dialog, Read, Then, Window, find},
    words::{Change, Lost, State},
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// What other computers call this panel.
const NAME: &str = "Scripts";
/// How often it looks for what someone did in the folder, while a window shows it.
const LOOK: Duration = Duration::from_secs(5);

fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

pub struct Scripts {
    panel: Panel,
    all: Everywhere<State, Change, Then>,
    windows: HashMap<u64, Window>,
    logos: HashMap<&'static str, String>,
    blocks: Blocks,
    /// With all of them.
    folder: PathBuf,
    papercrane: PathBuf,
    lives: Vec<Life>,
    lost: Vec<(String, Problem)>,
    waits: Vec<Wait>,
    /// The IDs that whoever listens to `value.scripts` knows of.
    told: Vec<String>,
    /// What was said to be failing, until it works again.
    failing: HashSet<String>,
    tell: mpsc::UnboundedSender<Told>,
    read: mpsc::UnboundedSender<Read>,
}

/// Runs it, as `papercrane panel` does.
#[tokio::main(flavor = "current_thread")]
pub async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> io::Result<()> {
    let (tell, mut told) = mpsc::unbounded_channel();
    let (read, mut files) = mpsc::unbounded_channel();
    let mut panel = Panel::connect().await?;
    let logos = language::ALL.iter().map(|own| (own.id, panel.picture(own.logo))).collect();
    let papercrane = env::var_os(place::KEEPER_VAR).ok_or_else(|| io::Error::other("Paperboard starts this program"))?;
    let mut own = Scripts {
        all: Everywhere::new(&panel, NAME, &WORDS),
        panel,
        windows: HashMap::new(),
        logos,
        blocks: Blocks::default(),
        folder: Panel::data(),
        papercrane: papercrane.into(),
        lives: Vec::new(),
        lost: Vec::new(),
        waits: Vec::new(),
        told: Vec::new(),
        failing: HashSet::new(),
        tell,
        read,
    };
    own.look();
    for life in &mut own.lives {
        life.go_on(&own.papercrane).await;
    }
    for name in Kept::names()? {
        if own.lives.iter().all(|life| life.about.id != name) {
            life::end(&name).await?;
        }
    }
    loop {
        let waits = own.settle();
        let look = (!own.windows.is_empty()).then(|| Instant::now() + LOOK);
        let due = own.lives.iter().filter_map(Life::due).chain(waits).chain(look).min();
        tokio::select! {
            event = own.panel.next() => match event {
                Some(event) => own.on_event(event),
                None => return Ok(()),
            },
            Some((id, run, news)) = told.recv() => own.on_told(&id, run, news),
            Some(read) = files.recv() => own.on_read(read),
            () = sleep_until(due.unwrap_or_else(Instant::now).into()), if due.is_some() => own.on_time(),
        }
    }
}

/// What it's for, as other panels say in their `manifest.json`.
pub fn description() -> Words {
    WORDS.langs().map(|lang| (lang.into(), WORDS.get(lang, "panel", &[]))).collect()
}

fn life_of<'a>(lives: &'a mut [Life], id: &str) -> Result<&'a mut Life, Problem> {
    lives.iter_mut().find(|own| own.about.id == id).ok_or_else(|| problem("gone"))
}

impl Scripts {
    /// Takes in what's in the folder. What's new there isn't started, and what's gone is ended.
    fn look(&mut self) {
        let (found, lost) = saved::all(&self.folder);
        for (name, why) in lost.iter().filter(|own| !self.lost.contains(own)) {
            eprintln!("{name} can't be read: {why}");
        }
        self.lost = lost;
        let is_there = |id: &str| found.iter().any(|own| own.id == id) || self.lost.iter().any(|(name, _)| name == id || name.is_empty());
        self.lives.retain_mut(|life| is_there(&life.about.id) || !life.is_to_go());
        for script in found {
            match self.lives.iter_mut().find(|own| own.about.id == script.id) {
                // Whether it's on is for this program to say
                Some(life) => life.about = Script { on: life.about.on, steady: life.about.steady, ..script },
                None => self.lives.push(Life::new(script, &self.folder, self.tell.clone())),
            }
        }
    }

    fn on_time(&mut self) {
        if !self.windows.is_empty() {
            self.look();
        }
        let ids: Vec<_> = self.lives.iter().map(|own| own.about.id.clone()).collect();
        for id in ids {
            let Some(life) = self.lives.iter_mut().find(|own| own.about.id == id) else { continue };
            let next = life.on_time(&self.papercrane);
            self.follow(&id, &next);
        }
    }

    fn on_told(&mut self, id: &str, run: u64, news: life::News) {
        let Some(life) = self.lives.iter_mut().find(|own| own.about.id == id) else { return };
        let next = life.hear(run, news, &self.papercrane, &self.all.lang);
        self.follow(id, &next);
    }

    fn follow(&mut self, id: &str, next: &Next) {
        let Some(place) = self.lives.iter().position(|own| own.about.id == id) else { return };
        let key = format!("script/{id}");
        let went = match next {
            Next::Nothing => Ok(()),
            Next::Save => saved::save(&self.folder, &self.lives[place].about),
            Next::Delete => {
                self.lives.remove(place);
                self.panel.reports().fixed(&key);
                // Someone may have deleted the folder themselves
                if self.folder.join(id).exists() { saved::delete(&self.folder, id) } else { Ok(()) }
            }
        };
        if let Err(why) = went {
            let title = Words::from(&problem("notKept"));
            self.panel.reports().wrong(&key, title, &why);
        }
    }

    /// Says how things are here now, to the other computers too.
    fn publish(&mut self) {
        let lost = self.lost.iter().map(|(folder, why)| Lost { folder: folder.clone(), why: why.say(&self.all.lang) }).collect();
        let state = State { scripts: self.lives.iter().map(Life::shown).collect(), lost };
        self.all.own_is(&self.panel, state);
        let ids: Vec<_> = self.lives.iter().map(|own| own.about.id.clone()).collect();
        if ids != self.told {
            self.told = ids;
            self.blocks.changed("", "scripts");
        }
    }

    /// Something may be different, so everyone who shows it hears so. Returns when someone waits to hear more.
    fn settle(&mut self) -> Option<Instant> {
        for (view, then, _) in self.all.undone() {
            if let Some(window) = self.windows.get_mut(&view) {
                window.undone(&then);
            }
        }
        for life in &self.lives {
            let key = format!("script/{}", life.about.id);
            match &life.trouble {
                Some(trouble) if life.is_failing() && !self.failing.contains(&key) => {
                    let title = Words::from(&problem("failing").with("title", &life.about.title));
                    self.panel.reports().wrong(&key, title, &trouble.problem());
                    self.failing.insert(key);
                }
                None if self.failing.remove(&key) => self.panel.reports().fixed(&key),
                _ => {}
            }
        }
        self.publish();
        self.panel.keep_running(self.lives.iter().any(|own| own.about.on));
        for (view, window) in &mut self.windows {
            let root = window.draw(self.all.computers(), &self.logos);
            self.panel.show(*view, root);
        }
        self.tell_waiting()
    }

    fn on_event(&mut self, event: Event) {
        match self.all.hear(&mut self.panel, event) {
            News::Do { asker, change } => {
                let lang = self.all.lang.clone();
                let went = self.change(change).map_err(|why| why.say(&lang));
                self.did(asker, went);
            }
            News::Done { view, then, said } => self.done(view, &then, &said),
            News::Fetch { by, file, lang, .. } => {
                let source = match file.split_once('/') {
                    Some((console::FILE, id)) => self.lives.iter().find(|own| own.about.id == id).map(|own| own.console.source()),
                    _ => None,
                };
                self.all.serve(&self.panel, by, async move { source.ok_or_else(|| problem("gone").say(&lang)) });
            }
            News::Event(Event::Opened { view, lang, .. }) => {
                self.windows.entry(view).or_default().lang = lang;
                self.look();
            }
            News::Event(Event::Closed { view }) => drop(self.windows.remove(&view)),
            News::Event(Event::Said { view, message }) => {
                if let ViewMessage::Act { on, value } = *message {
                    match on.read() {
                        Ok(act) => self.act(view, act, value),
                        Err(error) => eprintln!("not something to do here: {error}"),
                    }
                }
            }
            News::Event(Event::Blocks(said)) => {
                if let Some(call) = self.blocks.hear(said, offer) {
                    // An agent may have changed something in the folder just now
                    self.look();
                    self.answer(call);
                }
            }
            _ => {}
        }
    }

    /// Does it here.
    fn change(&mut self, change: Change) -> Result<Value, Problem> {
        match change {
            Change::Add { about, code } => {
                let about = saved::add(&self.folder, Script { on: false, steady: false, created: now(), ..about }, &code)?;
                let id = about.id.clone();
                self.lives.push(Life::new(about, &self.folder, self.tell.clone()));
                return Ok(id.into());
            }
            Change::Describe { id, title, description, made_by } => {
                let life = life_of(&mut self.lives, &id)?;
                let mut about = Script { title, description, made_by, ..life.about.clone() };
                about.check()?;
                saved::save(&self.folder, &about)?;
                life.about = about;
            }
            Change::Turn { id, on } => {
                let life = life_of(&mut self.lives, &id)?;
                // Also one that's on already can wait to start again
                saved::save(&self.folder, &Script { on, ..life.about.clone() })?;
                life.about.on = on;
                if on { life.start(&self.papercrane) } else { life.stop() }
            }
            Change::Restart { id } => {
                let life = life_of(&mut self.lives, &id)?;
                saved::save(&self.folder, &Script { on: true, ..life.about.clone() })?;
                life.about.on = true;
                life.restart(&self.papercrane);
            }
            Change::Delete { id } => {
                if life_of(&mut self.lives, &id)?.is_to_go() {
                    saved::delete(&self.folder, &id)?;
                    self.lives.retain(|own| own.about.id != id);
                    self.panel.reports().fixed(&format!("script/{id}"));
                }
            }
        }
        Ok(Value::Null)
    }

    fn did(&mut self, asker: Asker<Then>, went: Result<Value, String>) {
        self.publish();
        if let Some((view, then, said)) = self.all.did(&self.panel, asker, went) {
            self.done(view, &then, &said);
        }
    }

    fn done(&mut self, view: u64, then: &Then, said: &Value) {
        if let Some(window) = self.windows.get_mut(&view) {
            window.done(then, said);
        }
    }

    /// Has the computer that a script is on do something with it.
    fn ask(&mut self, view: u64, computer: &str, change: Change, title: &str, then: Then) {
        let Some(place) = self.all.place_of(computer) else { return };
        let title = self.windows.get(&view).map(|own| own.say(title)).unwrap_or_default();
        if let Some((asker, change)) = self.all.ask(&self.panel, place, change, Asked { view, title, then }) {
            let lang = self.windows.get(&view).map_or("en", |own| own.lang.as_str()).to_string();
            let went = self.change(change).map_err(|why| why.say(&lang));
            self.did(asker, went);
        }
    }

    fn act(&mut self, view: u64, act: Act, value: Value) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        window.menu = None;
        let text = || value.as_str().unwrap_or_default().to_string();
        match act {
            Act::Open(script) => window.open = Some(script),
            Act::Home => window.open = None,
            Act::Menu(script) => window.menu = Some(script),
            Act::CloseMenu => {}
            Act::Turn(script) => {
                let (computer, id) = place_of(&script);
                let on = value == true;
                self.ask(view, computer, Change::Turn { id: id.into(), on }, if on { "failed.start" } else { "failed.stop" }, Then::Nothing);
            }
            Act::Restart(script) => {
                let (computer, id) = place_of(&script);
                self.ask(view, computer, Change::Restart { id: id.into() }, "failed.start", Then::Nothing);
            }
            Act::Describe(script) => {
                let Some((_, own)) = find(self.all.computers(), &script) else { return };
                window.dialog = Some(Dialog::of(script, &own.about));
            }
            Act::AskDelete(script) => window.dialog = Some(Dialog::Delete { script, waits: false }),
            Act::CloseDialog => window.close_dialog(),
            Act::Pick => self.pick(view, value),
            Act::Title => window.write(|own| own.title = text()),
            Act::Description => window.write(|own| own.description = text()),
            Act::MadeBy => window.write(|own| own.made_by = text()),
            Act::RunsOn => window.write(|own| own.computer = text()),
            Act::Do => {
                let Some((computer, change, title, then)) = window.wanted() else { return };
                self.ask(view, &computer, change, title, then);
            }
        }
    }

    /// Reads a file that someone chose in a window.
    fn pick(&mut self, view: u64, value: Value) {
        let Some(window) = self.windows.get_mut(&view) else { return };
        let Ok(files) = serde_json::from_value::<FilesOffered>(value) else { return };
        let Some(file) = files.files.first().filter(|_| !window.reads) else { return };
        window.reads = true;
        let name = file.path.rsplit('/').next().unwrap_or_default().to_string();
        let refused = match language::of(&name) {
            None => Some(problem("noLanguage").with("file", &name).with("languages", language::ALL.map(|own: Language| own.name).join(", "))),
            Some(_) if file.size > saved::LARGEST => Some(problem("tooLarge")),
            Some(_) => None,
        };
        let (fetcher, from) = (self.panel.fetcher(), offered(&self.panel.own().id, view, &file.file));
        let (to, lang) = (self.read.clone(), window.lang.clone());
        tokio::spawn(async move {
            let read = async {
                if let Some(why) = refused {
                    return Err(why.say(&lang));
                }
                let bytes = fetcher.get(from, &lang).await?.start(saved::LARGEST as usize).await?;
                String::from_utf8(bytes).map_err(|_| problem("notText").with("file", &name).say(&lang))
            };
            let code = read.await;
            // quiet: fails only when the panel itself is ending
            let _ = to.send(Read { view, offer: files.offer, name, code });
        });
    }

    fn on_read(&mut self, read: Read) {
        self.panel.say(read.view, &ViewMessage::Taken { offer: read.offer, undone: false, why: String::new() });
        let Some(window) = self.windows.get_mut(&read.view) else { return };
        window.reads = false;
        match read.code {
            Ok(code) => window.dialog = Some(Dialog::new(&self.panel.own().id, read.name, code)),
            Err(why) => self.all.toast(&self.panel, read.view, "failed.read", why),
        }
    }
}
