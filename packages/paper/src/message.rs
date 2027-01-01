//! What's said over a connection, as JSON.
use std::{collections::BTreeMap, fmt, ops::Not, path::PathBuf, sync::LazyLock};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    Action, FilesOffered, Node,
    cloud::{CloudNews, CloudWant},
    lang::{Strings, closest},
    strings,
};

pub(crate) static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

pub const PROTOCOL: u32 = 1;

/// The panel that's Paperboard's own settings: it may change the group, and opens from Home's corner.
pub const SETTINGS: &str = "settings";

/// The one that has Home: every panel's widgets, where someone put them. It's under the panels, and keeps what the
/// computers share of it.
pub const HOME: &str = "home";

/// Whether it's a part of Paperboard rather than one that someone has.
pub fn is_own(panel: &str) -> bool {
    [SETTINGS, HOME].contains(&panel)
}

/// Between a program and the daemon.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Control {
    /// First thing an app says.
    HelloApp {
        protocol: u32,
        /// What an app that isn't on the daemon's own socket proves itself with.
        #[serde(default, skip_serializing_if = "String::is_empty")]
        pass: String,
        /// The `key` of a connection that broke, to go on with its views. Each is shown again as
        /// it is now.
        #[serde(default, skip_serializing_if = "String::is_empty")]
        again: String,
    },
    /// First thing a panel says, with the one-time token it was started with.
    HelloPanel {
        protocol: u32,
        token: String,
    },
    /// First thing another computer of the group says.
    HelloComputer {
        protocol: u32,
        /// What it signs in with here.
        token: String,
    },
    /// The daemon's answer, also to a panel. The view IDs it makes start at `views`: the same number as
    /// before when an app goes on with its views.
    Welcome {
        computer: String,
        version: String,
        views: u64,
        key: String,
        /// Whether someone can sign in to Paperboard Cloud there.
        #[serde(default)]
        cloud: bool,
        /// An app started it, for as long as there's one.
        #[serde(default)]
        with_app: bool,
    },
    /// Answered with a `Pong`, so that a connection that died without a word is noticed.
    Ping,
    Pong,
    /// From an app on the daemon's own socket: where a browser opens this computer.
    AskPage,
    /// The answer. The address holds the pass, so it's only for the person who asked.
    Page {
        address: String,
    },
    /// From a window on the daemon's own socket: there's to be one. It's this one unless there is one already, which hears
    /// the same and comes to the front.
    ShowWindow,
    /// The answer.
    WindowShown {
        already: bool,
    },
    /// To the window, at first and whenever it changes: how many panels run.
    Running {
        panels: usize,
    },
    /// From an app on the daemon's own socket: ends the daemon, and every panel with it. What they left
    /// with keepers goes on.
    End,
    /// The same, with all that's kept. Answered with an `EndedAll` right before the daemon is gone.
    EndAll,
    /// How many programs did, or why some may not have.
    EndedAll {
        ended: Result<usize, String>,
    },
    Panels {
        panels: Vec<PanelInfo>,
    },
    /// From an app: shows a panel. On to the panel, without its ID.
    ///
    /// From a panel: opens itself on another computer, to talk with. Such a view is a line between
    /// the two, for JSON and streams of the panel's own making. Each end is told when the line is
    /// there, with the other's computer. When it breaks, the panel here hears a `ViewLost` and the
    /// one there a `CloseView`, and then nothing until it's there again: the daemon sees to that
    /// until the panel here closes it. Nothing said before counts for the new one.
    ///
    /// With `by`: opens a line to the blocks of any panel, on this computer or another, which goes on
    /// in the same way (see `blocks`). A panel's is always its own ID. With a `widget`, the panel there shows that
    /// on it: what's said is a `ViewMessage`.
    OpenView(Opening),
    CloseView {
        view: u64,
    },
    /// From an app: what a panel's icon looks like.
    AskIcon {
        panel: String,
    },
    /// The answer: a PNG picture in base64.
    Icon {
        panel: String,
        data: String,
    },
    /// There's no panel behind a view anymore, so it has nothing to show.
    ViewLost {
        view: u64,
        why: Loss,
    },
    /// To panels and apps, at first and whenever it changes: this computer, and the others that act
    /// as one with it.
    Computers {
        own: ComputerInfo,
        others: Vec<ComputerInfo>,
    },
    /// To a panel, at first and whenever another computer changed something: all that it shares with
    /// itself on the others, by names of its own making, `<field>/<name>`.
    Shared {
        values: BTreeMap<String, Value>,
    },
    /// From a panel: changes one of those on every computer, or takes it out when it's `null`.
    Share {
        key: String,
        value: Value,
    },
    /// The answer when that didn't work. What it shares, as it still is, comes with it.
    NotShared {
        key: String,
        why: String,
    },
    /// To a panel, at first: the secrets it keeps on this computer, by name, or why they can't be read.
    Secrets {
        #[serde(default)]
        values: BTreeMap<String, String>,
        #[serde(default)]
        why: Option<String>,
    },
    /// From a panel: keeps one of those, or forgets it when it's `null`.
    KeepSecret {
        name: String,
        value: Option<String>,
    },
    /// The answer when that didn't work.
    SecretNotKept {
        name: String,
        why: String,
    },
    /// To a panel that has any in its manifest: where the online services it uses are, by the names
    /// it has for them there. A person can have chosen other addresses.
    Endpoints {
        urls: BTreeMap<String, String>,
    },
    /// From a panel: it uses this package, such as `java-21`, so it's got if it isn't here.
    NeedPackage {
        name: String,
        /// For saying why it can't be.
        #[serde(default)]
        lang: String,
    },
    /// From a panel: it doesn't use this package anymore, so it goes unless another one does. The answer says that
    /// it's gone, or why it can't be.
    DropPackage {
        name: String,
    },
    /// The answer, at first and as it goes on, until it's here or can't be.
    Package {
        name: String,
        state: PackageState,
    },
    /// From a panel: something went wrong that nobody waits to hear of, such as a backup at night. It's
    /// shown with the panel until this is said without a problem, or until someone dismisses it. That
    /// also goes for all those under it, `<key>/…`.
    Report {
        key: String,
        problem: Option<Report>,
    },
    /// From a panel: whether it has something to do without a window. Such a one is started with
    /// Paperboard, and again when it ends by itself.
    KeepRunning {
        on: bool,
    },
    /// From a panel: something with its backups. It's answered with `Backup`s of the same number, the
    /// last of which is `Done` or `Failed`.
    AskBackup {
        ask: u32,
        want: Box<BackupWant>,
        /// For saying what goes wrong.
        #[serde(default)]
        lang: String,
    },
    /// From a panel: it doesn't want that anymore. Nothing of a backup that's stopped is kept.
    StopBackup {
        ask: u32,
    },
    Backup {
        ask: u32,
        news: BackupNews,
    },
    /// To a panel, at first and whenever it changes: where backups can be kept, and where its own are.
    BackupPlaces {
        places: Vec<BackupPlace>,
        /// A place's ID, by target. The one for whatever isn't here has no name.
        chosen: BTreeMap<String, String>,
        /// The online services that this computer can sign in to, for `NewPlace::Service`.
        #[serde(default)]
        services: Vec<String>,
    },
    /// To whoever may change the group, at first and whenever it changes: how adding a computer goes.
    Pairing {
        code: Option<ShownCode>,
        adding: Option<Adding>,
    },
    /// Those that change the group. They're answered by `Computers` and `Pairing` as it is then.
    ShowCode,
    HideCode,
    /// Adds the computer at this address, which shows this code.
    AddComputer {
        address: String,
        code: String,
    },
    /// Asks what's at this address: a `Control::Address`.
    LookAt {
        address: String,
    },
    /// The answer.
    Address {
        address: String,
        found: Box<AtAddress>,
    },
    /// Signs in to the computer at this address over SSH, installs Paperboard there unless it has it,
    /// and adds it.
    SetUp {
        address: String,
    },
    /// The answers to `SetupAsks`.
    TrustHost {
        fingerprint: String,
    },
    SignIn {
        user: String,
        password: Password,
    },
    /// The answer to `Adding::Confirm`.
    ConfirmAdd,
    /// Stops adding, or has seen how it went.
    EndAdd,
    /// From whoever may change the group: tells it which computers are nearby, until it says stop
    /// or its connection ends.
    LookNearby,
    EndLookNearby,
    /// The answer, at first and whenever it changes.
    Nearby {
        /// The ones that aren't in the group.
        computers: Vec<NearbyComputer>,
        /// False when that's turned off here, or didn't work.
        looking: bool,
        /// What went wrong.
        why: Option<Words>,
    },
    /// To apps and Settings, at first and whenever they change.
    Preferences {
        preferences: Preferences,
        /// Why they can't be read. Those that come with it are what Paperboard has without any.
        #[serde(default)]
        why: Option<String>,
    },
    /// From Settings: reads them again, after they couldn't be.
    AskPreferences,
    /// From Settings: these from now on.
    Prefer {
        preferences: Preferences,
    },
    /// The answer when they couldn't be kept.
    NotPreferred {
        why: String,
    },
    /// To Settings, at first and whenever something of it changes: Paperboard, as `PAPERBOARD`, and its panels here.
    Installed {
        parts: Vec<Installed>,
        /// Why the addresses that someone chose can't be read.
        #[serde(default)]
        why: Option<String>,
        /// Paperboard's folder can be another one (`MoveHome`).
        #[serde(default)]
        movable: bool,
    },
    /// From Settings: another address for an online service, or its own without one.
    ChooseEndpoint {
        /// The ID of what uses it.
        part: String,
        endpoint: String,
        url: Option<String>,
    },
    /// The answer when that didn't work.
    EndpointNotChosen {
        why: Words,
    },
    /// From Settings and the command line, about Paperboard Cloud.
    Cloud {
        /// Comes back with every answer.
        #[serde(default)]
        ask: u32,
        want: CloudWant,
    },
    /// To Settings also when there's news without that, which are numbered 0.
    CloudSays {
        #[serde(default)]
        ask: u32,
        news: CloudNews,
    },
    /// From Settings: whether Paperboard's folder can be another one, with its files moved `along` or with what's there. It
    /// is at once when `now`: the daemon ends, and the next window has `papercrane move` do it. `HomeStays` says why it can't,
    /// or that it could.
    MoveHome {
        to: String,
        along: bool,
        now: bool,
    },
    HomeStays {
        to: String,
        along: bool,
        why: Option<Words>,
    },
    RemoveComputer {
        id: String,
    },
    RenameComputer {
        id: String,
        name: String,
    },
    /// Another icon for a computer, or without one that of what it is.
    ChooseIcon {
        id: String,
        icon: Option<String>,
    },
    /// From Settings: what a computer is, and which ports it uses.
    AskComputer {
        id: String,
    },
    /// The answer.
    Computer {
        id: String,
        about: Option<Box<About>>,
        ports: Option<Ports>,
        /// What's missing, and why.
        why: Option<Trouble>,
    },
    /// From Settings: whether a computer refuses a port that's taken, instead of giving the next free one. A `Computer` answers.
    RefusePorts {
        id: String,
        on: bool,
    },
    /// The answer when that didn't work.
    PortsNotKept {
        id: String,
        why: Trouble,
    },
    /// From a panel: all the ports that its programs have, until it says others. They're kept when it ends, since its
    /// programs may not.
    HoldPorts {
        ports: Vec<HeldPort>,
    },
    /// To a panel, at first and whenever it changes: those that others have.
    PortsTaken(Ports),
    /// The answer when changing the group didn't work.
    GroupTrouble {
        why: Trouble,
    },
    /// The daemon says nothing more on this connection.
    Refused {
        reason: Refusal,
        why: String,
    },
}

/// A view that's opened, or a line.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Opening {
    pub view: u64,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub panel: String,
    /// The other computer. To the panel there: the one it's from.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub computer: String,
    /// Who uses the panel's blocks: a panel's ID, or a name for an app.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub by: String,
    /// The language the window is in, as a BCP 47 tag.
    pub lang: String,
    /// Where in the panel, in words of its own (`ViewMessage::Open`).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub at: String,
    /// It's in the app's window on this computer. To the panel, which only the daemon tells that.
    #[serde(skip_serializing_if = "Not::not")]
    pub here: bool,
    /// The panel shows this on it, as it does in a window.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub widget: Option<WidgetAsk>,
}

/// One of a panel's widgets, as someone put it on Home.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WidgetAsk {
    pub id: String,
    /// In cells of Home.
    pub size: WidgetSize,
    /// What was chosen for it, by option.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub options: BTreeMap<String, String>,
}

/// How wide and tall it is. `2x1` in JSON.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct WidgetSize {
    pub w: u32,
    pub h: u32,
}

impl WidgetSize {
    /// No widget is wider or taller than this.
    pub const MOST: u32 = 4;
}

impl Default for WidgetSize {
    fn default() -> Self {
        Self { w: 1, h: 1 }
    }
}

impl TryFrom<String> for WidgetSize {
    type Error = String;

    fn try_from(text: String) -> Result<Self, String> {
        let side = |text: &str| text.parse().ok().filter(|side| text.len() == 1 && (1..=Self::MOST).contains(side));
        let size = text.split_once('x').and_then(|(w, h)| Some(Self { w: side(w)?, h: side(h)? }));
        size.ok_or_else(|| format!("{text} isn't the size of a widget"))
    }
}

impl From<WidgetSize> for String {
    fn from(WidgetSize { w, h }: WidgetSize) -> Self {
        format!("{w}x{h}")
    }
}

/// How Paperboard looks and starts on this computer, as v0.5 keeps it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Preferences {
    #[serde(rename = "darkMode")]
    pub theme: ThemeChoice,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disable_animations: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disable_blur: Option<bool>,
    pub run_on_startup: bool,
    /// A BCP 47 tag. The system's, or the browser's, without one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ThemeChoice {
    #[default]
    System,
    Light,
    Dark,
}

/// What `papercrane move` says, each on a line of its own.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Moving {
    /// For whatever still runs from the old folder. Until it goes on, a `c` that it's told has it stay there.
    Waits,
    /// The total isn't known before everything was counted.
    Moves {
        done: u64,
        total: Option<u64>,
    },
    /// It's done, but some files are in the old folder too.
    Left {
        why: Words,
    },
    Failed {
        why: Words,
    },
}

/// What `papercrane update-app` says, each on a line of its own. The last one is what came of it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum AppUpdate {
    /// What runs is.
    Newest,
    Found {
        version: String,
    },
    /// It's here and it's ours. What installs it checks the sum again, which is in hexadecimal.
    Ready {
        version: String,
        file: PathBuf,
        sha512: String,
    },
    Failed {
        why: Words,
    },
}

/// Whose Paperboard's own online services are.
pub const PAPERBOARD_ITSELF: &str = "paperboard";

/// Paperboard or a panel, and the online services it uses.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    pub info: PanelInfo,
    pub endpoints: Vec<Endpoint>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Endpoint {
    pub id: String,
    /// For people.
    pub name: String,
    /// The address that's used, and the one it has unless someone chose another.
    pub url: String,
    pub default: String,
}

/// By language, as a BCP 47 tag. There's always `en`.
pub type Words = BTreeMap<String, String>;

/// A name, or other words that are the same in every language.
pub fn as_is(text: &str) -> Words {
    [("en".into(), text.into())].into()
}

/// Whether a key is this one, or `<of>/…`.
pub fn is_under(key: &str, of: &str) -> bool {
    key.strip_prefix(of).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// Something that's wrong.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// What didn't work.
    pub title: Words,
    pub why: Words,
}

/// Something that several panels run, and what's happening to it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PackageState {
    Getting {
        bytes: u64,
        /// `None` when that isn't known.
        of: Option<u64>,
    },
    Unpacking,
    /// Its programs are in `bin` in this folder.
    Here {
        folder: String,
    },
    /// The panel doesn't use it anymore.
    Gone,
    /// In the language asked for, or in the words of the system.
    Failed {
        why: String,
    },
}

/// What a panel wants with its backups. Each is of one `target`, a short ID that the panel gives to
/// something of its own such as a server, or of the panel as a whole.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum BackupWant {
    /// Copies files as they are. Whatever would write to them should wait until `Copied`.
    Make {
        #[serde(default)]
        target: Option<String>,
        /// What it is, for people.
        #[serde(default)]
        name: Option<String>,
        /// Told apart by the panel, or said to people.
        #[serde(default)]
        label: Option<String>,
        /// The folder that `paths` are in, when it isn't the panel's own.
        #[serde(default)]
        root: Option<String>,
        /// An empty one is the whole folder. None is in another.
        paths: Vec<String>,
        /// Paths in those to leave out.
        #[serde(default)]
        exclude: Vec<String>,
        /// Names to leave out wherever they are.
        #[serde(default)]
        skip: Vec<String>,
        /// There's none at all when something can't be in it, such as what a link leads to. Otherwise that's told.
        #[serde(default)]
        whole: bool,
        /// The panel gets this back with the files.
        #[serde(default)]
        data: Value,
    },
    /// Which there are of this target, or of all. A `Listed` comes for each place.
    List {
        #[serde(default)]
        target: Option<String>,
    },
    /// What's in a folder of one.
    Look {
        at: BackupAt,
        folder: String,
    },
    /// Writes files of one into a new folder: these and what's in them, or all there are.
    Bring {
        at: BackupAt,
        #[serde(default)]
        paths: Vec<String>,
        into: String,
    },
    Remove {
        at: BackupAt,
    },
    /// Keeps the next ones of this target at a place, or of all that have none of their own.
    Keep {
        #[serde(default)]
        target: Option<String>,
        place: String,
    },
    /// How much is at a place, of all panels. A `Room` comes.
    Room {
        place: String,
    },
    /// From Settings: a place online, for all computers. `SignIn` comes when someone has to.
    Add {
        place: NewPlace,
    },
    /// From Settings: no computer keeps anything at a place anymore. What's there stays.
    Forget {
        place: String,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "is")]
pub enum NewPlace {
    Service {
        service: String,
    },
    /// One that has to be signed in to again.
    Again {
        place: String,
    },
    /// At anything that answers like Amazon S3.
    #[serde(rename_all = "camelCase")]
    Bucket {
        address: String,
        bucket: String,
        #[serde(default)]
        folder: String,
        /// It's found out when it's empty.
        #[serde(default)]
        region: String,
        key_id: String,
        secret: String,
        /// The bucket's when it's empty.
        #[serde(default)]
        name: String,
    },
}

/// Which backup.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BackupAt {
    /// Where it's kept.
    pub place: String,
    pub target: Option<String>,
    pub id: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum BackupNews {
    Going {
        step: BackupStep,
        /// In bytes. 0 `of` 0 when that isn't known.
        done: u64,
        of: u64,
    },
    /// It has all it needs of the files.
    Copied,
    Listed {
        place: String,
        backups: Vec<BackupInfo>,
        /// Why they can't be read.
        why: Option<String>,
    },
    Room {
        used: u64,
        /// `None` when nobody can say.
        free: Option<u64>,
    },
    /// The address for a browser on this computer.
    SignIn { address: String },
    Done {
        /// The one that was made.
        #[serde(default)]
        backup: Option<Box<BackupInfo>>,
        /// What of it couldn't be read, so it isn't in it.
        #[serde(default)]
        left_out: Vec<String>,
        /// What was in the folder.
        #[serde(default)]
        files: Vec<BackupFile>,
        /// What the panel had given to it.
        #[serde(default)]
        data: Value,
    },
    /// In the language asked for.
    Failed {
        why: String,
        /// Its place isn't here right now, such as a disk that's unplugged.
        #[serde(default)]
        away: bool,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BackupStep {
    Looking,
    Packing,
    Saving,
    Loading,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BackupInfo {
    pub id: String,
    pub target: Option<String>,
    pub name: Option<String>,
    pub label: Option<String>,
    /// Milliseconds since 1970.
    pub made: u64,
    /// The bytes of all its files, and of those it didn't share with an earlier one.
    pub size: u64,
    pub added: u64,
    /// The version of the panel that made it, and the name of its computer.
    pub version: Option<String>,
    pub computer: Option<String>,
    /// What it's of, in the panel's folder or in the one that was given.
    pub paths: Vec<String>,
    /// All that's known of it is that it can't be read.
    pub damaged: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BackupFile {
    pub name: String,
    pub folder: bool,
    pub size: u64,
    /// Milliseconds since 1970.
    pub modified: u64,
}

/// Somewhere backups can be kept.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BackupPlace {
    /// It's another one once something is kept at a disk that nothing was kept at before.
    pub id: String,
    pub name: String,
    /// A Material Symbol.
    pub icon: String,
    pub kind: BackupPlaceKind,
    /// Whether it's there now.
    pub here: bool,
    /// Of an online one: which service it's at, as in `services`, or `s3`.
    pub service: String,
    /// Of a bucket: where exactly.
    pub at: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BackupPlaceKind {
    /// This computer, which is no help when it breaks.
    Own,
    Computer,
    Disk,
    /// An online service.
    #[default]
    Service,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Refusal {
    /// The two have versions that can't talk.
    Version,
    /// The pass isn't good, or not anymore.
    Pass,
    Mistake,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ComputerInfo {
    /// The same on every computer.
    pub id: String,
    pub name: String,
    /// Someone chose that name. Known only of this one.
    pub has_own_name: bool,
    /// A symbol, as `PaperIcon` has it.
    pub icon: String,
    /// Someone chose that icon.
    pub has_own_icon: bool,
    /// Where it's reached, or where others on this network reach it when it's this one. Empty when
    /// that isn't known.
    pub address: String,
    /// Whether it answered last time, or why not.
    pub online: bool,
    pub trouble: Option<Trouble>,
}

/// What a computer says of itself. v0.5's say the same.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct About {
    #[serde(flatten)]
    pub identity: Identity,
    /// As Node names it, such as `x64`.
    pub arch: String,
    /// Paperboard's.
    pub version: String,
    /// Its own name, and that of the account that Paperboard runs as.
    pub hostname: String,
    pub username: String,
}

/// What a computer is.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Identity {
    /// A Material Symbol.
    pub icon: String,
    /// `linux`, `macos` or `windows`.
    pub os: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub os_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distro_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distro_name: Option<String>,
    /// What's built on its system, such as Proxmox VE.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flavor: Option<Part>,
    /// What it runs in: a cloud, a virtual machine, a container.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine: Option<Part>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub board: Option<String>,
    /// The agent whose computer it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operator: Option<Part>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Part {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

impl fmt::Display for Part {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.name)?;
        self.version.iter().try_for_each(|version| write!(f, " {version}"))
    }
}

/// The ports that programs have on a computer.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Ports {
    /// Whoever wants one that's taken is refused, rather than given the next free one.
    pub refuse: bool,
    pub held: Vec<HeldPort>,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldPort {
    /// A panel doesn't have to say its own.
    #[serde(default)]
    pub panel_id: String,
    /// The panel's own name for it: up to 32 of `a-z0-9-`.
    pub name: String,
    /// For people.
    pub label: String,
    pub protocol: PortProtocol,
    pub port: u16,
    /// How many in a row, from that one.
    #[serde(default = "one")]
    pub count: u16,
}

fn one() -> u16 {
    1
}

impl HeldPort {
    /// The last of them.
    pub fn last(&self) -> u16 {
        self.port.saturating_add(self.count.saturating_sub(1))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum PortProtocol {
    #[serde(rename = "tcp")]
    Tcp,
    #[serde(rename = "udp")]
    Udp,
    #[serde(rename = "tcp+udp")]
    Both,
}

/// One that says it's on this network, which nobody has checked.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyComputer {
    pub name: String,
    /// A Material Symbol.
    pub icon: String,
    /// For `AddComputer`.
    pub address: String,
}

/// A code that another computer can be added with, by typing it there.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShownCode {
    pub digits: String,
    /// Where the other computer finds this one.
    pub address: String,
    /// The only address it listens on, or none when it's all, and the port.
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub port: u16,
    /// Of this computer's certificate.
    #[serde(default)]
    pub fingerprint: String,
    /// Milliseconds since 1970.
    pub until: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Adding {
    Asking {
        address: String,
    },
    /// It has these others, which would be added too.
    Confirm {
        name: String,
        also: Vec<String>,
    },
    SettingUp(Box<SettingUp>),
    /// It can't be set up over SSH, but it can be added with its code.
    UseCode {
        why: Words,
    },
    /// `one_way` when it can't reach this computer.
    Added {
        name: String,
        one_way: bool,
        /// What's left to do there.
        #[serde(default)]
        notice: Option<Words>,
    },
    Failed {
        why: Trouble,
    },
}

/// What answers at an address.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AtAddress {
    /// The version of its Paperboard, when that answers.
    pub version: Option<String>,
    /// It's from before computers were added with a code.
    pub older: bool,
    /// Why Paperboard doesn't answer.
    pub why: Option<Words>,
    /// Whether one can sign in over SSH.
    pub ssh: bool,
    /// Why that couldn't be found out.
    pub no_ssh: Option<Words>,
}

/// How far setting up a computer over SSH is.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingUp {
    pub host: String,
    /// Those that began.
    pub steps: Vec<SetupStep>,
    /// What it waits for.
    #[serde(default)]
    pub asks: Option<SetupAsks>,
    /// Why it stopped.
    #[serde(default)]
    pub failed: Option<Words>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupStep {
    pub label: Words,
    pub state: StepState,
    #[serde(default)]
    pub percent: Option<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StepState {
    Going,
    Done,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SetupAsks {
    /// Whether that's really the key of this computer, which was never seen before.
    HostKey { host: String, kind: String, fingerprint: String },
    SignIn {
        user: String,
        /// Why the last try didn't work.
        #[serde(default)]
        why: Option<Words>,
    },
}

/// Never shown, not even by mistake in a log.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Password(pub String);

impl fmt::Debug for Password {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a password")
    }
}

/// Why something with another computer didn't work.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Trouble {
    /// Nobody answered.
    Unreachable {
        detail: String,
    },
    WrongCode {
        wait: u32,
    },
    /// The next try has to wait this many seconds.
    Wait {
        seconds: u32,
    },
    TooManyGuesses,
    /// The other computer shows no code.
    NoCode,
    /// The address isn't one.
    NoAddress,
    /// It's this very computer.
    Itself,
    /// It runs a version that this one can't talk to.
    OtherVersion,
    /// The other one hasn't heard of this one yet.
    NotHeardOf,
    /// One of the two was removed meanwhile.
    Interrupted,
    /// The shared list is too long to hand over.
    TooLarge,
    /// In the words of the other computer, or of the system.
    Said {
        text: String,
    },
}

impl From<&Trouble> for Words {
    fn from(trouble: &Trouble) -> Self {
        WORDS.langs().map(|lang| (lang.into(), trouble.say(lang))).collect()
    }
}

impl Trouble {
    /// For a person who reads this language.
    pub fn say(&self, lang: &str) -> String {
        let say = |key: &str, seconds: u32| WORDS.get(lang, &format!("trouble.{key}"), &[("count", &seconds)]);
        match self {
            Self::Unreachable { .. } => say("unreachable", 0),
            Self::WrongCode { wait } => say("wrongCode", *wait),
            Self::Wait { seconds } => say("wait", *seconds),
            Self::TooManyGuesses => say("tooManyGuesses", 0),
            Self::NoCode => say("noCode", 0),
            Self::NoAddress => say("noAddress", 0),
            Self::Itself => say("itself", 0),
            Self::OtherVersion => say("otherVersion", 0),
            Self::NotHeardOf => say("notHeardOf", 0),
            Self::Interrupted => say("interrupted", 0),
            Self::TooLarge => say("tooLarge", 0),
            Self::Said { text } => text.clone(),
        }
    }
}

/// For the log.
impl fmt::Display for Trouble {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unreachable { detail } => write!(f, "it can't be reached: {detail}"),
            other => f.write_str(&other.say("en")),
        }
    }
}

impl std::error::Error for Trouble {}

/// Why there's no panel behind a view.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Loss {
    /// The computer doesn't have it.
    NoPanel,
    /// Someone has it not run there.
    Disabled,
    /// It couldn't be started, in the words of the system.
    Failed {
        detail: String,
    },
    /// It started, and said nothing.
    Slow,
    Stopped,
    /// It was closed at its other end.
    Closed,
    /// The other computer it's on is away.
    Away {
        why: Trouble,
    },
}

/// What stands between a panel and its copy on another computer.
impl Loss {
    /// A title and a message for whoever uses `panel` on `computer`, in their language.
    pub fn say(&self, lang: &str, panel: &str, computer: &str) -> (String, String) {
        let say = |key: &str| WORDS.get(lang, &format!("away.{key}"), &[("panel", &panel), ("computer", &computer)]);
        match self {
            Self::Away { why: Trouble::Unreachable { .. } } => (say("unreachable"), say("unreachableHint")),
            Self::Away { why: Trouble::OtherVersion } => (say("outdated"), say("outdatedHint")),
            Self::Away { why } => (say("failed"), why.say(lang)),
            Self::NoPanel => (say("missing"), String::new()),
            Self::Disabled => (say("disabled"), say("disabledHint")),
            Self::Failed { detail } => (say("failed"), detail.clone()),
            Self::Slow | Self::Stopped | Self::Closed => (say("failed"), say("failedHint")),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PanelInfo {
    pub id: String,
    pub name: Words,
    pub description: Words,
    pub publisher: String,
    pub version: String,
    /// Names the picture an `AskIcon` gets, so that one already here isn't sent again.
    pub icon: String,
    /// It answers on lines to its blocks.
    pub blocks: bool,
    /// Someone has it not run on this computer.
    pub disabled: bool,
    /// It isn't from Paperboard's registry: someone added a file or folder of their own.
    pub uploaded: bool,
}

impl PanelInfo {
    pub fn name_in(&self, lang: &str) -> &str {
        closest(&self.name, lang).map_or(&self.id, |name| name)
    }

    pub fn description_in(&self, lang: &str) -> &str {
        closest(&self.description, lang).map_or("", |text| text)
    }
}

/// Between a panel and the window showing its view.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[allow(clippy::large_enum_variant, reason = "most of what's sent is the large one")]
pub enum ViewMessage {
    /// Panel to window: the whole view as it is now.
    Show { root: Node },
    /// Panel to window: only this part of what was shown last is different. `at` is a JSON pointer, as
    /// in RFC 6901.
    Change { at: String, to: Value },
    /// Panel to window: a passing note.
    Toast(Toast),
    /// Panel to window: opens a page in the person's browser, right after they asked for that.
    Browse { address: String },
    /// Panel to window: opens this panel instead, `at` a place that it knows. From a widget, it's without the panel.
    Open {
        #[serde(default)]
        panel: String,
        #[serde(default)]
        at: String,
        /// Goes along: what the window offered this one. It offers that to the other panel, as if this was done there
        /// with it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        with: Option<(Action, FilesOffered)>,
    },
    /// Panel to window: closes it, as someone chose something that ends with that.
    Close,
    /// Panel to window: the person is done with Paperboard. A window quits, and a browser signs out.
    Leave,
    /// Panel to window: looks for a newer version of the app that it's in, if it's one that is installed.
    Update,
    /// Panel to window: puts text on the clipboard.
    Copy { text: String },
    /// Window to panel: what a picture in the view looks like. A name always means the same picture.
    AskPicture { name: String },
    /// The answer: its file in base64, as PNG, JPEG, WebP or GIF.
    Picture { name: String, data: String },
    /// Panel to window: the size a terminal prints at from here on. `past` output is only shown:
    /// it rings no bell, and what it asks the terminal gets no answer. It starts the terminal
    /// anew, unless what came before was past too.
    Screen {
        stream: u32,
        cols: u16,
        rows: u16,
        #[serde(default)]
        past: bool,
    },
    /// Window to panel: a component was used. `on` is its handler prop, `value` what it was given.
    Act {
        on: Action,
        #[serde(default)]
        value: Value,
    },
    /// Window to panel: a terminal is in view, with room for this much.
    Resize { stream: u32, cols: u16, rows: u16 },
    /// Window to panel: and now it isn't anymore. Also from whoever fetches a file, to stop.
    Unwatch { stream: u32 },
    /// Whoever gets a stream has drawn or saved this much more of it, so more can be sent.
    Drawn { stream: u32, bytes: u64 },
    /// Window to panel: a terminal's own answer to what its program asked it.
    Answer { stream: u32, text: String },
    /// Asks the other side for a file, or a part of it, to come on this stream. The asker numbers it
    /// (`files::OPENER`). `file` is a name from the view, or one that a window gave to what it has.
    Fetch {
        stream: u32,
        file: String,
        #[serde(default)]
        from: u64,
        #[serde(default)]
        upto: Option<u64>,
        /// For saying why it can't be.
        #[serde(default)]
        lang: String,
    },
    /// The answer. Its bytes follow on the stream, and none at all once there are no more.
    File { stream: u32, info: FileInfo },
    /// There isn't one, or it broke off.
    NoFile { stream: u32, why: String },
    /// Panel to window: these `FilesOffered` aren't needed anymore, whether they were fetched or not. With `undone`,
    /// what they were for wasn't done. `why` is empty when the window was told that otherwise.
    Taken {
        offer: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        undone: bool,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        why: String,
    },
    /// Window to panel: nobody sees it anymore, and it's only open for what it offered.
    Left,
    /// Panel to window: has the person save this file.
    Save { file: String },
}

/// What's known of a file before its bytes.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FileInfo {
    pub name: String,
    /// All of it in bytes, also when a part was asked for. `None` for one that's made as it's sent.
    pub size: Option<u64>,
    /// Milliseconds since 1970.
    pub modified: u64,
    /// It goes on for as long as someone wants it.
    pub live: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Toast {
    pub title: String,
    pub message: String,
    pub variant: ToastVariant,
    /// A Material Symbol instead of its variant's own.
    pub icon: String,
    /// What it offers, on a button with these words.
    pub action: Option<(String, Action)>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ToastVariant {
    #[default]
    Info,
    Success,
    Warning,
    Danger,
}
