//! Scripts that go on without anyone: each computer's are kept in a folder there, started with Paperboard, and shown with
//! what they do, how they're doing and who made them. Agents write them, over MCP, or someone adds a file.
mod blocks;
mod icon;
mod language;
mod life;
mod page;
mod saved;
mod words;

use std::{
    collections::{HashMap, HashSet},
    env,
    path::PathBuf,
    time::{Duration, Instant},
};

use paper::{
    FilesOffered, Node, ViewMessage, Words,
    blocks::Blocks,
    everywhere::{Asked, Asker, Everywhere, News as Far, offered, place_of},
    keep::Kept,
    panel::{Event, Panel},
    place,
    problem::Problem,
};
use serde_json::Value;
use tokio::{
    sync::mpsc::{self, UnboundedReceiver, UnboundedSender},
    time::sleep_until,
};

pub use self::page::{Act, Place};
use self::{
    blocks::{Wait, offer},
    language::Language,
    life::{Life, Next, Told, now},
    page::{Dialog, Read, Then, find},
    saved::Script,
    words::{Change, Lost, State},
};
use crate::{Page, WORDS, Window};

/// What other computers call this panel.
const NAME: &str = "Settings";
/// The folder with all of them, among the files of Settings.
const FOLDER: &str = "scripts";
/// How often it looks for what someone did in the folder, while a window shows it.
const LOOK: Duration = Duration::from_secs(5);

fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

/// What a script or a file has to say, or that something is due.
pub enum News {
    Told(Told),
    Read(Read),
    Time,
}

pub struct Scripts {
    all: Everywhere<State, Change, Then>,
    blocks: Blocks,
    /// With all of them.
    folder: PathBuf,
    papercrane: PathBuf,
    lives: Vec<Life>,
    lost: Vec<(String, Problem)>,
    waits: Vec<Wait>,
    /// The IDs that whoever listens to `value.scripts` knows of.
    told: Vec<Value>,
    /// What was said to be failing, until it works again.
    failing: HashSet<String>,
    /// A window shows them.
    shown: bool,
    /// The next time that something is to be done.
    due: Option<Instant>,
    tell: UnboundedSender<Told>,
    tells: UnboundedReceiver<Told>,
    read: UnboundedSender<Read>,
    reads: UnboundedReceiver<Read>,
}

fn life_of<'a>(lives: &'a mut [Life], id: &str) -> Result<&'a mut Life, Problem> {
    lives.iter_mut().find(|own| own.about.id == id).ok_or_else(|| problem("gone"))
}

impl Scripts {
    /// Goes on with those that are on.
    pub async fn new(panel: &mut Panel) -> Self {
        let ((tell, tells), (read, reads)) = (mpsc::unbounded_channel(), mpsc::unbounded_channel());
        let mut own = Self {
            all: Everywhere::new(panel, NAME, &WORDS),
            blocks: Blocks::default(),
            folder: Panel::data().join(FOLDER),
            papercrane: env::var_os(place::KEEPER_VAR).expect("Paperboard starts this program").into(),
            lives: Vec::new(),
            lost: Vec::new(),
            waits: Vec::new(),
            told: Vec::new(),
            failing: HashSet::new(),
            shown: false,
            due: None,
            tell,
            tells,
            read,
            reads,
        };
        own.look();
        for life in &mut own.lives {
            life.go_on(&own.papercrane).await;
        }
        if let Err(error) = own.end_others().await {
            eprintln!("what runs for scripts that aren't here anymore can't be ended: {error}");
        }
        own
    }

    async fn end_others(&self) -> std::io::Result<()> {
        for name in Kept::names()?.into_iter().filter(|name| self.lives.iter().all(|life| life.about.id != *name)) {
            life::end(&name).await?;
        }
        Ok(())
    }

    /// The next thing to give to `on_news`.
    pub async fn next(&mut self) -> News {
        let due = self.due;
        tokio::select! {
            Some(told) = self.tells.recv() => News::Told(told),
            Some(read) = self.reads.recv() => News::Read(read),
            () = sleep_until(due.unwrap_or_else(Instant::now).into()), if due.is_some() => News::Time,
        }
    }

    pub fn on_news(&mut self, panel: &mut Panel, windows: &mut HashMap<u64, Window>, news: News) {
        match news {
            News::Told((id, run, news)) => {
                if let Some(life) = self.lives.iter_mut().find(|own| own.about.id == id) {
                    let next = life.hear(run, news, &self.papercrane, &self.all.lang);
                    self.follow(panel, &id, &next);
                }
            }
            News::Read(read) => self.on_read(panel, windows, read),
            News::Time => self.on_time(panel),
        }
    }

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

    fn on_time(&mut self, panel: &mut Panel) {
        if self.shown {
            self.look();
        }
        let ids: Vec<_> = self.lives.iter().map(|own| own.about.id.clone()).collect();
        for id in ids {
            let Some(life) = self.lives.iter_mut().find(|own| own.about.id == id) else { continue };
            let next = life.on_time(&self.papercrane);
            self.follow(panel, &id, &next);
        }
    }

    fn follow(&mut self, panel: &mut Panel, id: &str, next: &Next) {
        let Some(place) = self.lives.iter().position(|own| own.about.id == id) else { return };
        let key = format!("script/{id}");
        let went = match next {
            Next::Nothing => Ok(()),
            Next::Save => saved::save(&self.folder, &self.lives[place].about),
            Next::Delete => {
                self.lives.remove(place);
                panel.reports().fixed(&key);
                // Someone may have deleted the folder themselves
                if self.folder.join(id).exists() { saved::delete(&self.folder, id) } else { Ok(()) }
            }
        };
        if let Err(why) = went {
            let title = Words::from(&problem("notKept"));
            panel.reports().wrong(&key, title, &why);
        }
    }

    /// Says how things are here now, to the other computers too.
    fn publish(&mut self, panel: &Panel) {
        let lost = self.lost.iter().map(|(folder, why)| Lost { folder: folder.clone(), why: why.say(&self.all.lang) }).collect();
        let state = State { scripts: self.lives.iter().map(Life::shown).collect(), lost };
        self.all.own_is(panel, state);
        let told: Vec<_> = self.lives.iter().map(|own| blocks::told(own, &self.all.lang)).collect();
        if told != self.told {
            self.told = told;
            self.blocks.changed("", "scripts");
        }
    }

    /// Something may be different, so everyone who shows it hears so.
    pub fn settle(&mut self, panel: &mut Panel, windows: &mut HashMap<u64, Window>) {
        for (view, then, _) in self.all.undone() {
            if let Some(window) = windows.get_mut(&view) {
                window.scripts.undone(&then);
            }
        }
        for life in &self.lives {
            let key = format!("script/{}", life.about.id);
            match &life.trouble {
                Some(trouble) if life.is_failing() && !self.failing.contains(&key) => {
                    let title = Words::from(&problem("failing").with("title", &life.about.title));
                    panel.reports().wrong(&key, title, &trouble.problem());
                    self.failing.insert(key);
                }
                None if self.failing.remove(&key) => panel.reports().fixed(&key),
                _ => {}
            }
        }
        let was_shown = std::mem::replace(&mut self.shown, windows.values().any(|own| own.page == Page::Scripts));
        if self.shown && !was_shown {
            self.look();
        }
        self.publish(panel);
        panel.keep_running(self.lives.iter().any(|own| own.about.on));
        windows.values_mut().for_each(|window| window.scripts.settle(self.all.computers()));
        let waits = self.tell_waiting();
        let look = self.shown.then(|| Instant::now() + LOOK);
        self.due = self.lives.iter().filter_map(Life::due).chain(waits).chain(look).min();
    }

    pub fn list(&self, window: &Window) -> Vec<Node> {
        page::list(window, self.all.computers())
    }

    /// What's over the list.
    pub fn over(&self, window: &Window) -> Vec<Node> {
        let computers = self.all.computers();
        page::menu(window, computers).into_iter().chain(page::dialog(window, computers)).collect()
    }

    /// Gives back what isn't about scripts.
    pub fn hear(&mut self, panel: &mut Panel, windows: &mut HashMap<u64, Window>, event: Event) -> Option<Event> {
        match self.all.hear(panel, event) {
            Far::Do { asker, change } => {
                let lang = self.all.lang.clone();
                let went = self.change(panel, change).map_err(|why| why.say(&lang));
                self.did(panel, windows, asker, went);
            }
            Far::Done { view, then, .. } => done(windows, view, &then),
            Far::Event(Event::Blocks(said)) => {
                // An agent may have changed something in the folder just now
                self.look();
                if let Some(call) = self.blocks.hear(said, |_| offer(&self.lives)) {
                    self.answer(panel, call);
                }
            }
            Far::Event(event) => return Some(event),
            _ => {}
        }
        None
    }

    /// Does it here.
    fn change(&mut self, panel: &mut Panel, change: Change) -> Result<Value, Problem> {
        match change {
            Change::Add { about, code } => {
                let about = saved::add(&self.folder, Script { on: false, steady: false, created: now(), ..about }, &code)?;
                let id = about.id.clone();
                self.lives.push(Life::new(about, &self.folder, self.tell.clone()));
                return Ok(id.into());
            }
            Change::Describe { id, title, icon, description, made_by } => {
                let life = life_of(&mut self.lives, &id)?;
                let icon = if icon == life.about.icon { icon } else { icon::check(&icon)? };
                let mut about = Script { title, icon, description, made_by, ..life.about.clone() };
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
                    panel.reports().fixed(&format!("script/{id}"));
                }
            }
        }
        Ok(Value::Null)
    }

    fn did(&mut self, panel: &Panel, windows: &mut HashMap<u64, Window>, asker: Asker<Then>, went: Result<Value, String>) {
        self.publish(panel);
        if let Some((view, then, _)) = self.all.did(panel, asker, went) {
            done(windows, view, &then);
        }
    }

    pub fn act(&mut self, panel: &mut Panel, windows: &mut HashMap<u64, Window>, view: u64, act: Act, value: Value) {
        let Some(window) = windows.get_mut(&view) else { return };
        let own = &mut window.scripts;
        own.menu = None;
        let text = || value.as_str().unwrap_or_default().to_string();
        let (computer, change, title, then) = match act {
            Act::Menu(script) => return own.menu = Some(script),
            Act::CloseMenu => return,
            Act::Describe(script) => {
                if let Some((_, shown)) = find(self.all.computers(), &script) {
                    own.dialog = Some(Dialog::of(script, &shown.about));
                }
                return;
            }
            Act::AskDelete(script) => return own.dialog = Some(Dialog::Delete { script, waits: false }),
            Act::CloseDialog => return own.close_dialog(),
            Act::Pick => return self.pick(panel, view, window, value),
            Act::Title => return own.write(|own| own.title = text()),
            Act::Icon => return own.write(|own| own.icon = text()),
            Act::Description => return own.write(|own| own.description = text()),
            Act::MadeBy => return own.write(|own| own.made_by = text()),
            Act::RunsOn => return own.write(|own| own.computer = text()),
            Act::Turn(script) => {
                let (computer, id) = place_of(&script);
                let on = value == true;
                let title = if on { "scripts.failed.start" } else { "scripts.failed.stop" };
                (computer.to_string(), Change::Turn { id: id.into(), on }, title, Then::Nothing)
            }
            Act::Restart(script) => {
                let (computer, id) = place_of(&script);
                (computer.to_string(), Change::Restart { id: id.into() }, "scripts.failed.start", Then::Nothing)
            }
            Act::Do => {
                let Some((computer, change, title)) = own.wanted() else { return };
                (computer, change, title, Then::Close)
            }
        };
        // The computer that it's on does it
        let Some(place) = self.all.place_of(&computer) else { return };
        let (title, lang) = (window.say(title), window.lang.clone());
        if let Some((asker, change)) = self.all.ask(panel, place, change, Asked { view, title, then }) {
            let went = self.change(panel, change).map_err(|why| why.say(&lang));
            self.did(panel, windows, asker, went);
        }
    }

    /// Reads a file that someone chose in a window.
    fn pick(&self, panel: &Panel, view: u64, window: &mut Window, value: Value) {
        let Ok(files) = serde_json::from_value::<FilesOffered>(value) else { return };
        let Some(file) = files.files.first().filter(|_| !window.scripts.reads) else { return };
        window.scripts.reads = true;
        let name = file.path.rsplit('/').next().unwrap_or_default().to_string();
        let refused = match language::of(&name) {
            None => Some(problem("noLanguage").with("file", &name).with("languages", language::ALL.map(|own: Language| own.name).join(", "))),
            Some(_) if file.size > saved::LARGEST => Some(problem("tooLarge")),
            Some(_) => None,
        };
        let (fetcher, from) = (panel.fetcher(), offered(&panel.own().id, view, &file.file));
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

    fn on_read(&self, panel: &Panel, windows: &mut HashMap<u64, Window>, read: Read) {
        panel.say(read.view, &ViewMessage::Taken { offer: read.offer, undone: false, why: String::new() });
        let Some(window) = windows.get_mut(&read.view) else { return };
        window.scripts.reads = false;
        match read.code {
            Ok(code) => window.scripts.dialog = Some(Dialog::new(&panel.own().id, read.name, code)),
            Err(why) => self.all.toast(panel, read.view, "scripts.failed.read", why),
        }
    }
}

/// What a window wanted is done.
fn done(windows: &mut HashMap<u64, Window>, view: u64, then: &Then) {
    if let Some(window) = windows.get_mut(&view) {
        window.scripts.done(then);
    }
}
