//! A field that a symbol is picked in, among all icons, emoji and a few letters.
use std::{ops::Range, rc::Rc};

use serde::{Deserialize, Serialize};

use super::{
    name::{Edge, name},
    *,
};
use crate::symbols::{Choice, Choices, LETTERS, is_monogram};

/// How tall the pages of icons and emoji are, and what's above and below them there.
const PAGE: f32 = t::ICON_SIZE_LARGE * 13.;
const TABS: f32 = t::CONTROL_SIZE_MEDIUM + t::UIGAP;
/// What's between the field and what points at it.
const GAP: f32 = t::UIGAP_THREEFOURTHS;
/// The least a symbol takes of a row, which shares what's left.
const CELL: f32 = t::ICON_SIZE_LARGE + t::UIGAP;
const HAND: &str = "✋";
const TONES: [(&str, &str); 6] = [("default", ""), ("light", "🏻"), ("mediumLight", "🏼"), ("medium", "🏽"), ("mediumDark", "🏾"), ("dark", "🏿")];
const PARTS: [(&str, &str); 9] = [
    ("smileys", "mood"),
    ("people", "emoji_people"),
    ("animals", "pets"),
    ("food", "restaurant"),
    ("travel", "directions_car"),
    ("activities", "sports_soccer"),
    ("objects", "lightbulb"),
    ("symbols", "emoji_symbols"),
    ("flags", "flag"),
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Tab {
    #[default]
    Icon,
    Emoji,
    Monogram,
}

/// What its controls do.
#[derive(Serialize, Deserialize)]
enum Does {
    Turn,
    Search,
    /// The one that the arrow keys are on, or the letters.
    Pick,
    Tones,
    Tone(usize),
    Part(usize),
}

#[derive(Clone)]
enum Row {
    Part(&'static str),
    Of(Range<usize>),
}

/// What only the window knows of a field for a symbol.
struct Picker {
    open: bool,
    tab: Tab,
    /// What the field has.
    value: String,
    lang: SharedString,
    /// What's searched for, or the letters.
    typed: String,
    /// Those in view, by their places among all.
    found: Vec<usize>,
    rows: Vec<Row>,
    columns: usize,
    list: ListState,
    /// Which of `found` the arrow keys are on, and which the pointer is.
    picked: usize,
    over: Option<usize>,
    /// Which color of skin, and whether they're shown to choose from.
    tone: usize,
    tones: bool,
    /// The part that was gone to, though it's too short to get to the top.
    part: Option<usize>,
    on: [Action; 2],
    act: view::Act,
    /// The field's, and that of the symbols.
    field: FocusHandle,
    grid: FocusHandle,
    search: Option<Entity<Input>>,
    /// It has closed, so the field gets the keyboard back.
    leaves: bool,
    /// Where the field is.
    bounds: Bounds<Pixels>,
}

impl Picker {
    fn choices(&self) -> &'static Choices {
        if self.tab == Tab::Emoji { Choices::emoji(&self.lang) } else { Choices::icons() }
    }

    fn choice(&self, place: usize) -> Option<&'static Choice> {
        self.found.get(place).map(|own| &self.choices().all[*own])
    }

    /// In the color of skin that's chosen.
    fn drawn(&self, choice: &Choice) -> SharedString {
        self.tone.checked_sub(1).and_then(|tone| choice.tones.get(tone)).unwrap_or(&choice.symbol).clone()
    }

    fn open(&mut self) {
        self.open = true;
        let tab = match self.value.split_once(':') {
            Some(("emoji", _)) => Tab::Emoji,
            Some(("monogram", _)) => Tab::Monogram,
            _ => Tab::Icon,
        };
        self.turn(tab);
    }

    fn turn(&mut self, tab: Tab) {
        (self.tab, self.tones) = (tab, false);
        self.typed = if tab == Tab::Monogram { self.value.strip_prefix("monogram:").unwrap_or_default().into() } else { String::new() };
        if let Some(tones) = self.choices().find(&self.value).map(|own| &self.choices().all[own].tones).filter(|own| !own.is_empty()) {
            self.tone = tones.iter().position(|own| *own == self.value).map_or(0, |own| own + 1);
        }
        self.arrange();
    }

    fn arrange(&mut self) {
        self.fill();
        if let Some(place) = self.choices().find(&self.value).filter(|_| self.typed.trim().is_empty()) {
            self.picked = place;
            // With what it's a part of, when both have room
            let row = self.row();
            let start = self.rows[..row].iter().rposition(|own| matches!(own, Row::Part(_))).unwrap_or_default();
            self.list.scroll_to(ListOffset { item_ix: start.max(row.saturating_sub(2)), offset_in_item: px(0.) });
        }
    }

    fn fill(&mut self) {
        let (choices, searches) = (self.choices(), !self.typed.trim().is_empty());
        (self.picked, self.over, self.part) = (0, None, None);
        self.found = if searches { choices.search(&self.typed) } else { (0..choices.all.len()).collect() };
        let whole = [("", 0..self.found.len())];
        let parts = if searches || choices.parts.is_empty() { &whole[..] } else { &choices.parts[..] };
        self.rows.clear();
        for (name, own) in parts {
            if !name.is_empty() {
                self.rows.push(Row::Part(name));
            }
            self.rows.extend(own.clone().step_by(self.columns).map(|from| Row::Of(from..(from + self.columns).min(own.end))));
        }
        self.list.reset(self.rows.len());
    }

    /// The row that the arrow keys are on.
    fn row(&self) -> usize {
        self.rows.iter().position(|own| matches!(own, Row::Of(own) if own.contains(&self.picked))).unwrap_or_default()
    }

    /// The part at the top.
    fn part(&self) -> Option<usize> {
        let top = self.list.logical_scroll_top().item_ix;
        let above = self.rows.iter().take(top + 1).filter(|own| matches!(own, Row::Part(_))).count();
        self.part.or(above.checked_sub(1))
    }

    fn close(&mut self) {
        (self.open, self.leaves) = (false, true);
    }

    fn choose(&mut self, symbol: SharedString, cx: &mut App) {
        if self.value != symbol.as_ref() {
            for on in &self.on {
                self.act.send(on, symbol.to_string(), cx);
            }
        }
        self.close();
    }

    fn choose_at(&mut self, place: usize, cx: &mut App) {
        if let Some(choice) = self.choice(place) {
            self.choose(self.drawn(choice), cx);
        }
    }

    fn on_own(&mut self, out: Out, cx: &mut Context<Self>) {
        let Out::Say(ViewMessage::Act { on, value }) = out else { return };
        match on.read() {
            Ok(Does::Turn) => match serde_json::from_value(value) {
                Ok(tab) => self.turn(tab),
                Err(error) => eprintln!("paperboard: there's no such page of symbols: {error}"),
            },
            Ok(Does::Search) => {
                self.typed = value.as_str().unwrap_or_default().into();
                if self.tab != Tab::Monogram {
                    self.arrange();
                }
            }
            Ok(Does::Pick) if self.tab != Tab::Monogram => self.choose_at(self.picked, cx),
            Ok(Does::Pick) if is_monogram(self.typed.trim()) => self.choose(format!("monogram:{}", self.typed.trim()).into(), cx),
            Ok(Does::Pick) => {}
            Ok(Does::Tones) => self.tones = !self.tones,
            Ok(Does::Tone(tone)) => (self.tone, self.tones) = (tone, false),
            Ok(Does::Part(part)) => {
                let row = self.rows.iter().enumerate().filter(|(_, own)| matches!(own, Row::Part(_))).nth(part);
                self.list.scroll_to(ListOffset { item_ix: row.map_or(0, |(row, _)| row), offset_in_item: px(0.) });
                self.part = Some(part);
            }
            Err(error) => eprintln!("paperboard: something among the symbols said something else: {error}"),
        }
        cx.notify();
    }

    fn on_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let key = event.keystroke.key.as_str();
        let in_grid = self.grid.is_focused(window);
        if key == "escape" {
            self.close();
        } else if self.tab == Tab::Monogram || self.found.is_empty() {
            return;
        } else if in_grid {
            let (row, last) = (self.row(), self.found.len() - 1);
            let Row::Of(own) = self.rows[row].clone() else { return };
            let of = |rows: &[Row], nth: usize| rows.iter().filter_map(|own| if let Row::Of(own) = own { Some(own.clone()) } else { None }).nth(nth);
            let above = self.rows[..row].iter().filter(|own| matches!(own, Row::Of(_))).count();
            let count = self.rows.iter().filter(|own| matches!(own, Row::Of(_))).count();
            let page = 4;
            let to = |nth: usize| of(&self.rows, nth.min(count - 1)).map_or(self.picked, |to| (to.start + self.picked - own.start).min(to.end - 1));
            self.picked = match key {
                "left" => self.picked.saturating_sub(1),
                "right" => (self.picked + 1).min(last),
                "up" if above == 0 => {
                    if let Some(search) = &self.search {
                        window.focus(&search.focus_handle(cx), cx);
                    }
                    self.picked
                }
                "up" => to(above - 1),
                "down" => to(above + 1),
                "pageup" => to(above.saturating_sub(page)),
                "pagedown" => to(above + page),
                "home" if event.keystroke.modifiers.secondary(cx) => 0,
                "end" if event.keystroke.modifiers.secondary(cx) => last,
                "home" => own.start,
                "end" => own.end - 1,
                "enter" | "space" => {
                    self.choose_at(self.picked, cx);
                    cx.notify();
                    return cx.stop_propagation();
                }
                _ => {
                    // What's typed is searched for
                    let typed = event.keystroke.key_char.as_ref().filter(|_| !event.keystroke.modifiers.secondary(cx) && !event.keystroke.modifiers.alt);
                    let (Some(typed), Some(search)) = (typed, self.search.clone()) else { return };
                    window.focus(&search.focus_handle(cx), cx);
                    let typed = typed.clone();
                    window.defer(cx, move |window, cx| search.update(cx, |own, cx| own.replace_text_in_range(None, &typed, window, cx)));
                    return cx.stop_propagation();
                }
            };
            self.over = None;
            let row = self.row();
            // The first of a part, with its name
            let shown = if row > 0 && matches!(self.rows[row - 1], Row::Part(_)) { row - 1 } else { row };
            self.list.scroll_to_reveal_item(shown);
            self.list.scroll_to_reveal_item(row);
        } else if key == "down" {
            window.focus(&self.grid, cx);
        } else {
            return;
        }
        cx.notify();
        cx.stop_propagation();
    }
}

impl Pen<'_, '_> {
    pub(super) fn symbol_field(&mut self, own: &PaperInput, at: Place) -> AnyElement {
        let (theme, act) = (self.theme, self.act.clone());
        let state = self.window.use_keyed_state(at.child("symbols").id(), self.cx, |_, cx| Picker {
            open: false,
            tab: Tab::default(),
            value: String::new(),
            lang: SharedString::default(),
            typed: String::new(),
            found: Vec::new(),
            rows: Vec::new(),
            columns: 1,
            list: ListState::new(0, ListAlignment::Top, px(200.)),
            picked: 0,
            over: None,
            tone: 0,
            tones: false,
            part: None,
            on: Default::default(),
            act,
            field: cx.focus_handle(),
            grid: cx.focus_handle(),
            search: None,
            leaves: false,
            bounds: Bounds::default(),
        });
        let lang = self.view.lang();
        let (open, focus, leaves) = state.update(self.cx, |state, _| {
            (state.on, state.lang) = ([own.on_input.clone(), own.on_change.clone()], lang.clone());
            state.value.clone_from(&own.value);
            state.open &= !own.disabled;
            (state.open, state.field.clone(), std::mem::take(&mut state.leaves))
        });
        if leaves {
            self.window.focus(&focus, self.cx);
        }
        let (kind, shown) = own.value.split_once(':').unwrap_or(("icon", &own.value));
        let named = match kind {
            "emoji" => {
                let all = Choices::emoji(&lang);
                Some(all.find(&own.value).map_or_else(|| self.view.say("symbolInput.tabs.emoji").into(), |place| all.all[place].name.clone()))
            }
            "monogram" => is_monogram(shown).then(|| self.view.say("symbolInput.tabs.monogram").into()),
            _ => Choices::icons().find(shown).map(|place| Choices::icons().all[place].name.clone()),
        };
        let wrong = own.invalid || !own.error.is_empty() || named.is_none() && !own.value.is_empty();
        let words = match &named {
            Some(name) => div().child(name.clone()),
            None if own.value.is_empty() => div().text_color(theme.text_faint).child(SharedString::from(&own.placeholder)),
            None => div().child(SharedString::from(&own.value)),
        };
        let (height, size, glyph) = match own.size {
            ControlSize::Tiny | ControlSize::Small => (t::FIELD_SIZE_SMALL, t::TEXT_SIZE_2, t::ICON_SIZE_SMALL),
            ControlSize::Medium => (t::FIELD_SIZE_MEDIUM, t::TEXT_SIZE_3, t::ICON_SIZE_MEDIUM),
            ControlSize::Large => (t::FIELD_SIZE_LARGE, t::TEXT_SIZE_4, t::ICON_SIZE_MEDIUM),
        };
        let place = canvas(
            {
                let state = state.clone();
                move |bounds, _, cx| state.update(cx, |own, _| own.bounds = bounds.dilate(px(1.)))
            },
            |_, _, _, _| {},
        );
        let press = {
            let state = state.clone();
            move |_: &ClickEvent, _: &mut Window, cx: &mut App| {
                cx.stop_propagation();
                state.update(cx, |state, cx| {
                    state.open();
                    cx.notify();
                });
            }
        };
        let label = if own.label.is_empty() { self.view.say("symbolInput.label") } else { own.label.clone() };
        let follow = self.follow(&focus);
        let field = div()
            .id(at.id())
            .role(Role::ComboBox)
            .aria_label(self.name_of(&label))
            .aria_expanded(open)
            .relative()
            .flex()
            .items_center()
            .gap(px(t::UIGAP_ONEFOURTH))
            .w_full()
            .h(px(height))
            .px(px(t::UIGAP))
            .rounded(px(t::CONTROL_RADIUS))
            .border_1()
            .map(|field| {
                if own.label.is_empty() {
                    let edge = if wrong { theme.danger } else { theme.border };
                    return field.border_color(if open { theme.primary } else { edge }).bg(theme.field);
                }
                let edge = if wrong { Edge::Wrong } else { Edge::Used(f32::from(u8::from(open))) };
                field.border_color(transparent_black()).children(name(&own.label, edge, t::CONTROL_RADIUS, theme.field, theme))
            })
            .text_size(px(size))
            .when(wrong, |field| field.text_color(theme.danger_ink))
            .track_focus(&focus.clone().tab_stop(self.tabs && !own.disabled))
            .when(named.is_some(), |field| field.pl(px(t::UIGAP_THREEFOURTHS)).child(icon(own.value.clone(), glyph).text_color(theme.text_faint)))
            .child(words.flex_1().min_w_0().truncate())
            .child(place.absolute().inset_0())
            .map(|field| match own.disabled {
                true => field.opacity(t::OPACITY_DISABLED).cursor_not_allowed(),
                false => field.cursor_pointer().on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default()).on_click(press),
            });
        let field = Ring::on(field, &focus, theme, self.window);
        div().relative().child(field).children(follow).when(open, |field| field.child(self.symbols(&state, at))).into_any_element()
    }

    /// What's open under the field, or over it when there's more room.
    fn symbols(&mut self, state: &Entity<Picker>, at: Place) -> AnyElement {
        let theme = self.theme;
        let (view, edge) = (crate::inside(self.window).size, px(t::UIGAP));
        let width = px(t::SIZE_MENU_MAX).min(view.width - edge * 2.);
        let inside = width - px(2. * (GAP + t::BORDER_WIDTH));
        let (tab, bounds) = state.update(self.cx, |state, _| {
            let columns = ((inside / px(CELL)) as usize).max(1);
            if state.columns != columns {
                state.columns = columns;
                state.arrange();
            }
            (state.tab, state.bounds)
        });
        let told = state.clone();
        let tells = view::Act(Rc::new(move |out, cx| {
            let told = told.clone();
            cx.defer(move |cx| told.update(cx, |own, cx| own.on_own(out, cx)));
        }));
        let act = std::mem::replace(&mut self.act, tells);
        let item = |own: Tab, key: &str| -> Node {
            let value = serde_json::to_value(own).ok().and_then(|own| own.as_str().map(String::from)).unwrap_or_default();
            PaperListItem { value, children: self.view.say(&format!("symbolInput.tabs.{key}")), ..Default::default() }.into()
        };
        let items = vec![item(Tab::Icon, "icon"), item(Tab::Emoji, "emoji"), item(Tab::Monogram, "monogram")];
        let tabs = PaperList {
            variant: ListVariant::Menu,
            direction: Direction::Horizontal,
            borderless: true,
            clear: true,
            value: match tab {
                Tab::Icon => "icon",
                Tab::Emoji => "emoji",
                Tab::Monogram => "monogram",
            }
            .into(),
            on_value_change: Action::new(Does::Turn),
            children: items,
            ..Default::default()
        };
        // It's in none of what the field is in
        let (pages, setting, scrolled) = (self.pages.take(), self.setting.take(), self.scrolled.take());
        let tabs = self.list(&tabs, at.child("tabs"));
        let room = view.height - bounds.bottom() - px(GAP) - edge;
        let above = bounds.top() - px(GAP) - edge;
        let under = room >= px(PAGE + TABS + 2. * GAP) || room >= above;
        let page = match tab {
            Tab::Monogram => self.letters(state, at),
            _ => self.choose_from(state, at, inside, px(PAGE).min(room.max(above) - px(TABS + 2. * GAP)).max(px(PAGE / 2.))),
        };
        (self.act, self.pages, self.setting, self.scrolled) = (act, pages, setting, scrolled);

        let left = (bounds.center().x - width / 2.).clamp(edge, (view.width - width - edge).max(edge));
        let tail = (bounds.center().x - left).clamp(px(GAP * 2.), width - px(GAP * 2.));
        let point_at = canvas(|_, _, _| {}, {
            let (fill, line) = (theme.surface_raised, theme.border);
            move |bounds, (), window, _| {
                let (half, up) = (bounds.size.width / 2., bounds.size.height);
                let (base, tip) = if under { (bounds.bottom(), bounds.bottom() - up) } else { (bounds.top(), bounds.top() + up) };
                let middle = bounds.center().x;
                for (mut path, color) in [(PathBuilder::fill(), fill), (PathBuilder::stroke(px(t::BORDER_WIDTH)), line)] {
                    path.move_to(point(middle - half, base));
                    path.line_to(point(middle, tip));
                    path.line_to(point(middle + half, base));
                    match path.build() {
                        Ok(path) => window.paint_path(path, color),
                        Err(error) => eprintln!("a shape wasn't drawn: {error:#}"),
                    }
                }
            }
        });
        // Over the border that it interrupts
        const TAIL: f32 = t::UIGAP_HALF;
        let point_at = point_at.absolute().left(tail - px(TAIL)).w(px(TAIL * 2.)).h(px(TAIL)).map(|own| match under {
            true => own.top(px(-TAIL)),
            false => own.bottom(px(-TAIL)),
        });
        let keys = state.clone();
        let comes = toward(at.child("comes").id(), 0., 1., t::SHORT_TRANSITION, t::EASE_EMPHASIZED, self.window, self.cx);
        let bubble = risen(div(), comes, if under { -t::UIGAP_THIRD } else { t::UIGAP_THIRD })
            .id(at.child("bubble").id())
            .role(Role::Dialog)
            .aria_label(self.view.say("symbolInput.label"))
            .on_key_down(move |event, window, cx| keys.update(cx, |state, cx| state.on_key(event, window, cx)))
            .occlude()
            .on_any_mouse_down(|_, _, cx| cx.stop_propagation())
            .relative()
            .flex()
            .flex_col()
            .gap(px(t::UIGAP_HALF))
            .w(width)
            .p(px(GAP))
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .border_color(theme.border)
            .bg(theme.surface_raised)
            .text_size(px(t::TEXT_SIZE_3))
            .shadow(vec![heavy_shadow()])
            .child(tabs)
            .child(page)
            .child(point_at);
        let bubble = match under {
            true => anchored().anchor(Anchor::TopLeft).position(point(left, bounds.bottom() + px(GAP))),
            false => anchored().anchor(Anchor::BottomLeft).position(point(left, bounds.top() - px(GAP))),
        }
        .child(bubble);
        let away = state.clone();
        let cover = div().id(at.child("cover").id()).w(view.width).h(view.height).occlude().on_any_mouse_down(move |_, window, cx| {
            cx.stop_propagation();
            window.prevent_default();
            away.update(cx, |state, cx| {
                state.close();
                cx.notify();
            });
        });
        div()
            .absolute()
            .child(deferred(anchored().position(point(px(0.), px(0.))).child(cover)).with_priority(2))
            .child(deferred(bubble).with_priority(3))
            .into_any_element()
    }

    /// A page of icons or emoji, with a search.
    fn choose_from(&mut self, state: &Entity<Picker>, at: Place, width: Pixels, height: Pixels) -> AnyElement {
        let theme = self.theme;
        let own = state.read(self.cx);
        let (tab, typed, tone, tones, part) = (own.tab, own.typed.clone(), own.tone, own.tones, own.part());
        let none = own.found.is_empty();
        let shown = own.over.or(Some(own.picked)).and_then(|place| own.choice(place)).map(|own_choice| (own.drawn(own_choice), own_choice.name.clone()));
        let (list_state, grid, emoji) = (own.list.clone(), own.grid.clone(), tab == Tab::Emoji);
        let press = |symbol: String, title: String, chosen: bool, does: Does| PaperButton {
            size: ControlSize::Small,
            variant: if chosen { PaperButtonVariant::Outline } else { PaperButtonVariant::Text },
            icon: true,
            title,
            on_click: Action::new(does),
            children: nodes![PaperIcon { symbol, ..Default::default() }],
            ..Default::default()
        };
        let hand = |tone: usize| format!("emoji:{HAND}{}", TONES[tone].1);
        let field = PaperInput {
            size: ControlSize::Small,
            r#type: InputType::Search,
            icon: "search".into(),
            placeholder: self.view.say("symbolInput.search"),
            full_width: true,
            auto_focus: true,
            on_input: Action::new(Does::Search),
            on_submit: Action::new(Does::Pick),
            action: if emoji { nodes![press(hand(tone), self.view.say("symbolInput.tone"), false, Does::Tones)] } else { Vec::new() },
            ..Default::default()
        };
        let place = at.child(("search", tab));
        let search = self.input(&field, place);
        let entity = self.view.inputs.get(&place.id()).cloned();
        state.update(self.cx, |state, _| state.search = entity);

        let strip: Option<Vec<PaperButton>> = match emoji {
            true if tones => Some(
                (0..TONES.len())
                    .map(|own| press(hand(own), self.view.say(&format!("symbolInput.tones.{}", TONES[own].0)), own == tone, Does::Tone(own)))
                    .collect(),
            ),
            true if typed.trim().is_empty() => Some(
                (0..)
                    .zip(PARTS)
                    .map(|(place, (key, symbol))| {
                        press(symbol.into(), self.view.say(&format!("symbolInput.sections.{key}")), part == Some(place), Does::Part(place))
                    })
                    .collect(),
            ),
            _ => None,
        };
        let strip = strip.map(|own| {
            let buttons: Vec<_> = (0..).zip(own).map(|(place, own): (usize, _)| self.button(&own, at.child(("strip", tones, place)))).collect();
            div()
                .flex()
                .flex_none()
                .pb(px(t::UIGAP_HALF))
                .border_b_1()
                .border_color(theme.border)
                .children(buttons.into_iter().map(|own| div().flex_1().min_w_0().flex().justify_center().child(own)))
        });
        let body = if none {
            let title = WORDS.get(&self.view.lang(), "symbolInput.noResults", &[("query", &typed.trim())]);
            let empty = PaperEmptyState { icon: "search_off".into(), title, ..Default::default() };
            div().flex_1().min_h_0().flex().flex_col().justify_center().child(self.empty_state(&empty, at.child("none"))).into_any_element()
        } else {
            self.symbol_grid(state, at, width, list_state, grid)
        };
        let footer = div()
            .flex()
            .flex_none()
            .items_center()
            .gap(px(t::UIGAP_HALF))
            .h(px(t::ICON_SIZE_HUGE))
            .pt(px(t::UIGAP_HALF))
            .px(px(t::UIGAP_ONEFOURTH))
            .border_t_1()
            .border_color(theme.border)
            .children(
                shown
                    .map(|(symbol, name)| {
                        let name = div()
                            .truncate()
                            .text_size(px(t::TEXT_SIZE_2))
                            .font_weight(FontWeight(t::WEIGHT_SEMIBOLD))
                            .text_color(theme.text_subtle)
                            .child(name);
                        [icon(symbol, t::ICON_SIZE_LARGE), name]
                    })
                    .into_iter()
                    .flatten(),
            );
        div().flex().flex_col().gap(px(t::UIGAP_HALF)).h(height).child(search).children(strip).child(body).child(footer).into_any_element()
    }

    fn symbol_grid(&mut self, state: &Entity<Picker>, at: Place, width: Pixels, list_state: ListState, focus: FocusHandle) -> AnyElement {
        let theme = self.theme;
        let on_keys = focus.is_focused(self.window) && self.window.last_input_was_keyboard();
        let (told, state) = (state.downgrade(), state.clone());
        list_state.set_scroll_handler(move |_, _, cx| {
            // quiet: the field may be gone by now
            let _ = told.update(cx, |own, cx| {
                own.part = None;
                cx.notify();
            });
        });
        let lang = self.view.lang();
        let bar = bar(Scrolled::Lines(list_state.clone()), Axis::Vertical, at.child("bar").id(), self.window, self.cx).1;
        let rows = list(list_state, move |place, _, cx| {
            let own = state.read(cx);
            let range = match &own.rows[place] {
                Row::Part(key) => {
                    let name = WORDS.get(&lang, &format!("symbolInput.sections.{key}"), &[]);
                    let line = div().pt(px(t::UIGAP_HALF)).pb(px(t::UIGAP_ONEFOURTH)).px(px(t::UIGAP_ONEFOURTH)).text_size(px(t::TEXT_SIZE_1));
                    return line.font_weight(FontWeight(t::WEIGHT_BOLD)).text_color(theme.text_subtle).child(name).into_any_element();
                }
                Row::Of(range) => range.clone(),
            };
            let size = width / own.columns as f32;
            let chosen = own.choices().find(&own.value);
            let cells = range.filter_map(|place| {
                let choice = own.choice(place)?;
                let (is_chosen, is_picked) = (chosen == Some(own.found[place]), on_keys && place == own.picked);
                let (hovers, picks) = (state.clone(), state.clone());
                let cell = div()
                    .id(place)
                    .role(Role::ListBoxOption)
                    .aria_label(choice.name.clone())
                    .aria_selected(is_chosen)
                    .flex()
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .size(size)
                    .rounded(px(t::BORDER_RADIUS_HALF))
                    .cursor_pointer()
                    .when(is_chosen, |own| own.text_color(theme.primary_ink).bg(tint(theme.primary, 0.16)))
                    .when(!is_chosen, |own| own.hover(move |style| style.text_color(theme.primary_ink).bg(tint(theme.primary, 0.08))))
                    .when(is_picked, |own| own.border(px(t::THICKEST_BORDER_WIDTH)).border_color(theme.primary))
                    .child(icon(own.drawn(choice), t::ICON_SIZE_LARGE))
                    .on_hover(move |is_over, _, cx| {
                        hovers.update(cx, |own, cx| {
                            if *is_over {
                                own.over = Some(place);
                            } else if own.over == Some(place) {
                                own.over = None;
                            }
                            cx.notify();
                        })
                    })
                    .on_click(move |_, _, cx| {
                        picks.update(cx, |own, cx| {
                            own.choose_at(place, cx);
                            cx.notify();
                        })
                    });
                Some(cell)
            });
            div().flex().children(cells).into_any_element()
        });
        let stop = focus.clone().tab_stop(true);
        let grid = div().id(at.child("grid").id()).role(Role::ListBox).track_focus(&stop).flex_1().min_h_0().flex().flex_col();
        grid.relative().child(rows.w_full().flex_1().min_h_0()).child(bar).into_any_element()
    }

    /// The page of a few letters.
    fn letters(&mut self, state: &Entity<Picker>, at: Place) -> AnyElement {
        let theme = self.theme;
        let typed = state.read(self.cx).typed.clone();
        let (letters, fits) = (typed.trim().to_string(), is_monogram(typed.trim()));
        const SIZE: f32 = t::ICON_SIZE_HUGE * 3.;
        let shown = div().flex().flex_none().self_center().items_center().justify_center().size(px(SIZE)).mb(px(t::UIGAP_HALF)).rounded(px(t::BORDER_RADIUS));
        let shown = match fits {
            true => shown.bg(theme.surface_inset).child(icon(format!("monogram:{letters}"), t::ICON_SIZE_HUGE * 2.)),
            false => shown.border_2().border_dashed().border_color(theme.border).text_color(theme.text_faint).child(icon("text_fields", t::ICON_SIZE_HUGE)),
        };
        let use_it = PaperButton {
            variant: PaperButtonVariant::Primary,
            disabled: !fits,
            on_click: Action::new(Does::Pick),
            children: nodes![self.view.say("symbolInput.use")],
            ..Default::default()
        };
        let wrong = !letters.is_empty() && !fits;
        let field = PaperInput {
            label: self.view.say("symbolInput.letters"),
            value: typed,
            full_width: true,
            auto_focus: true,
            invalid: wrong,
            on_input: Action::new(Does::Search),
            on_submit: Action::new(Does::Pick),
            action: nodes![use_it],
            ..Default::default()
        };
        let hint = WORDS.get(&self.view.lang(), "symbolInput.lettersHint", &[("count", &LETTERS)]);
        let ink = if wrong { theme.danger_ink } else { theme.text_subtle };
        let field = self.input(&field, at.child("letters"));
        let hint = div().px(px(t::UIGAP)).text_size(px(t::TEXT_SIZE_2)).text_color(ink).child(hint);
        div().flex().flex_col().gap(px(t::UIGAP_HALF)).pt(px(t::UIGAP_HALF)).child(shown).child(field).child(hint).into_any_element()
    }
}
