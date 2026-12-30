//! A panel's backups, which the daemon makes and keeps where someone wants them.
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    hash::Hash,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicU32, Ordering::Relaxed},
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::{sync::mpsc, task::JoinSet, time::sleep};

use crate::{
    Action, BackupAt, BackupFile, BackupInfo, BackupNews, BackupPlace, BackupPlaceKind, BackupWant, Control, Direction, Frame, FrameKind, ModalSize, NewPlace,
    Node, PaperButton, PaperButtonVariant, PaperColor, PaperFlex, PaperIcon, PaperModal, PaperSelectMenu, PaperSelectMenuItem, PaperSelector,
    PaperSelectorItem, PaperSettingItem, PaperSpacing, PaperText, PaperTextPreset, link::Sender, message::WORDS, nodes,
};

/// How often something can be backed up by itself, in hours.
pub const HOURS: [u32; 7] = [1, 3, 6, 12, 24, 48, 168];
/// How many can be kept, to choose from, and the most that can.
const KEEPS: [u32; 8] = [1, 2, 3, 5, 7, 10, 14, 30];
pub const MOST: u32 = 100;
/// When a place that couldn't be read is looked at again.
const AGAIN: Duration = Duration::from_secs(5);

/// It can be sent wherever it's needed. The panel has to read its events meanwhile.
#[derive(Clone)]
pub struct Backups {
    sender: Sender,
    next: Arc<AtomicU32>,
    asked: Asked,
}

type Asked = Arc<Mutex<HashMap<u32, mpsc::UnboundedSender<BackupNews>>>>;

/// Why something with a backup didn't work.
#[derive(Clone, Debug, PartialEq)]
pub struct NoBackup {
    /// In the language that was asked for.
    pub why: String,
    /// Where it's kept isn't here right now.
    pub away: bool,
}

/// The backups at one place, or why they can't be read.
pub type Listed = (String, Result<Vec<BackupInfo>, String>);

/// A backup, and the ID of the place it's at.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Version {
    pub place: String,
    pub info: BackupInfo,
}

impl Version {
    pub fn at(&self) -> BackupAt {
        BackupAt { place: self.place.clone(), target: self.info.target.clone(), id: self.info.id.clone() }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Versions {
    /// The last one is first.
    pub all: Vec<Version>,
    /// Where there may be more, and why that can't be read.
    pub unread: Vec<(String, String)>,
}

/// What `Done` brings.
#[derive(Default)]
struct Brought {
    backup: Option<Box<BackupInfo>>,
    left_out: Vec<String>,
    files: Vec<BackupFile>,
    data: Value,
}

impl Backups {
    pub(crate) fn new(sender: Sender) -> Self {
        Self { sender, next: Arc::default(), asked: Asked::default() }
    }

    pub(crate) fn hear(&self, ask: u32, news: BackupNews) {
        let mut asked = self.asked.lock().unwrap_or_else(PoisonError::into_inner);
        let is_over = matches!(news, BackupNews::Done { .. } | BackupNews::Failed { .. });
        if let Some(to) = asked.get(&ask) {
            // quiet: whoever asked doesn't want it anymore, and the daemon hears so
            let _ = to.send(news);
        }
        if is_over {
            asked.remove(&ask);
        }
    }

    /// Asks, and hears all of it. Dropping what's returned stops it.
    async fn ask(&self, want: BackupWant, lang: &str, mut news: impl FnMut(BackupNews)) -> Result<Brought, NoBackup> {
        let ask = self.next.fetch_add(1, Relaxed);
        let (to, mut heard) = mpsc::unbounded_channel();
        self.asked.lock().unwrap_or_else(PoisonError::into_inner).insert(ask, to);
        let _asking = Asking { own: self, ask };
        self.sender.send(Frame::json(FrameKind::Control, 0, &Control::AskBackup { ask, want: Box::new(want), lang: lang.into() }));
        loop {
            match heard.recv().await {
                Some(BackupNews::Done { backup, left_out, files, data }) => return Ok(Brought { backup, left_out, files, data }),
                Some(BackupNews::Failed { why, away }) => return Err(NoBackup { why, away }),
                Some(other) => news(other),
                None => return Err(NoBackup { why: "Paperboard stopped".into(), away: false }),
            }
        }
    }

    /// Makes one, and returns it with what couldn't be read. `want` is a `BackupWant::Make`. `news`
    /// hears `Going` and `Copied`.
    pub async fn make(&self, want: BackupWant, lang: &str, news: impl FnMut(BackupNews)) -> Result<(BackupInfo, Vec<String>), NoBackup> {
        let brought = self.ask(want, lang, news).await?;
        Ok((*brought.backup.unwrap_or_default(), brought.left_out))
    }

    /// Those of a target at every place, or of all of them. `news` hears each place as it's read.
    pub async fn list(&self, target: Option<String>, lang: &str, mut news: impl FnMut(Listed)) -> Result<(), NoBackup> {
        let hear = |own| {
            if let BackupNews::Listed { place, backups, why } = own {
                news((place, why.map_or(Ok(backups), Err)));
            }
        };
        self.ask(BackupWant::List { target }, lang, hear).await.map(drop)
    }

    /// Those of a target or of all, wherever they are. Places that can't be read count when any of `kept` was
    /// there, or when nobody knows where any was.
    pub async fn versions(&self, target: Option<String>, kept: &[String], lang: &str) -> Versions {
        let mut found = Versions::default();
        let went = self
            .list(target, lang, |(place, all)| match all {
                Ok(all) => found.all.extend(all.into_iter().map(|info| Version { place: place.clone(), info })),
                Err(why) => found.unread.push((place, why)),
            })
            .await;
        if let Err(no) = went {
            found.unread.push((String::new(), no.why));
        }
        found.unread.retain(|(place, _)| kept.is_empty() || place.is_empty() || kept.contains(place));
        found.all.sort_by(|a, b| (b.info.made, &b.info.id).cmp(&(a.info.made, &a.info.id)));
        found
    }

    /// Finds `versions` for whoever looks at them, and again for as long as some can't be read. `heard` gets
    /// each. Dropping what's returned ends it.
    pub fn follow(&self, target: Option<String>, kept: Vec<String>, lang: String, heard: impl Fn(Versions) + Send + 'static) -> JoinSet<()> {
        let own = self.clone();
        let mut following = JoinSet::new();
        following.spawn(async move {
            loop {
                let versions = own.versions(target.clone(), &kept, &lang).await;
                let is_whole = versions.unread.is_empty();
                heard(versions);
                if is_whole {
                    return;
                }
                sleep(AGAIN).await;
            }
        });
        following
    }

    /// Removes the oldest of a target with this label at a place, until only so many are there.
    pub async fn prune(&self, target: &str, place: &str, label: &str, keep: u32, lang: &str) -> Result<(), NoBackup> {
        let found = self.versions(Some(target.into()), &[place.into()], lang).await;
        let old = found.all.iter().filter(|own| own.place == place && own.info.label.as_deref() == Some(label) && !own.info.damaged);
        for version in old.skip(keep as usize) {
            self.remove(version.at(), lang).await?;
        }
        Ok(())
    }

    /// What's in a folder of one. An empty one is the top.
    pub async fn look(&self, at: BackupAt, folder: String, lang: &str) -> Result<Vec<BackupFile>, NoBackup> {
        Ok(self.ask(BackupWant::Look { at, folder }, lang, drop).await?.files)
    }

    /// Writes files of one into a new folder: these and what's in them, or all when there are none.
    /// Returns which it was, and what the panel had given to it.
    pub async fn bring(
        &self,
        at: BackupAt,
        paths: Vec<String>,
        into: String,
        lang: &str,
        news: impl FnMut(BackupNews),
    ) -> Result<(BackupInfo, Value), NoBackup> {
        let brought = self.ask(BackupWant::Bring { at, paths, into }, lang, news).await?;
        Ok((*brought.backup.unwrap_or_default(), brought.data))
    }

    pub async fn remove(&self, at: BackupAt, lang: &str) -> Result<(), NoBackup> {
        self.ask(BackupWant::Remove { at }, lang, drop).await.map(drop)
    }

    /// How much is at a place, and how much more fits when that's known.
    pub async fn room(&self, place: String, lang: &str) -> Result<(u64, Option<u64>), NoBackup> {
        let mut room = (0, None);
        let hear = |own| {
            if let BackupNews::Room { used, free } = own {
                room = (used, free);
            }
        };
        self.ask(BackupWant::Room { place }, lang, hear).await.map(|_| room)
    }

    /// For Settings: adds a place online for all computers. `browse` hears the address where someone has to
    /// sign in, with a browser on this computer.
    pub async fn add(&self, place: NewPlace, lang: &str, mut browse: impl FnMut(String)) -> Result<(), NoBackup> {
        let hear = |own| {
            if let BackupNews::SignIn { address } = own {
                browse(address);
            }
        };
        self.ask(BackupWant::Add { place }, lang, hear).await.map(drop)
    }

    /// For Settings: takes a place away from all computers. What's there stays.
    pub async fn forget(&self, place: String, lang: &str) -> Result<(), NoBackup> {
        self.ask(BackupWant::Forget { place }, lang, drop).await.map(drop)
    }

    /// Keeps the next ones of a target at a place, or of all that have none of their own.
    pub async fn keep_at(&self, target: Option<String>, place: String, lang: &str) -> Result<(), NoBackup> {
        self.ask(BackupWant::Keep { target, place }, lang, drop).await.map(drop)
    }
}

struct Asking<'a> {
    own: &'a Backups,
    ask: u32,
}

impl Drop for Asking<'_> {
    fn drop(&mut self) {
        if self.own.asked.lock().unwrap_or_else(PoisonError::into_inner).remove(&self.ask).is_some() {
            self.own.sender.send(Frame::json(FrameKind::Control, 0, &Control::StopBackup { ask: self.ask }));
        }
    }
}

/// The backups that someone looks at. They're found again whenever they may be different.
pub struct Looked<L> {
    all: HashMap<L, (u64, Option<Versions>, JoinSet<()>)>,
    last: u64,
}

impl<L> Default for Looked<L> {
    fn default() -> Self {
        Self { all: HashMap::new(), last: 0 }
    }
}

impl<L: Clone + Eq + Hash> Looked<L> {
    /// These are all that anyone looks at now. `find` begins to `follow` those that are new, with a number for `heard`.
    pub fn look(&mut self, looks: HashSet<L>, mut find: impl FnMut(&L, u64) -> JoinSet<()>) {
        self.all.retain(|look, _| looks.contains(look));
        for look in looks {
            if !self.all.contains_key(&look) {
                self.last += 1;
                let following = find(&look, self.last);
                self.all.insert(look, (self.last, None, following));
            }
        }
    }

    pub fn again(&mut self, mut find: impl FnMut(&L, u64) -> JoinSet<()>) {
        for (look, (number, _, following)) in &mut self.all {
            self.last += 1;
            *number = self.last;
            *following = find(look, *number);
        }
    }

    /// An older answer doesn't count. Returns whether this one did.
    pub fn heard(&mut self, look: &L, number: u64, versions: Versions) -> bool {
        let own = self.all.get_mut(look).filter(|own| own.0 == number);
        own.map(|own| own.1 = Some(versions)).is_some()
    }

    pub fn iter(&self) -> impl Iterator<Item = (&L, &Versions)> {
        self.all.iter().filter_map(|(look, own)| Some((look, own.1.as_ref()?)))
    }
}

/// Where the backups of a target are kept from now on, or best would be: somewhere that's still there when this
/// computer breaks, and that `fits`.
pub fn kept_at<'a>(places: &'a [BackupPlace], chosen: &'a BTreeMap<String, String>, target: &str, fits: impl Fn(&BackupPlace) -> bool) -> &'a str {
    let good = |kind| places.iter().find(|own| own.here && own.kind == kind && fits(own)).map(|own| own.id.as_str());
    let shared = || chosen.get("").filter(|id| places.iter().any(|own| own.id == **id && own.here && fits(own)));
    let best = || good(BackupPlaceKind::Disk).or_else(|| good(BackupPlaceKind::Computer)).or_else(|| good(BackupPlaceKind::Service));
    let own = chosen.get(target).filter(|_| !target.is_empty()).or_else(shared).map(String::as_str).or_else(best);
    own.or(places.first().map(|own| own.id.as_str())).unwrap_or_default()
}

/// How something is backed up by itself, to be drawn and changed. What's chosen is sent as text.
pub struct Routine<'a> {
    pub places: &'a [BackupPlace],
    pub at: &'a str,
    pub every_hours: u32,
    pub keep: u32,
}

impl Routine<'_> {
    /// What the backups of `panel` on `computer` are kept at, by the ID of what's chosen in it.
    pub fn chooser(&self, lang: &str, panel: &str, computer: &str, on_choose: Action, on_use: Action, on_close: Action) -> PaperModal {
        let say = |words: &str| WORDS.get(lang, words, &[("name", &panel), ("computer", &computer)]);
        let place = |own: &BackupPlace| {
            let away = match own.kind {
                _ if own.here => own.at.clone(),
                BackupPlaceKind::Service => say("backups.later"),
                _ => own.at.clone(),
            };
            let front = nodes![PaperIcon { symbol: own.icon.clone(), color: Some(PaperColor::Primary), ..Default::default() }];
            PaperSelectorItem { value: own.id.clone(), icon: front, description: away, children: own.name.clone(), ..Default::default() }.into()
        };
        let places = PaperSelector {
            key: "place".into(),
            direction: Direction::Vertical,
            value: self.at.into(),
            on_value_change: on_choose,
            children: self.places.iter().map(place).collect(),
        };
        let words = |preset, words: &str| PaperText { preset, children: say(words), ..Default::default() };
        let inside = nodes![words(PaperTextPreset::Text, "backups.whereBody"), places, words(PaperTextPreset::Hint, "backups.whereHint")];
        let cancel =
            PaperButton { variant: PaperButtonVariant::Text, on_click: on_close.clone(), children: nodes![say("backups.cancel")], ..Default::default() };
        let sure =
            PaperButton { key: "sure".into(), disabled: self.at.is_empty(), on_click: on_use, children: nodes![say("backups.use")], ..Default::default() };
        PaperModal {
            key: "where".into(),
            title: say("backups.where"),
            size: ModalSize::Small,
            on_close,
            children: nodes![PaperFlex { gap: PaperSpacing::Half, children: inside, ..Default::default() }],
            footer: nodes![cancel, sure],
            ..Default::default()
        }
    }

    pub fn how_often(&self, lang: &str, on_choose: Action) -> Node {
        let every = |hours: &u32| match hours {
            1 => WORDS.get(lang, "backups.everyHour", &[]),
            24 => WORDS.get(lang, "backups.everyDay", &[]),
            168 => WORDS.get(lang, "backups.everyWeek", &[]),
            _ if hours.is_multiple_of(24) => WORDS.get(lang, "backups.everyDays", &[("days", &(hours / 24))]),
            _ => WORDS.get(lang, "backups.everyHours", &[("hours", hours)]),
        };
        let all = with(&HOURS, self.every_hours);
        let all = all.iter().map(|own| option(&own.to_string(), "", every(own))).collect();
        setting(lang, "backups.howOften", "", self.every_hours.to_string(), on_choose, all)
    }

    pub fn how_many(&self, lang: &str, on_choose: Action) -> Node {
        let all = with(&KEEPS, self.keep);
        let all = all.iter().map(|own| option(&own.to_string(), "", WORDS.get(lang, "backups.newest", &[("count", own)]))).collect();
        setting(lang, "backups.keep", "backups.keepNote", self.keep.to_string(), on_choose, all)
    }
}

/// These, with one that isn't among them.
fn with(all: &[u32], own: u32) -> Vec<u32> {
    let mut all = all.to_vec();
    if let Err(place) = all.binary_search(&own) {
        all.insert(place, own);
    }
    all
}

fn option(value: &str, icon: &str, words: String) -> Node {
    PaperSelectMenuItem { value: value.into(), icon: icon.into(), children: words, ..Default::default() }.into()
}

fn setting(lang: &str, words: &str, note: &str, value: String, on_choose: Action, children: Vec<Node>) -> Node {
    let title = WORDS.get(lang, words, &[]);
    let control = PaperSelectMenu { key: words.into(), value, on_value_change: on_choose, children, ..Default::default() };
    let description = if note.is_empty() { String::new() } else { WORDS.get(lang, note, &[]) };
    PaperSettingItem { key: words.into(), title, description, children: nodes![control], ..Default::default() }.into()
}
