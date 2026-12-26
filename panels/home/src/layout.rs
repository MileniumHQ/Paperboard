//! Where widgets are on Home: anywhere in one grid of cells, none over another. It's as v0.5 keeps it, for every computer.
use std::{collections::BTreeMap, sync::LazyLock};

use paper::{WidgetAsk, WidgetSize, problem::Problem};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::WORDS;

const VERSION: u64 = 2;
/// It's no wider or taller, in cells.
const MOST_ACROSS: u32 = 32;
const MOST_DOWN: u32 = 32;
pub const MOST_ITEMS: usize = 32;
/// A phone's page is this wide. The grid has more cells by as many, too.
pub const PAGE: u32 = WidgetSize::MOST;
const MOST_PAGES: u32 = MOST_ACROSS / PAGE;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    /// The one it's about, or whose panel it's from.
    pub computer_id: String,
    pub source: Source,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub panel_id: String,
    pub widget_id: String,
    pub size: WidgetSize,
    pub x: u32,
    pub y: u32,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub options: BTreeMap<String, String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Builtin,
    Panel,
}

impl Item {
    pub fn ask(&self) -> WidgetAsk {
        WidgetAsk { id: self.widget_id.clone(), size: self.size, options: self.options.clone() }
    }

    fn is_over(&self, (x, y): (u32, u32), size: WidgetSize) -> bool {
        self.x < x + size.w && x < self.x + self.size.w && self.y < y + size.h && y < self.y + self.size.h
    }
}

/// What's kept, or why that can't be shown. What can't be isn't replaced by itself.
pub fn read(kept: &Value, phone: bool) -> Result<Vec<Item>, Problem> {
    static IDS: LazyLock<[Regex; 3]> = LazyLock::new(|| {
        [r"^[A-Za-z0-9-]{1,64}$", r"^[A-Za-z0-9._-]{1,128}$", r"^[a-z0-9][a-z0-9._-]{0,127}$"].map(|own| Regex::new(own).expect("it's a pattern"))
    });
    let problem = |key: &'static str| Problem::new(&WORDS, key);
    if !kept.is_object() {
        return Err(problem("notObject"));
    }
    if kept["version"] != VERSION {
        return Err(problem("version").with("version", kept["version"].to_string()));
    }
    let items = kept["items"].as_array().filter(|items| items.len() <= MOST_ITEMS).ok_or_else(|| problem("items"))?;
    let [id, computer, panel] = &*IDS;
    let mut all: Vec<Item> = vec![];
    for (index, item) in items.iter().enumerate() {
        let item = serde_json::from_value::<Item>(item.clone()).ok().filter(|own| {
            id.is_match(&own.id)
                && computer.is_match(&own.computer_id)
                && (own.source == Source::Builtin || panel.is_match(&own.panel_id))
                && !own.widget_id.is_empty()
        });
        let item = item.ok_or_else(|| problem("malformed").with("index", index.to_string()))?;
        let wrong = |key: &'static str| Err(problem(key).with("id", &item.id));
        if all.iter().any(|own| own.id == item.id) {
            return Err(problem("repeats"));
        }
        if !is_inside((item.x, item.y), item.size) {
            return wrong("offGrid");
        }
        if !fits(&all, (item.x, item.y), item.size, "") {
            return wrong("overlaps");
        }
        if phone && item.x % PAGE + item.size.w > PAGE {
            return wrong("twoPages");
        }
        all.push(item);
    }
    Ok(all)
}

pub fn written(items: &[Item]) -> Value {
    json!({ "version": VERSION, "items": items })
}

fn is_inside((x, y): (u32, u32), size: WidgetSize) -> bool {
    x.saturating_add(size.w) <= MOST_ACROSS && y.saturating_add(size.h) <= MOST_DOWN
}

/// Whether there's room for this, where the one with the ID `own` may be now.
pub fn fits(items: &[Item], at: (u32, u32), size: WidgetSize, own: &str) -> bool {
    is_inside(at, size) && items.iter().all(|item| item.id == own || !item.is_over(at, size))
}

/// The same on a phone, whose pages have this many rows.
pub fn fits_page(items: &[Item], at: (u32, u32), size: WidgetSize, rows: u32, own: &str) -> bool {
    at.0 % PAGE + size.w <= PAGE && at.1 + size.h <= rows && fits(items, at, size, own)
}

/// The first place with room among this many cells across, row by row.
pub fn free(items: &[Item], size: WidgetSize, across: u32) -> Option<(u32, u32)> {
    let across = across.clamp(size.w, MOST_ACROSS);
    let mut all = (0..=MOST_DOWN - size.h).flat_map(|y| (0..=across - size.w).map(move |x| (x, y)));
    all.find(|at| fits(items, *at, size, ""))
}

/// The same on a phone, from this page on and then on those before it.
pub fn free_on_page(items: &[Item], size: WidgetSize, rows: u32, page: u32) -> Option<(u32, u32)> {
    let pages = (0..MOST_PAGES).map(|own| (page + own) % MOST_PAGES);
    let mut all = pages.flat_map(|page| (0..rows).flat_map(move |y| (0..PAGE).map(move |x| (page * PAGE + x, y))));
    all.find(|at| fits_page(items, *at, size, rows, ""))
}

/// Without pages that nothing is on.
pub fn without_empty_pages(items: &[Item]) -> Vec<Item> {
    let mut pages: Vec<_> = items.iter().map(|item| item.x / PAGE).collect();
    pages.sort_unstable();
    pages.dedup();
    let place = |item: &Item| pages.binary_search(&(item.x / PAGE)).unwrap_or_default() as u32;
    items.iter().map(|item| Item { x: place(item) * PAGE + item.x % PAGE, ..item.clone() }).collect()
}

/// A phone's Home that nobody arranged: these widgets as they're read, without those of computers that aren't here.
pub fn for_phone(items: &[Item], rows: u32, is_here: impl Fn(&str) -> bool) -> Vec<Item> {
    let mut in_order: Vec<_> = items.iter().filter(|item| is_here(&item.computer_id)).collect();
    in_order.sort_by_key(|item| (item.y, item.x));
    let (mut all, mut page) = (vec![], 0);
    for item in in_order {
        if let Some((x, y)) = free_on_page(&all, item.size, rows, page) {
            page = x / PAGE;
            all.push(Item { x, y, ..item.clone() });
        }
    }
    all
}

type Usual = (&'static str, (u32, u32), (u32, u32));

const USUAL: [[Usual; 7]; 4] = [
    [
        ("clock", (4, 1), (0, 0)),
        ("cpu", (2, 2), (0, 1)),
        ("memory", (2, 2), (2, 1)),
        ("network", (2, 2), (0, 3)),
        ("panels", (2, 2), (2, 3)),
        ("disk", (2, 1), (0, 5)),
        ("computers", (2, 1), (2, 5)),
    ],
    [
        ("clock", (4, 1), (0, 0)),
        ("disk", (2, 1), (4, 0)),
        ("computers", (2, 1), (6, 0)),
        ("cpu", (2, 2), (0, 1)),
        ("memory", (2, 2), (2, 1)),
        ("network", (2, 2), (4, 1)),
        ("panels", (2, 2), (6, 1)),
    ],
    [
        ("clock", (4, 1), (0, 0)),
        ("disk", (2, 1), (0, 1)),
        ("computers", (2, 1), (2, 1)),
        ("cpu", (2, 2), (4, 0)),
        ("memory", (2, 2), (6, 0)),
        ("network", (2, 2), (8, 0)),
        ("panels", (2, 2), (10, 0)),
    ],
    [
        ("clock", (4, 1), (0, 0)),
        ("cpu", (2, 1), (4, 0)),
        ("memory", (2, 1), (6, 0)),
        ("network", (2, 1), (8, 0)),
        ("disk", (2, 1), (10, 0)),
        ("panels", (2, 1), (12, 0)),
        ("computers", (2, 1), (14, 0)),
    ],
];

/// A Home that nobody arranged, which is about this computer and as wide as there's room for. Each widget has the same ID
/// however wide that is, and another one on other computers.
pub fn usual(computer: &str, across: u32) -> Vec<Item> {
    let tag = in_36(computer.bytes().fold(0x811c_9dc5, |hash: u32, byte| (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193)));
    let items = USUAL[(across / PAGE).clamp(1, 4) as usize - 1].iter();
    let item = |&(id, (w, h), (x, y)): &Usual| Item {
        id: format!("default-{id}-{tag}"),
        computer_id: computer.into(),
        source: Source::Builtin,
        panel_id: String::new(),
        widget_id: id.into(),
        size: WidgetSize { w, h },
        x,
        y,
        options: BTreeMap::new(),
    };
    items.map(item).collect()
}

fn in_36(mut number: u32) -> String {
    let mut digits = vec![];
    while number > 0 || digits.is_empty() {
        digits.extend(char::from_digit(number % 36, 36));
        number /= 36;
    }
    digits.into_iter().rev().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, size: (u32, u32), at: (u32, u32)) -> Item {
        let size = WidgetSize { w: size.0, h: size.1 };
        Item { id: id.into(), size, x: at.0, y: at.1, ..usual("c-0f3a9b27c4d1e865", 4).remove(0) }
    }

    fn places(items: &[Item]) -> Vec<(&str, u32, u32)> {
        items.iter().map(|own| (&*own.id, own.x, own.y)).collect()
    }

    #[test]
    fn it_reads_what_v0_5_wrote_and_writes_the_same() {
        let kept = json!({ "version": 2, "items": [
            { "id": "a1", "computerId": "c-0f3a9b27c4d1e865", "source": "builtin", "widgetId": "clock", "size": "2x1", "x": 0, "y": 0 },
            { "id": "b2", "computerId": "c-0f3a9b27c4d1e865", "source": "panel", "panelId": "dev.paperboard.terminal", "widgetId": "pinned-command",
              "size": "2x1", "x": 2, "y": 0, "options": { "command": "cmd_m3abc" } },
        ] });
        let items = read(&kept, false).unwrap();
        assert_eq!(items[1].options["command"], "cmd_m3abc");
        assert_eq!(written(&items), kept);
        for across in [4, 8, 12, 16, 32] {
            let own = usual("c-0f3a9b27c4d1e865", across);
            assert_eq!(read(&written(&own), across == 4).unwrap(), own);
        }
        // The same as in v0.5, so that both take it for the same tile
        assert_eq!(usual("c-0f3a9b27c4d1e865", 4)[0].id, "default-clock-piojr7");
    }

    #[test]
    fn what_breaks_the_rules_is_not_shown() {
        let doc = |change: fn(&mut Value)| {
            let mut own = written(&[item("a", (2, 1), (0, 0)), item("b", (2, 1), (2, 0))]);
            change(&mut own);
            read(&own, true).err().map(|why| why.say("en"))
        };
        assert_eq!(doc(|_| {}), None);
        type Wrong = (fn(&mut Value), &'static str);
        let wrong: [Wrong; 8] = [
            (|own| *own = json!([]), "Home layout is not an object"),
            (|own| own["version"] = 3.into(), "Home layout version 3 is not one this Paperboard reads"),
            (|own| own["items"] = Value::Null, "Home layout items are missing or too many"),
            (|own| own["items"][1]["size"] = "5x1".into(), "Home layout item 1 is malformed"),
            (|own| own["items"][1]["id"] = "a".into(), "Home layout repeats an item id"),
            (|own| own["items"][1]["x"] = 31.into(), "Home layout item b is off the grid"),
            (|own| own["items"][1]["x"] = 1.into(), "Home layout item b overlaps another widget"),
            (|own| own["items"][1]["x"] = 3.into(), "Home layout item b spans two pages"),
        ];
        for (change, why) in wrong {
            assert_eq!(doc(change).as_deref(), Some(why));
        }
    }

    #[test]
    fn there_is_a_place_for_one_more_until_there_is_none() {
        let size = |w, h| WidgetSize { w, h };
        let mut own = vec![item("a", (2, 2), (0, 0)), item("b", (1, 1), (3, 0))];
        assert_eq!(free(&own, size(1, 1), 4), Some((2, 0)));
        assert_eq!(free(&own, size(2, 1), 4), Some((2, 1)));
        assert_eq!(free(&own, size(4, 1), 2), Some((0, 2)));
        assert!(fits(&own, (1, 0), size(2, 2), "a") && !fits(&own, (2, 0), size(2, 2), "a"));
        assert_eq!(free_on_page(&own, size(4, 1), 2, 0), Some((4, 0)));
        assert_eq!(free_on_page(&own, size(2, 1), 2, 7), Some((28, 0)));
        own = (0..8).map(|page| item(&page.to_string(), (4, 2), (page * 4, 0))).collect();
        assert_eq!(free_on_page(&own, size(1, 1), 2, 0), None);
    }

    #[test]
    fn a_phone_has_the_same_widgets_in_pages() {
        let own = [item("late", (2, 2), (6, 1)), item("wide", (4, 1), (0, 0)), item("tall", (2, 2), (0, 1)), item("third", (2, 2), (10, 1))];
        let on_phone = for_phone(&own, 3, |_| true);
        assert_eq!(places(&on_phone), [("wide", 0, 0), ("tall", 0, 1), ("late", 2, 1), ("third", 4, 0)]);
        assert_eq!(for_phone(&own, 3, |_| false), []);
        assert_eq!(places(&without_empty_pages(&on_phone[3..])), [("third", 0, 0)]);
    }
}
