//! Where widgets come from while Home is edited: first Paperboard and its panels, then what one of them has, each as it
//! will look. A panel is there once, whichever computers it's on, and what there is to choose comes from all of them.
use std::collections::{BTreeMap, HashMap, HashSet};

use paper::{
    Action, CardSurface, FlexDirection, Node, PaperCard, PaperChip, PaperFlex, PaperIcon, PaperList, PaperListItem, PaperSelectMenu, PaperSelectMenuItem,
    PaperSpacing, PaperText, PaperTextPreset, PaperWidgetGallery, PaperWidgetPreview, WidgetSize, blocks::Choice, nodes,
};

use crate::{
    Act,
    layout::{Item, Source as From},
    widgets::{self, FLAG, FLAGS, Shown, size_name},
};

/// Paperboard's own widgets, among the panels' IDs.
pub const OWN: &str = "paperboard";

/// What's chosen for a widget before it's added.
#[derive(Default)]
pub struct Card {
    /// The place of its size.
    pub size: usize,
    pub computer: String,
    /// By option, as `Pick::key`.
    pub picked: BTreeMap<String, String>,
}

#[derive(Default)]
pub struct Gallery {
    /// `OWN`, or a panel's ID.
    pub source: Option<String>,
    /// By `card_of`.
    cards: HashMap<String, Card>,
}

/// A widget there is.
pub struct Offered<'a> {
    source: &'a str,
    pub id: &'a str,
    pub name: String,
    description: String,
    pub sizes: Vec<WidgetSize>,
    /// Its options, by ID and name.
    options: Vec<(String, String)>,
    /// The computers that it can be from, this one first.
    computers: Vec<&'a str>,
    /// It shows one of the computers.
    of_computer: bool,
}

struct Pick<'a> {
    computer: &'a str,
    value: String,
    label: String,
}

impl Pick<'_> {
    fn key(&self) -> String {
        format!("{}\n{}", self.computer, self.value)
    }
}

fn card_of(source: &str, widget: &str) -> String {
    format!("{source}/{widget}")
}

/// The panels with widgets, each once, with the first computer that has it.
fn panels<'a>(shown: Shown<'a>) -> Vec<(&'a str, &'a str)> {
    let mut seen = HashSet::new();
    let all = shown.computers().flat_map(|(computer, ..)| shown.panels(computer).into_iter().flatten().map(move |own| (computer, &*own.id)));
    let has = |computer: &str, id: &str| shown.sources.get(computer, id).and_then(|own| own.offer(shown.lang)).is_some_and(|own| !own.widgets.is_empty());
    all.filter(|(computer, id)| has(computer, id) && seen.insert(*id)).collect()
}

pub fn offered<'a>(shown: Shown<'a>, source: &'a str) -> Vec<Offered<'a>> {
    let own = &*shown.panel.own().id;
    if source == OWN {
        let widget = |own_one: &'static widgets::Builtin| {
            let say = |key: &str| shown.say(&format!("widgets.{}.{key}", own_one.id));
            let is_flag = own_one.id == FLAG;
            Offered {
                source,
                id: own_one.id,
                name: say("name"),
                description: if is_flag { String::new() } else { say("description") },
                sizes: own_one.sizes.iter().map(|(w, h)| WidgetSize { w: *w, h: *h }).collect(),
                options: if is_flag { vec![(FLAG.into(), say("option"))] } else { vec![] },
                computers: if own_one.of_computer { shown.computers().map(|(id, ..)| id).collect() } else { vec![own] },
                of_computer: own_one.of_computer,
            }
        };
        return widgets::ALL.iter().map(widget).collect();
    }
    let mut all: Vec<Offered> = vec![];
    for (computer, ..) in shown.computers() {
        for widget in shown.sources.get(computer, source).and_then(|own| own.offer(shown.lang)).into_iter().flat_map(|own| &own.widgets) {
            match all.iter_mut().find(|own| own.id == widget.id) {
                Some(own) => own.computers.push(computer),
                None => all.push(Offered {
                    source,
                    id: &widget.id,
                    name: widget.name.clone(),
                    description: widget.description.clone(),
                    sizes: widget.sizes.clone(),
                    options: widget.options.iter().map(|own| (own.id.clone(), own.name.clone())).collect(),
                    computers: vec![computer],
                    of_computer: false,
                }),
            }
        }
    }
    all.retain(|own| !own.sizes.is_empty());
    all
}

impl<'a> Offered<'a> {
    fn choices(&self, shown: Shown<'a>, computer: &str, option: &str) -> Vec<(String, String)> {
        if self.source == OWN {
            return FLAGS.iter().map(|(id, _)| ((*id).into(), shown.flag(id))).collect();
        }
        let widget = shown.sources.get(computer, self.source).and_then(|own| own.offer(shown.lang)?.widgets.iter().find(|own| own.id == self.id));
        let own = widget.and_then(|own| own.options.iter().find(|own| own.id == option));
        let text = |own: &Choice| Some((own.value.as_str()?.to_string(), own.label.clone()));
        own.into_iter().flat_map(|own| &own.choices).filter_map(text).collect()
    }

    /// What an option can be: the first one on every computer, and the others on the one that this is from. Computers may
    /// have the same names, which then say where they are.
    fn picks(&self, shown: Shown<'a>, option: &str, on: Option<&str>) -> Vec<Pick<'a>> {
        let computers = self.computers.iter().filter(|computer| on.is_none_or(|own| own == **computer));
        let of = |computer: &&'a str| self.choices(shown, computer, option).into_iter().map(|(value, label)| (*computer, value, label)).collect::<Vec<_>>();
        let all: Vec<_> = computers.flat_map(of).collect();
        let is_shared = |computer: &str, label: &str| all.iter().any(|(own, _, other)| *own != computer && other == label);
        let label = |computer: &'a str, label: &str| {
            if is_shared(computer, label) { format!("{label} · {}", shown.computer(computer)) } else { label.into() }
        };
        all.iter().map(|(computer, value, name)| Pick { computer, value: value.clone(), label: label(computer, name) }).collect()
    }

    fn card(&self) -> String {
        card_of(self.source, self.id)
    }

    /// What's added as things are chosen now, or `None` when there's something left to choose. The chosen key and all there
    /// are come with it, by option.
    fn item(&self, shown: Shown<'a>, card: &Card) -> (Option<Item>, Vec<(usize, Vec<Pick<'a>>)>) {
        let mut computer = self.computers.iter().copied().find(|own| *own == card.computer).unwrap_or(self.computers[0]);
        let (mut options, mut all) = (BTreeMap::new(), vec![]);
        for (place, (id, _)) in self.options.iter().enumerate() {
            let picks = self.picks(shown, id, (place > 0).then_some(computer));
            let chosen = card.picked.get(id).and_then(|key| picks.iter().position(|own| own.key() == *key)).unwrap_or_default();
            if let Some(pick) = picks.get(chosen) {
                computer = pick.computer;
                options.insert(id.clone(), pick.value.clone());
            }
            all.push((chosen, picks));
        }
        let is_own = self.source == OWN;
        let item = Item {
            id: self.card(),
            computer_id: computer.into(),
            source: if is_own { From::Builtin } else { From::Panel },
            panel_id: if is_own { String::new() } else { self.source.into() },
            widget_id: self.id.into(),
            size: self.sizes[card.size.min(self.sizes.len() - 1)],
            x: 0,
            y: 0,
            options,
        };
        (Some(item).filter(|item| item.options.len() == self.options.len()), all)
    }
}

impl Gallery {
    fn card(&self, own: &Offered) -> &Card {
        static NONE: Card = Card { size: 0, computer: String::new(), picked: BTreeMap::new() };
        self.cards.get(&own.card()).unwrap_or(&NONE)
    }

    pub fn change(&mut self, card: String) -> &mut Card {
        self.cards.entry(card).or_default()
    }

    /// What's shown now as it would look, or would be added by the card with this key.
    pub fn items(&self, shown: Shown, of: Option<&str>) -> Vec<Item> {
        let all = self.source.iter().flat_map(|source| offered(shown, source));
        all.filter(|own| of.is_none_or(|card| own.card() == card)).filter_map(|own| own.item(shown, self.card(&own)).0).collect()
    }

    /// `content` draws a widget, and `icons` are pictures by panel.
    pub fn draw(&self, shown: Shown, is_phone: bool, is_full: bool, icons: &HashMap<String, String>, content: impl Fn(&Item) -> Node) -> Node {
        let mut children = if is_full { nodes![note(shown.say("gallery.full"))] } else { vec![] };
        let Some(source) = &self.source else {
            children.push(sources(shown, icons));
            let away = shown.computers().filter(|(.., online)| !online);
            children.extend(away.map(|(_, name, _)| note(shown.say_with("gallery.sourceFailed", &[("name", &name)]))));
            let (title, hint) = (shown.say("home.addWidgets"), shown.say("gallery.chooseSource"));
            return PaperWidgetGallery { title, hint, children, ..Default::default() }.into();
        };
        let name = if source == OWN {
            "Paperboard".into()
        } else {
            let on = panels(shown).into_iter().find(|(_, id)| id == source).map_or(&*shown.panel.own().id, |(computer, _)| computer);
            shown.panel_name(on, source)
        };
        let widgets = offered(shown, source);
        let cards = widgets.iter().map(|own| self.draw_card(shown, own, &name, is_full, &content));
        children.push(column(PaperSpacing::Full, PaperSpacing::Full, cards.collect()));
        let hint = shown.say(if is_phone { "gallery.holdToPlace" } else { "gallery.dragToPlace" });
        PaperWidgetGallery { title: name, hint, on_back: Action::new(Act::Back), children }.into()
    }

    fn draw_card(&self, shown: Shown, own: &Offered, source: &str, is_full: bool, content: impl Fn(&Item) -> Node) -> Node {
        let (key, card) = (own.card(), self.card(own));
        let (item, picks) = own.item(shown, card);
        let size = own.sizes[card.size.min(own.sizes.len() - 1)];
        let most = WidgetSize { w: own.sizes.iter().map(|own| own.w).max().unwrap_or(1), h: own.sizes.iter().map(|own| own.h).max().unwrap_or(1) };
        let mut about = nodes![text(PaperTextPreset::Label, own.name.clone())];
        if !own.description.is_empty() {
            about.push(text(PaperTextPreset::Hint, own.description.clone()));
        }
        let preview = PaperWidgetPreview {
            key: key.clone(),
            size,
            most,
            label: shown.say_with("gallery.add", &[("name", &own.name), ("size", &size_name(size))]),
            disabled: is_full || item.is_none(),
            children: item.iter().map(content).collect(),
        };
        let mut children = nodes![PaperFlex { children: about, ..Default::default() }, preview];
        if own.sizes.len() > 1 {
            let chip = |(place, each): (usize, &WidgetSize)| {
                let on_click = Action::new(Act::Size(key.clone(), place));
                PaperChip { shape: Some(*each), selected: *each == size, on_click, children: size_name(*each), ..Default::default() }.into()
            };
            let sizes = own.sizes.iter().enumerate().map(chip).collect();
            children.push(PaperFlex { direction: FlexDirection::Row, wrap: true, gap: PaperSpacing::Half, children: sizes, ..Default::default() }.into());
        }
        if own.of_computer && own.computers.len() > 1 {
            let computer = item.as_ref().map_or("", |own| &own.computer_id);
            let options = own.computers.iter().map(|id| ((*id).to_string(), shown.computer(id).to_string())).collect();
            children.push(menu(shown, format!("{key} computer"), shown.say("gallery.computer"), computer.into(), options, Act::Computer(key.clone())));
        }
        let mut is_empty = false;
        for ((id, name), (chosen, picks)) in own.options.iter().zip(picks) {
            is_empty |= picks.is_empty();
            let value = picks.get(chosen).map(Pick::key).unwrap_or_default();
            let options = picks.into_iter().map(|own| (own.key(), own.label)).collect();
            children.push(menu(shown, format!("{key} {id}"), name.clone(), value, options, Act::Pick(key.clone(), id.clone())));
        }
        if is_empty {
            children.push(note(shown.say_with("gallery.nothingToChoose", &[("source", &source)])));
        }
        PaperCard { key, surface: CardSurface::Frontest, gap: PaperSpacing::Threefourths, children, ..Default::default() }.into()
    }
}

fn text(preset: PaperTextPreset, words: String) -> Node {
    PaperText { preset, children: words, ..Default::default() }.into()
}

fn column(gap: PaperSpacing, padding: PaperSpacing, children: Vec<Node>) -> Node {
    PaperFlex { gap, padding, children, ..Default::default() }.into()
}

fn note(words: String) -> Node {
    let own = PaperCard { surface: CardSurface::Element, children: nodes![text(PaperTextPreset::Hint, words)], ..Default::default() };
    column(PaperSpacing::None, PaperSpacing::Half, nodes![own])
}

fn menu(shown: Shown, key: String, name: String, value: String, options: Vec<(String, String)>, act: Act) -> Node {
    let item = |(value, label): (String, String)| PaperSelectMenuItem { value, children: label, ..Default::default() }.into();
    let menu = PaperSelectMenu {
        key,
        value,
        label: name.clone(),
        placeholder: shown.say("gallery.nothingYet"),
        disabled: options.is_empty(),
        full_width: true,
        on_value_change: Action::new(act),
        children: options.into_iter().map(item).collect(),
        ..Default::default()
    };
    column(PaperSpacing::Onefourth, PaperSpacing::None, nodes![text(PaperTextPreset::Hint, name), menu])
}

fn sources(shown: Shown, icons: &HashMap<String, String>) -> Node {
    let row = |id: &str, name: String, widgets: Vec<String>| {
        let front = PaperIcon { symbol: "dashboard".into(), src: icons.get(id).cloned().unwrap_or_default(), ..Default::default() };
        let description = widgets.join(&shown.say("gallery.separator"));
        let actions = nodes![PaperIcon { symbol: "chevron_right".into(), ..Default::default() }];
        PaperListItem { value: id.into(), front: nodes![front], description, children: name, actions, ..Default::default() }.into()
    };
    let own = offered(shown, OWN).into_iter().filter(|own| own.id != FLAG).map(|own| own.name).collect();
    let mut children = vec![row(OWN, "Paperboard".into(), own)];
    for (computer, id) in panels(shown) {
        children.push(row(id, shown.panel_name(computer, id), offered(shown, id).into_iter().map(|own| own.name).collect()));
    }
    PaperList {
        key: "sources".into(),
        full_width: true,
        borderless: true,
        clear: true,
        on_value_change: Action::new(Act::Source),
        children,
        ..Default::default()
    }
    .into()
}
