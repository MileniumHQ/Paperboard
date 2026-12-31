//! Paperboard's own widgets.
use std::fmt::Display;

use paper::{
    Action, ControlSize, Node, PanelInfo, PaperButton, PaperClock, PaperColor, PaperRole, PaperStripes, PaperWidget, PaperWidgetMessage, PaperWidgetRing,
    PaperWidgetRows, PaperWidgetStat, PaperWidgetStats, PaperWidgetTrend, SETTINGS, WidgetLine, WidgetRow, WidgetSize, blocks::PAPERBOARD, is_own, lang, nodes,
    panel::Panel,
};

use crate::{
    Act, WORDS,
    layout::{Item, Source as From},
    ring::{self, Of},
    sources::{HISTORY, PanelUsage, Source, Sources, Usage},
};

pub struct Builtin {
    pub id: &'static str,
    icon: &'static str,
    /// The first is the one it's usually added with.
    pub sizes: &'static [(u32, u32)],
    /// It shows one computer.
    pub of_computer: bool,
}

impl Builtin {
    const fn new(id: &'static str, icon: &'static str, sizes: &'static [(u32, u32)], of_computer: bool) -> Self {
        Self { id, icon, sizes, of_computer }
    }

    pub fn has(&self, size: WidgetSize) -> bool {
        self.sizes.contains(&(size.w, size.h))
    }
}

pub const FLAG: &str = "flag";

pub const ALL: [Builtin; 9] = [
    Builtin::new("clock", "", &[(2, 1), (2, 2), (4, 1)], false),
    Builtin::new("cpu", "memory", &[(1, 1), (2, 1), (2, 2)], true),
    Builtin::new("memory", "memory_alt", &[(1, 1), (2, 1), (2, 2)], true),
    Builtin::new("disk", "hard_drive", &[(1, 1), (2, 1)], true),
    Builtin::new("network", "swap_vert", &[(2, 1), (2, 2)], true),
    Builtin::new("uptime", "schedule", &[(1, 1)], true),
    Builtin::new("panels", "dashboard", &[(2, 2), (2, 1)], true),
    Builtin::new("computers", "computer", &[(2, 1), (2, 2)], false),
    Builtin::new(FLAG, "", &[(1, 1), (1, 2), (2, 1), (2, 2), (3, 2), (4, 2)], false),
];

pub fn builtin(id: &str) -> Option<&'static Builtin> {
    ALL.iter().find(|own| own.id == id)
}

/// Each with its stripes from the top. What isn't a color of its own is PaperUI's.
pub const FLAGS: [(&str, &[&str]); 13] = [
    ("pride", &["danger", "attention", "warning", "success", "primary", "extra-2"]),
    ("trans", &["#5bcefa", "#f5a9b8", "#ffffff", "#f5a9b8", "#5bcefa"]),
    ("bi", &["#d60270", "#d60270", "#9b4f96", "#0038a8", "#0038a8"]),
    ("pan", &["#ff218c", "#ffd800", "#21b1ff"]),
    ("lesbian", &["#d52d00", "#ff9a56", "#ffffff", "#d362a4", "#a30262"]),
    ("gay", &["#078d70", "#26ceaa", "#98e8c1", "#ffffff", "#7bade2", "#5049cc", "#3d1a78"]),
    ("nonbinary", &["#fcf434", "#ffffff", "#9c59d1", "#2c2c2c"]),
    ("genderfluid", &["#ff76a4", "#ffffff", "#c011d7", "#000000", "#2f3cbe"]),
    ("genderqueer", &["#b57edc", "#ffffff", "#4a8123"]),
    ("agender", &["#000000", "#bcc4c7", "#ffffff", "#b7f684", "#ffffff", "#bcc4c7", "#000000"]),
    ("asexual", &["#000000", "#a3a3a3", "#ffffff", "#800080"]),
    ("aromantic", &["#3da542", "#a7d379", "#ffffff", "#a9a9a9", "#000000"]),
    ("apple", &["#61bb46", "#fdb827", "#f5821f", "#e03a3e", "#963d97", "#009ddc"]),
];

/// Where a widget is shown: in which language, and what there is to know.
#[derive(Clone, Copy)]
pub struct Shown<'a> {
    pub lang: &'a str,
    pub is_here: bool,
    pub panel: &'a Panel,
    pub sources: &'a Sources,
}

impl<'a> Shown<'a> {
    pub fn say(self, key: &str) -> String {
        self.say_with(key, &[])
    }

    pub fn say_with(self, key: &str, values: &[(&str, &dyn Display)]) -> String {
        WORDS.get(self.lang, key, values)
    }

    pub fn flag(self, id: &str) -> String {
        // It's a name in every language
        if id == "apple" { "Apple".into() } else { self.say(&format!("flags.{id}")) }
    }

    /// This one first, each with whether it's here.
    pub fn computers(self) -> impl Iterator<Item = (&'a str, &'a str, bool)> {
        let own = self.panel.own();
        [(&*own.id, &*own.name, true)].into_iter().chain(self.panel.others().iter().map(|own| (&*own.id, &*own.name, own.online)))
    }

    pub fn computer(self, id: &'a str) -> &'a str {
        self.computers().find(|(own, ..)| *own == id).map_or(id, |(_, name, _)| name)
    }

    fn source(self, computer: &str) -> Option<&'a Source> {
        self.sources.get(computer, PAPERBOARD)
    }

    /// Those that people opened Paperboard for. None before that computer said so.
    pub fn panels(self, computer: &str) -> Option<impl Iterator<Item = &'a PanelInfo>> {
        Some(self.source(computer)?.offer(self.lang)?.panels.iter().filter(|own| !is_own(&own.id)))
    }

    pub fn panel_name(self, computer: &str, id: &str) -> String {
        self.panels(computer).and_then(|mut all| all.find(|own| own.id == id)).map_or_else(|| id.into(), |own| own.name_in(self.lang).into())
    }

    /// With the computer's name, unless it's this one or there's no room for that.
    fn title(self, name: String, item: &Item) -> String {
        if item.computer_id == self.panel.own().id || item.size.w == 1 {
            return name;
        }
        self.say_with("widgets.titleOn", &[("name", &name), ("computer", &self.computer(&item.computer_id))])
    }

    /// What's under the figure of a widget that's one cell wide.
    fn caption(self, own: String, item: &Item) -> String {
        if item.computer_id == self.panel.own().id { own } else { self.computer(&item.computer_id).into() }
    }

    /// What a tile is called.
    pub fn label(self, item: &Item) -> String {
        let (name, from) = match (item.source, builtin(&item.widget_id)) {
            (From::Builtin, Some(own)) => {
                let name = self.say(&format!("widgets.{}.name", own.id));
                let several = !self.panel.others().is_empty();
                (name, (own.of_computer && several).then(|| self.computer(&item.computer_id).to_string()))
            }
            (From::Builtin, None) => (item.widget_id.clone(), None),
            (From::Panel, _) => {
                let offer = self.sources.get(&item.computer_id, &item.panel_id).and_then(|own| own.offer(self.lang));
                let widget = offer.and_then(|own| own.widgets.iter().find(|own| own.id == item.widget_id));
                (widget.map_or_else(|| item.widget_id.clone(), |own| own.name.clone()), Some(self.panel_name(&item.computer_id, &item.panel_id)))
            }
        };
        match from {
            Some(from) => self.say_with("tile.nameFrom", &[("name", &name), ("from", &from)]),
            None => name,
        }
    }
}

/// `2x1`, as people write it.
pub fn size_name(size: WidgetSize) -> String {
    format!("{}×{}", size.w, size.h)
}

fn retry(shown: Shown, act: &Action) -> Node {
    PaperButton { size: ControlSize::Tiny, on_click: act.clone(), children: nodes![shown.say("home.retry")], ..Default::default() }.into()
}

/// Something that isn't there, in place of a widget. A tile of one cell has no room for buttons, so all of it is one.
pub fn missing(shown: Shown, item: &Item, title: String, icon: &str, why: String, again: Option<Action>, others: Vec<Node>) -> Node {
    let is_small = item.size.w == 1;
    let buttons = again.iter().map(|act| retry(shown, act)).chain(others);
    PaperWidget {
        title,
        icon: icon.into(),
        children: nodes![PaperWidgetMessage {
            title: shown.say("tile.unavailable"),
            description: why,
            tone: Some(PaperRole::Warning),
            children: if is_small { vec![] } else { buttons.collect() },
            ..Default::default()
        }],
        on_press: again.filter(|_| is_small).unwrap_or_default(),
        press_label: shown.say("home.retry"),
        ..Default::default()
    }
    .into()
}

/// One of Paperboard's own, whose size and options are right.
pub fn draw(shown: Shown, item: &Item, own: &'static Builtin) -> Node {
    let title = || shown.title(shown.say(&format!("widgets.{}.name", own.id)), item);
    match own.id {
        "clock" => return PaperClock { size: item.size }.into(),
        FLAG => {
            let id = item.options.get(FLAG).map_or("", String::as_str);
            let stripes = FLAGS.iter().find(|(own, _)| *own == id).map_or(&[][..], |(_, stripes)| stripes);
            let label = shown.say_with("widgets.flag.label", &[("name", &shown.flag(id))]);
            return PaperStripes { label, stripes: stripes.iter().map(|own| (*own).into()).collect() }.into();
        }
        "computers" => return computers(shown, title()),
        "panels" => return panels(shown, item, title()),
        _ => {}
    }
    let source = shown.source(&item.computer_id);
    if let Some(why) = source.and_then(|own| own.trouble.clone()) {
        return missing(shown, item, title(), own.icon, why, Some(Action::new(Act::Retry(item.id.clone()))), vec![]);
    }
    let Some((source, usage)) = source.and_then(|own| Some((own, own.usage.back()?))) else {
        return PaperWidget { title: title(), icon: own.icon.into(), ..Default::default() }.into();
    };
    match own.id {
        "cpu" => usage_of(shown, item, Of::Cpu, title(), own.icon, source, usage),
        "memory" => usage_of(shown, item, Of::Memory, title(), own.icon, source, usage),
        "disk" => disk(shown, item, title(), usage),
        "network" => network(shown, item, title(), source, usage),
        _ => uptime(shown, item, title(), usage),
    }
}

/// How full something is.
fn filled(share: f64) -> (Option<f32>, PaperRole) {
    (Some(share as f32), if share > 0.9 { PaperRole::Danger } else { PaperRole::Primary })
}

fn usage_of(shown: Shown, item: &Item, of: Of, title: String, icon: &str, source: &Source, usage: &Usage) -> Node {
    let Some(used) = of.used(usage) else { return cores_only(shown, item, title, icon, usage) };
    let (share, free) = (lang::percent(shown.lang, used), lang::percent(shown.lang, 1. - used));
    let name = shown.say(if of == Of::Cpu { "widgets.cpu.name" } else { "widgets.memory.name" });
    let what = shown.say_with("widgets.usageOn", &[("name", &name), ("computer", &shown.computer(&item.computer_id))]);
    let label = shown.say_with("widgets.usageLabel", &[("what", &what), ("used", &share), ("free", &free)]);
    let detail = match of {
        Of::Cpu => shown.say_with("widgets.cores", &[("count", &usage.cores)]),
        Of::Memory => shown.say_with("widgets.memoryTotal", &[("size", &lang::size(shown.lang, usage.memory_total))]),
    };
    if item.size.w == 1 {
        let (meter, meter_tone) = filled(used);
        let stat = PaperWidgetStat { value: share, caption: shown.caption(detail, item), meter, meter_tone, label, ..Default::default() };
        return PaperWidget { title, icon: icon.into(), children: nodes![stat], ..Default::default() }.into();
    }
    let values = source.usage.iter().filter_map(|own| of.used(own)).map(|used| used as f32).collect();
    let trend = PaperWidgetTrend {
        label: shown.say_with("widgets.usageTrend", &[("name", &name)]),
        lines: vec![WidgetLine { label: shown.say("widgets.now"), values, color: PaperColor::Primary, detail: share.clone() }],
        span: HISTORY as u32,
        fill: true,
    };
    let of_panels = source.panels.as_deref().unwrap_or_default();
    let fits = ring::fits(shown.lang, usage, of_panels, of, used, |id| shown.panel_name(&item.computer_id, id));
    let ring = PaperWidgetRing { label, value: share, fits, trend: if item.size.h > 1 { vec![trend] } else { vec![] } };
    PaperWidget { title, icon: icon.into(), detail: nodes![detail], children: nodes![ring], ..Default::default() }.into()
}

/// A processor whose computer doesn't say how busy it is.
fn cores_only(shown: Shown, item: &Item, title: String, icon: &str, usage: &Usage) -> Node {
    let cores = shown.say_with("widgets.cores", &[("count", &usage.cores)]);
    let label = shown.say_with("widgets.cpuUnsaidLabel", &[("computer", &shown.computer(&item.computer_id)), ("cores", &cores)]);
    let stat = PaperWidgetStat { value: cores, caption: shown.caption(shown.say("widgets.cpuUnsaid"), item), label, ..Default::default() };
    PaperWidget { title, icon: icon.into(), children: nodes![stat], ..Default::default() }.into()
}

/// The disk that Paperboard's folder is on.
fn disk(shown: Shown, item: &Item, title: String, usage: &Usage) -> Node {
    let computer = shown.computer(&item.computer_id);
    let (Some(used), Some(total)) = (usage.disk_used, usage.disk_total) else {
        let why = shown.say_with("widgets.couldntReportDisk", &[("name", &computer)]);
        return missing(shown, item, title, "hard_drive", why, Some(Action::new(Act::Retry(item.id.clone()))), vec![]);
    };
    let share = used as f64 / total.max(1) as f64;
    let [free, total] = [total.saturating_sub(used), total].map(|own| lang::size(shown.lang, own));
    let part = lang::percent(shown.lang, share);
    let label = shown.say_with("widgets.diskLabel", &[("computer", &computer), ("free", &free), ("total", &total)]);
    let (value, caption) = if item.size.w > 1 {
        (shown.say_with("widgets.diskFree", &[("free", &free)]), shown.say_with("widgets.diskUsed", &[("used", &part), ("total", &total)]))
    } else {
        (part, shown.caption(shown.say("widgets.used"), item))
    };
    let (meter, meter_tone) = filled(share);
    let stat = PaperWidgetStat { value, caption, meter, meter_tone, label, ..Default::default() };
    PaperWidget { title, icon: "hard_drive".into(), children: nodes![stat], ..Default::default() }.into()
}

fn network(shown: Shown, item: &Item, title: String, source: &Source, usage: &Usage) -> Node {
    let rate = |bytes: u64| shown.say_with("widgets.rate", &[("size", &lang::size(shown.lang, bytes))]);
    let computer = shown.computer(&item.computer_id);
    let (Some(received), Some(sent)) = (usage.received, usage.sent) else {
        let message = PaperWidgetMessage {
            title: shown.say("tile.unavailable"),
            description: shown.say_with("widgets.networkUnsaid", &[("name", &computer)]),
            ..Default::default()
        };
        return PaperWidget { title, icon: "swap_vert".into(), children: nodes![message], ..Default::default() }.into();
    };
    let (down, up) = (rate(received), rate(sent));
    let stat = |value: &str, key: &str| PaperWidgetStat { value: value.into(), caption: shown.say(key), ..Default::default() };
    let stats = PaperWidgetStats {
        label: shown.say_with("widgets.networkLabel", &[("computer", &computer), ("down", &down), ("up", &up)]),
        stats: vec![stat(&down, "widgets.down"), stat(&up, "widgets.up")],
    };
    let mut children = nodes![stats];
    if item.size.h > 1 {
        let peak = source.usage.iter().flat_map(|own| [own.received, own.sent]).flatten().max().unwrap_or_default().max(1024) as f32;
        let line = |key: &str, of: fn(&Usage) -> Option<u64>, color, detail| {
            let values = source.usage.iter().filter_map(of).map(|bytes| bytes as f32 / peak).collect();
            WidgetLine { label: shown.say(key), values, color, detail }
        };
        let lines = vec![line("widgets.down", |own| own.received, PaperColor::Primary, down), line("widgets.up", |own| own.sent, PaperColor::Success, up)];
        children.push(PaperWidgetTrend { label: shown.say("widgets.networkTrend"), lines, span: HISTORY as u32, fill: false }.into());
    }
    PaperWidget { title, icon: "swap_vert".into(), children, ..Default::default() }.into()
}

/// The two largest units: "3 d 4 h", "5 h 12 min" or "8 min".
fn uptime(shown: Shown, item: &Item, title: String, usage: &Usage) -> Node {
    let minutes = usage.uptime / 60_000;
    let (days, hours, rest) = (minutes / 1440, minutes % 1440 / 60, minutes % 60);
    let key = if days > 0 {
        "uptimeDays"
    } else if hours > 0 {
        "uptimeHours"
    } else {
        "uptimeMinutes"
    };
    let value = shown.say_with(&format!("widgets.{key}"), &[("days", &days), ("hours", &hours), ("minutes", &rest)]);
    let label = shown.say_with("widgets.uptimeLabel", &[("computer", &shown.computer(&item.computer_id)), ("uptime", &value)]);
    let stat = PaperWidgetStat { value, caption: shown.caption(shown.say("widgets.running"), item), label, ..Default::default() };
    PaperWidget { title, icon: "schedule".into(), children: nodes![stat], ..Default::default() }.into()
}

fn row(shown: Shown, key: &str, name: &str, state: Option<(String, String, bool)>, on_click: Action) -> WidgetRow {
    let (label, key) = (name.into(), key.into());
    let Some((detail, said, is_on)) = state else { return WidgetRow { key, label, on_click, ..Default::default() } };
    let about = shown.say_with("widgets.openRowState", &[("name", &name), ("state", &said)]);
    WidgetRow { key, label, detail, tone: is_on.then_some(PaperRole::Success), hollow: !is_on, about, on_click, ..Default::default() }
}

/// Every panel of a computer, and whether it runs.
fn panels(shown: Shown, item: &Item, title: String) -> Node {
    let icon = "dashboard".to_string();
    let Some(all) = shown.panels(&item.computer_id) else { return PaperWidget { title, icon, ..Default::default() }.into() };
    let running = shown.source(&item.computer_id).and_then(|own| own.panels.as_ref());
    let state = |id: &str| {
        let is_on = running?.iter().any(|own: &PanelUsage| own.panel == id && own.memory > 0);
        let detail = shown.say(if is_on { "widgets.panelRunning" } else { "widgets.panelStopped" });
        Some((detail.clone(), detail.to_lowercase(), is_on))
    };
    let open = |id: &str| Action::new(Act::Open { panel: id.into(), at: String::new() });
    let rows: Vec<_> = all.map(|own| row(shown, &own.id, own.name_in(shown.lang), state(&own.id), open(&own.id))).collect();
    let detail = nodes![rows.len().to_string()];
    let body: Node = if rows.is_empty() {
        let description = shown.say_with("widgets.noPanelsHint", &[("name", &shown.computer(&item.computer_id))]);
        PaperWidgetMessage { title: shown.say("widgets.noPanels"), description, ..Default::default() }.into()
    } else {
        PaperWidgetRows { rows }.into()
    };
    PaperWidget { title, icon, detail, children: vec![body], ..Default::default() }.into()
}

/// Every computer, whether it's on or not.
fn computers(shown: Shown, title: String) -> Node {
    let state = |online: bool| {
        let (detail, said) = if online { ("widgets.online", "widgets.onlineState") } else { ("widgets.offline", "widgets.offlineState") };
        Some((shown.say(detail), shown.say(said), online))
    };
    let open = |id: &str| Action::new(Act::Open { panel: SETTINGS.into(), at: format!("computers/{id}") });
    let own = shown.panel.own();
    let this = (shown.is_here && !own.has_own_name).then(|| shown.say("widgets.thisComputer"));
    let called = |id: &str, name| this.as_deref().filter(|_| id == own.id).unwrap_or(name);
    let rows: Vec<_> = shown.computers().map(|(id, name, online)| row(shown, id, called(id, name), state(online), open(id))).collect();
    let online = shown.computers().filter(|(.., online)| *online).count();
    let detail = nodes![shown.say_with("widgets.computersOnline", &[("online", &online), ("total", &rows.len())])];
    PaperWidget { title, icon: "computer".into(), detail, children: nodes![PaperWidgetRows { rows }], ..Default::default() }.into()
}
