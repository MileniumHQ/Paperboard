//! A script while it's here: it's started, and again when it ends, until someone turns it off.
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use paper::{
    ConsoleLineType,
    console::Console,
    keep::{Ask, Found, Heard, Hearing, Kept, Tell},
    problem::Problem,
};
use tokio::{sync::mpsc::UnboundedSender, time::timeout};

use crate::{
    WORDS, language, problem,
    saved::{self, Script},
    words::{Shown, Status, Trouble},
};

/// How long it waits before the first time that it starts again. It's twice as long each time after that.
const FIRST_WAIT: Duration = Duration::from_secs(5);
const LONGEST_WAIT: Duration = Duration::from_secs(5 * 60);
/// One that ran for this long works.
pub const STEADY: Duration = Duration::from_secs(60);
/// How long one has to end when it's asked to, in seconds.
const END: u32 = 10;
/// How long a keeper has to say what it holds.
const ANSWER: Duration = Duration::from_secs(3);
/// The longest line, in bytes.
const LONGEST: usize = 64 * 1024;
/// How many times it has to fail before that's said outside of this panel.
const TOLD: u32 = 3;

pub enum News {
    /// Where programs are looked for was found out.
    Path(OsString),
    Heard(Heard),
}

/// What happened to a script: its ID, and which of its runs that was in.
pub type Told = (String, u64, News);

/// What there is to do about one after something happened.
#[derive(Debug, PartialEq)]
pub enum Next {
    Nothing,
    /// What's in `about` is different, which is to be kept.
    Save,
    /// It's gone.
    Delete,
}

pub struct Life {
    pub about: Script,
    /// The folder with all of them.
    folder: PathBuf,
    pub status: Status,
    pub trouble: Option<Trouble>,
    pub console: Console,
    /// The start of a line whose end is still to come.
    rest: Vec<u8>,
    kept: Option<Kept>,
    /// Counts its runs, so that news of an earlier one is told apart.
    run: u64,
    since: u64,
    began: Instant,
    /// How many times it failed one after another.
    failed: u32,
    again: Option<Instant>,
    /// Once it has ended.
    delete: bool,
    restart: bool,
    news: UnboundedSender<Told>,
}

/// In milliseconds since 1970.
pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

impl Life {
    pub fn new(about: Script, folder: &Path, news: UnboundedSender<Told>) -> Self {
        Self {
            about,
            folder: folder.into(),
            status: Status::Off,
            trouble: None,
            console: Console::default(),
            rest: Vec::new(),
            kept: None,
            run: 0,
            since: 0,
            began: Instant::now(),
            failed: 0,
            again: None,
            delete: false,
            restart: false,
            news,
        }
    }

    pub fn own_folder(&self) -> PathBuf {
        self.folder.join(&self.about.id)
    }

    pub fn shown(&self) -> Shown {
        Shown {
            id: self.about.id.clone(),
            about: self.about.clone(),
            folder: self.own_folder().display().to_string(),
            status: self.status,
            since: self.since,
            trouble: self.trouble.clone(),
        }
    }

    /// How long it has been running.
    pub fn runs_for(&self) -> Option<Duration> {
        (self.status == Status::Running).then(|| self.began.elapsed())
    }

    /// It failed so often that someone should know.
    pub fn is_failing(&self) -> bool {
        self.failed >= TOLD
    }

    /// The next time that something is to be done about it by itself.
    pub fn due(&self) -> Option<Instant> {
        let is_new = self.failed > 0 || !self.about.steady;
        self.again.or_else(|| (is_new && self.status == Status::Running).then(|| self.began + STEADY))
    }

    /// It's time for whatever is due.
    pub fn on_time(&mut self, papercrane: &Path) -> Next {
        if self.again.is_some_and(|again| again <= Instant::now()) {
            self.start(papercrane);
        }
        if self.runs_for().is_some_and(|time| time >= STEADY) {
            (self.failed, self.trouble) = (0, None);
            if !std::mem::replace(&mut self.about.steady, true) {
                return Next::Save;
            }
        }
        Next::Nothing
    }

    /// Goes on with the program that it had when this panel last ran, or starts it.
    pub async fn go_on(&mut self, papercrane: &Path) {
        match self.find().await {
            Ok(true) if !self.about.on => self.stop(),
            Ok(true) => {}
            Ok(false) if self.about.on => self.start(papercrane),
            Ok(false) => {}
            // It may still run, and another one beside it would be worse
            Err(why) => {
                (self.status, self.trouble) = (Status::Done, Some(Trouble::Unstarted { why: why.clone() }));
                self.console.add(ConsoleLineType::Error, &why);
            }
        }
    }

    async fn find(&mut self) -> Result<bool, String> {
        let Found::Runs(kept, mut hearing) = Kept::find(&self.about.id).await.map_err(|error| error.to_string())? else { return Ok(false) };
        loop {
            match timeout(ANSWER, hearing.next()).await.map_err(|error| error.to_string())? {
                Some(Heard::Told(Tell::Now { note, .. })) => {
                    self.since = note.parse().unwrap_or_else(|_| now());
                    self.began = Instant::now().checked_sub(Duration::from_millis(now().saturating_sub(self.since))).unwrap_or_else(Instant::now);
                    break;
                }
                Some(Heard::Printed(bytes)) => self.printed(&bytes),
                Some(Heard::Told(_)) => {}
                Some(Heard::Failed(why)) => return Err(why),
                None => return Err("its keeper said nothing".into()),
            }
        }
        self.status = Status::Running;
        self.have(kept, hearing);
        Ok(true)
    }

    fn have(&mut self, kept: Kept, mut hearing: Hearing) {
        self.kept = Some(kept);
        let (news, id, run) = (self.news.clone(), self.about.id.clone(), self.run);
        tokio::spawn(async move {
            while let Some(heard) = hearing.next().await {
                if news.send((id.clone(), run, News::Heard(heard))).is_err() {
                    return;
                }
            }
        });
    }

    /// Starts it, unless it runs. Where programs are is looked up each time: what was missing may be there by now.
    pub fn start(&mut self, papercrane: &Path) {
        if !matches!(self.status, Status::Off | Status::Waiting | Status::Done) {
            return;
        }
        self.run += 1;
        (self.status, self.again) = (Status::Starting, None);
        let (news, id, run, papercrane) = (self.news.clone(), self.about.id.clone(), self.run, papercrane.to_path_buf());
        tokio::spawn(async move {
            let path = language::path(&papercrane).await;
            // quiet: fails only when the panel itself is ending
            let _ = news.send((id, run, News::Path(path)));
        });
    }

    fn begin(&mut self, path: &OsString, lang: &str) -> Result<(), Problem> {
        let folder = self.own_folder();
        if !folder.join(&self.about.file).is_file() {
            return Err(problem("noFile").with("file", &self.about.file));
        }
        let language = language::of(&self.about.file).ok_or_else(|| problem("badFile").with("file", &self.about.file))?;
        let (mut command, runner) = language.command(&folder, &self.about.file, path)?;
        saved::prepare(&folder, &self.about)?;
        // For `papercrane` and the client, wherever Paperboard keeps its files
        command.env("PAPERBOARD_DIR", paper::place::home()?);
        let (kept, hearing) = Kept::start(&self.about.id, &command, None)?;
        (self.since, self.began) = (now(), Instant::now());
        kept.ask(&Ask::Note { text: self.since.to_string() });
        self.console.add(ConsoleLineType::Info, &WORDS.get(lang, "log.started", &[("program", &runner)]));
        self.status = Status::Running;
        self.have(kept, hearing);
        Ok(())
    }

    /// Ends it, and it stays so.
    pub fn stop(&mut self) {
        self.again = None;
        (self.failed, self.trouble) = (0, None);
        match &self.kept {
            Some(kept) => {
                kept.ask(&Ask::End { within: END });
                self.status = Status::Stopping;
            }
            None => {
                self.run += 1;
                self.status = Status::Off;
            }
        }
    }

    /// Starts it anew, whatever it does now.
    pub fn restart(&mut self, papercrane: &Path) {
        self.stop();
        if self.status == Status::Off { self.start(papercrane) } else { self.restart = true }
    }

    /// True when it can be deleted now. Otherwise `Next::Delete` comes once it has ended.
    pub fn is_to_go(&mut self) -> bool {
        self.stop();
        self.delete = true;
        self.status == Status::Off
    }

    pub fn hear(&mut self, run: u64, news: News, papercrane: &Path, lang: &str) -> Next {
        if run != self.run {
            return Next::Nothing;
        }
        match news {
            News::Path(path) => {
                if let Err(why) = self.begin(&path, lang) {
                    self.fail(Trouble::Unstarted { why: why.say(lang) }, lang);
                }
            }
            News::Heard(Heard::Printed(bytes)) => self.printed(&bytes),
            News::Heard(Heard::Told(Tell::Ended { code })) => return self.ended(code, papercrane, lang),
            News::Heard(Heard::Told(_)) => {}
            News::Heard(Heard::Failed(why)) => {
                self.kept = None;
                if let Some(next) = self.wanted(papercrane) {
                    return next;
                }
                self.fail(Trouble::Unstarted { why }, lang);
            }
        }
        Next::Nothing
    }

    /// It ended because someone wanted that.
    fn wanted(&mut self, papercrane: &Path) -> Option<Next> {
        if self.status != Status::Stopping {
            return None;
        }
        self.status = Status::Off;
        if self.delete {
            return Some(Next::Delete);
        }
        // Someone may have changed their mind meanwhile
        if std::mem::take(&mut self.restart) || self.about.on {
            self.start(papercrane);
        }
        Some(Next::Nothing)
    }

    fn ended(&mut self, code: u32, papercrane: &Path, lang: &str) -> Next {
        let was_steady = self.runs_for().is_some_and(|time| time >= STEADY);
        self.kept = None;
        let rest = std::mem::take(&mut self.rest);
        self.line(&rest);
        if let Some(next) = self.wanted(papercrane) {
            self.console.add(ConsoleLineType::Info, &WORDS.get(lang, "log.stopped", &[]));
            return next;
        }
        if code == 0 && !was_steady && !self.about.steady {
            self.console.add(ConsoleLineType::Info, &WORDS.get(lang, "log.done", &[]));
            (self.status, self.trouble, self.failed, self.about.on) = (Status::Done, None, 0, false);
            return Next::Save;
        }
        if was_steady {
            self.failed = 0;
        }
        self.fail(Trouble::Ended { code }, lang);
        Next::Nothing
    }

    fn fail(&mut self, trouble: Trouble, lang: &str) {
        let wait = FIRST_WAIT.saturating_mul(2u32.saturating_pow(self.failed)).min(LONGEST_WAIT);
        self.failed += 1;
        let why = trouble.problem().say(lang);
        self.console.add(ConsoleLineType::Error, &WORDS.get(lang, "log.again", &[("why", &why), ("count", &wait.as_secs())]));
        (self.status, self.trouble, self.again) = (Status::Waiting, Some(trouble), Some(Instant::now() + wait));
    }

    fn printed(&mut self, bytes: &[u8]) {
        self.rest.extend(bytes);
        while let Some(end) = self.rest.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.rest.drain(..=end).collect();
            self.line(&line);
        }
        if self.rest.len() > LONGEST {
            let line = std::mem::take(&mut self.rest);
            self.line(&line);
        }
    }

    fn line(&self, line: &[u8]) {
        let line = String::from_utf8_lossy(line);
        let line = line.trim_end();
        if !line.is_empty() {
            self.console.add(ConsoleLineType::Output, line);
        }
    }
}

/// Ends what runs for a script that isn't here anymore.
pub async fn end(name: &str) -> std::io::Result<()> {
    if let Found::Runs(kept, mut hearing) = Kept::find(name).await? {
        kept.ask(&Ask::End { within: END });
        tokio::spawn(async move { while hearing.next().await.is_some() {} });
    }
    Ok(())
}
