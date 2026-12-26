//! Choices between things, and how much of something is done.
use super::{
    name::{Edge, name},
    *,
};

/// The tallest a menu's list gets.
const TALLEST: f32 = t::SIZE_PANEL_HEIGHT_SMALL * 0.75;
const ROW: f32 = t::CONTROL_SIZE_MEDIUM;
/// With a line under what it's called.
const TALL_ROW: f32 = ROW + t::UIGAP;
/// Between two of them.
const GAP: f32 = t::UIGAP_ONEFOURTH;
/// How narrow a menu gets, and how many of its longest words are measured for how wide it is.
const NARROWEST: f32 = 160.;
const LONGEST: usize = 12;

/// What only the window knows of a menu to choose from.
struct Select {
    open: bool,
    /// The field that searches it. Made anew each time it opens, so it begins with all of them.
    search: Option<Entity<Input>>,
    /// Which of those in view the arrow keys are on.
    picked: usize,
    /// Those in view, by their `value`. None for one that can't be chosen.
    values: Vec<Option<String>>,
    on: Action,
    act: view::Act,
    /// The button's, and the open menu's.
    button: FocusHandle,
    menu: FocusHandle,
    scroll: UniformListScrollHandle,
    /// Where the button is.
    bounds: Bounds<Pixels>,
}

impl Select {
    fn open(&mut self, own: &PaperSelectMenu, words: String, window: &mut Window, cx: &mut Context<Self>) {
        self.open = true;
        self.picked = own.children.iter().position(|node| matches!(node, Node::PaperSelectMenuItem(item) if item.value == own.value)).unwrap_or_default();
        self.scroll = UniformListScrollHandle::new();
        self.scroll.scroll_to_item(self.picked, ScrollStrategy::Center);
        self.search = own.searchable.then(|| {
            let field = PaperInput {
                r#type: InputType::Search,
                placeholder: if own.search_placeholder.is_empty() { words } else { own.search_placeholder.clone() },
                ..Default::default()
            };
            let field = cx.new(|cx| {
                let mut field = Input::new(&field, cx);
                field.is_strip = true;
                field
            });
            cx.subscribe_in(&field, window, |own, _, typed, window, cx| match typed {
                Typed::Changed => {
                    own.picked = 0;
                    own.scroll.scroll_to_item(0, ScrollStrategy::Top);
                    cx.notify();
                }
                Typed::Submitted => own.choose(own.picked, window, cx),
                Typed::Done | Typed::Left => {}
            })
            .detach();
            field
        });
        let focus = self.search.as_ref().map_or(self.menu.clone(), |field| field.focus_handle(cx));
        window.focus(&focus, cx);
        cx.notify();
    }

    fn close(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.open = false;
        window.focus(&self.button, cx);
        cx.notify();
    }

    fn choose(&mut self, place: usize, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(Some(value)) = self.values.get(place) {
            self.act.send(&self.on, value.clone(), cx);
            self.close(window, cx);
        }
    }

    fn on_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let last = self.values.len().saturating_sub(1);
        let page = (TALLEST / ROW) as usize;
        let next = match event.keystroke.key.as_str() {
            "down" if self.picked < last => self.picked + 1,
            "down" => 0,
            "up" => self.picked.checked_sub(1).unwrap_or(last),
            // In a search they move the caret
            "home" if self.search.is_none() => 0,
            "end" if self.search.is_none() => last,
            "pagedown" => (self.picked + page).min(last),
            "pageup" => self.picked.saturating_sub(page),
            "escape" => {
                self.close(window, cx);
                return cx.stop_propagation();
            }
            "enter" | "space" if self.search.is_none() => {
                self.choose(self.picked, window, cx);
                return cx.stop_propagation();
            }
            _ => return,
        };
        cx.stop_propagation();
        self.picked = next;
        self.scroll.scroll_to_item(next, ScrollStrategy::Nearest);
        cx.notify();
    }
}

impl Pen<'_, '_> {
    pub(super) fn checkbox(&mut self, own: &PaperCheckbox, at: Place) -> AnyElement {
        let (theme, checked, disabled, mut stop) = (self.theme, own.checked, own.disabled, self.stop(at));
        let (act, on) = (self.act.clone(), own.on_change.clone());
        let to = f32::from(u8::from(checked));
        let share = toward(at.child("checks").id(), to, to, t::SHORT_TRANSITION, t::EASE_STANDARD, self.window, self.cx);
        let grows = 0.4 + 0.6 * toward(at.child("grows").id(), to, to, t::SHORT_TRANSITION, t::EASE_EMPHASIZED, self.window, self.cx);
        let over = if disabled { 0. } else { self.view.touch.over(&at.id(), self.window) };
        let square = div()
            .flex_none()
            .size(px(t::ICON_SIZE_SMALL))
            .flex()
            .items_center()
            .justify_center()
            .rounded(px(t::BORDER_RADIUS_HALF))
            .border_1()
            .border_color(mix(theme.primary, share, mix(theme.border_emphasis, over, theme.border_strong)))
            .bg(mix(theme.primary, share, theme.surface_inset))
            .when(share > 0., |own| own.child(icon("check", t::TEXT_SIZE_3 * grows).text_color(theme.on_primary).opacity(share)));
        let label = (!own.label.is_empty()).then(|| {
            let line = div().text_size(px(t::TEXT_SIZE_2)).line_height(relative(1.25)).font_weight(FontWeight(t::WEIGHT_SEMIBOLD));
            line.child(SharedString::from(&own.label))
        });
        let description = (!own.description.is_empty()).then(|| {
            let line = div().text_size(px(t::TEXT_SIZE_1)).line_height(relative(1.35)).text_color(theme.text_subtle);
            line.child(SharedString::from(&own.description))
        });
        let words = div().flex().flex_col().min_w_0().gap(px(t::UIGAP_ONEFOURTH)).children(label).children(description);
        div()
            .id(at.id())
            .role(Role::CheckBox)
            .aria_toggled(if checked { Toggled::True } else { Toggled::False })
            .aria_label(own.label.clone())
            .flex()
            .flex_none()
            .items_start()
            .gap(px(t::UIGAP_THREEFOURTHS))
            .child(stop.shows_on(square))
            .child(words)
            .map(|own| match disabled {
                true => own.opacity(t::OPACITY_DISABLED).cursor_not_allowed(),
                false => self.touched(stop.on(own), at).cursor_pointer().on_click(move |_, _, cx| act.send(&on, !checked, cx)),
            })
            .into_any_element()
    }

    pub(super) fn selector(&mut self, own: &PaperSelector, at: Place) -> AnyElement {
        let across = own.direction == Direction::Horizontal;
        let mut children = Vec::new();
        let items = own.children.iter().filter_map(|node| if let Node::PaperSelectorItem(own) = node { Some(own) } else { None });
        let all: Vec<_> = items.filter(|own| !own.disabled).map(|own| (own.value.clone(), at.child(&own.value))).collect();
        // Tab gets to one of them, and the arrow keys to the others
        let holder = all.iter().find(|(value, _)| *value == own.value).or(all.first()).map(|(value, _)| value.clone());
        let tabs = self.tabs;
        for (place, node) in own.children.iter().enumerate() {
            children.push(match node {
                Node::PaperSelectorItem(item) => {
                    self.tabs = tabs && holder.as_ref() == Some(&item.value);
                    let drawn = self.selector_item(item, own, at.child(&item.value));
                    self.tabs = tabs;
                    drawn
                }
                node => self.node(node, at.child(place)),
            });
        }
        div()
            .id(at.id())
            .role(Role::RadioGroup)
            .flex()
            .flex_none()
            .w_full()
            .gap(px(t::UIGAP_HALF))
            .map(|own| if across { own.flex_wrap() } else { own.flex_col() })
            // Of the border around the chosen one
            .pt(px(t::BORDER_WIDTH))
            .pl(px(t::BORDER_WIDTH))
            .children(children)
            .map(|row| self.roves(row, &all, &own.value, &own.on_value_change))
            .into_any_element()
    }

    pub(super) fn selector_item(&mut self, item: &PaperSelectorItem, list: &PaperSelector, at: Place) -> AnyElement {
        let theme = self.theme;
        let mut stop = self.stop(at);
        let across = list.direction == Direction::Horizontal;
        let chosen = !item.value.is_empty() && item.value == list.value;
        let to = f32::from(u8::from(chosen));
        let share = toward(at.child("chosen").id(), to, to, t::SHORT_TRANSITION, t::EASE_STANDARD, self.window, self.cx);
        let touched = self.view.touch.share(&at.id(), self.window);
        let edge = mix(theme.primary_deep, share, theme.border_strong);
        let plain = matches!(item.icon.as_slice(), [Node::PaperIcon(_)]);
        let icons: Vec<AnyElement> = item
            .icon
            .iter()
            .map(|node| match node {
                Node::PaperIcon(own) => self.icon(own, t::ICON_SIZE_HUGE, at.child("icon")),
                node => self.node(node, at.child("icon")),
            })
            .collect();
        let title = div().text_size(px(t::TEXT_SIZE_3)).font_weight(FontWeight::MEDIUM).when(across, |own| own.whitespace_nowrap());
        let words = div().text_size(px(t::TEXT_SIZE_1)).font_weight(FontWeight::SEMIBOLD).text_color(theme.text_subtle);
        let (act, on, value) = (self.act.clone(), list.on_value_change.clone(), item.value.clone());
        let face = div()
            .flex()
            .flex_1()
            .items_center()
            .gap(px(t::UIGAP_THREEFOURTHS))
            .p(px(t::UIGAP))
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .border_color(edge)
            .bg(theme.surface_raised)
            // The border is twice as wide, without moving what's in it
            .when(chosen, |own| own.shadow(vec![shadow(0., 0., t::BORDER_WIDTH * share, edge)]))
            // A symbol doesn't make it any higher
            .when(!icons.is_empty(), |own| {
                own.child(div().flex_none().flex().items_center().text_color(theme.primary_ink).when(plain, |own| own.h_0()).children(icons))
            })
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .when(!across, |own| own.min_w_0())
                    .child(title.child(SharedString::from(&item.children)))
                    .when(!item.description.is_empty(), |own| own.child(words.child(styled(&item.description, &theme)))),
            );
        div()
            .id(at.id())
            .role(Role::RadioButton)
            .aria_label(item.children.clone())
            .aria_toggled(if chosen { Toggled::True } else { Toggled::False })
            .flex()
            .map(|own| if across { own.flex_1().min_w_auto() } else { own.w_full() })
            .child(sheet(edge, t::BORDER_RADIUS))
            .child(stop.shows_on(lifted(face, touched, self.window)))
            .map(|own| match item.disabled {
                true => own.opacity(t::OPACITY_DISABLED).cursor_not_allowed(),
                false => self.view.touch.follow(stop.on(own).cursor_pointer(), &at.id(), PRESSED, self.window).on_click(move |_, _, cx| {
                    if !chosen {
                        act.send(&on, value.clone(), cx);
                    }
                }),
            })
            .into_any_element()
    }

    pub(super) fn select_menu(&mut self, own: &PaperSelectMenu, at: Place) -> AnyElement {
        let theme = self.theme;
        let act = self.act.clone();
        let state = self.window.use_keyed_state(at.child("select").id(), self.cx, |_, cx| Select {
            open: false,
            search: None,
            picked: 0,
            values: Vec::new(),
            on: Action::default(),
            act,
            button: cx.focus_handle(),
            menu: cx.focus_handle(),
            scroll: UniformListScrollHandle::new(),
            bounds: Bounds::default(),
        });
        let items: Vec<&PaperSelectMenuItem> =
            own.children.iter().filter_map(|node| if let Node::PaperSelectMenuItem(item) = node { Some(item) } else { None }).collect();
        let chosen = items.iter().find(|item| item.value == own.value && !own.value.is_empty());
        let shown = match chosen {
            Some(item) => div().child(SharedString::from(&item.children)),
            None if own.placeholder.is_empty() => div().text_color(theme.text_faint).child(self.view.say("select.placeholder")),
            None => div().text_color(theme.text_faint).child(SharedString::from(&own.placeholder)),
        };
        let (open, focus) = (state.read(self.cx).open && !own.disabled, state.read(self.cx).button.clone());
        let follow = self.follow(&focus);
        let front = chosen.and_then(|item| match item.front.first() {
            Some(Node::PaperIcon(own)) => Some(self.icon(own, t::ICON_SIZE_MEDIUM, at.child("front"))),
            _ => (!item.icon.is_empty()).then(|| icon(item.icon.clone(), t::ICON_SIZE_MEDIUM).into_any_element()),
        });
        let place = canvas(
            {
                let state = state.clone();
                move |bounds, _, cx| state.update(cx, |own, _| own.bounds = bounds.dilate(px(1.)))
            },
            |_, _, _, _| {},
        );
        let press = {
            let (state, own, words) = (state.clone(), own.clone(), self.view.say("select.search"));
            move |_: &ClickEvent, window: &mut Window, cx: &mut App| {
                cx.stop_propagation();
                state.update(cx, |state, cx| state.open(&own, words.clone(), window, cx));
            }
        };
        let keys = {
            let (state, own, words) = (state.clone(), own.clone(), self.view.say("select.search"));
            move |event: &KeyDownEvent, window: &mut Window, cx: &mut App| {
                if matches!(event.keystroke.key.as_str(), "up" | "down") {
                    cx.stop_propagation();
                    state.update(cx, |state, cx| state.open(&own, words.clone(), window, cx));
                }
            }
        };
        let used = f32::from(u8::from(open || focus.is_focused(self.window)));
        let used = toward(at.child("used").id(), used, used, t::MEDIUM_TRANSITION, EASE, self.window, self.cx);
        let to = if open { 3. } else { 1. };
        let turn = toward(at.child("turns").id(), to, to, t::SHORT_TRANSITION, t::EASE_STANDARD, self.window, self.cx);
        let button = div()
            .id(at.id())
            .role(Role::ComboBox)
            .aria_label(self.name_of(if own.label.is_empty() { &own.placeholder } else { &own.label }))
            .aria_expanded(open)
            .relative()
            .flex()
            .items_center()
            .justify_between()
            .gap(px(t::UIGAP_HALF))
            .h(px(t::FIELD_SIZE_MEDIUM))
            .px(px(t::UIGAP))
            .rounded(px(t::CONTROL_RADIUS))
            .border_1()
            .map(|button| {
                if own.label.is_empty() {
                    return button.border_color(theme.border).bg(theme.surface_raised);
                }
                button.border_color(transparent_black()).children(name(&own.label, Edge::Used(used), t::CONTROL_RADIUS, theme.surface_raised, theme))
            })
            .text_size(px(t::TEXT_SIZE_3))
            .font_weight(FontWeight::MEDIUM)
            .track_focus(&focus.clone().tab_stop(self.tabs && !own.disabled))
            .child(div().flex_1().min_w_0().flex().items_center().gap(px(t::UIGAP_HALF)).children(front).child(shown.min_w_0().truncate()))
            .child(div().mx(px(-t::UIGAP_ONEFOURTH)).child(chevron(t::TEXT_SIZE_3, turn, theme.text_faint)))
            .child(place.absolute().inset_0())
            .map(|button| match own.disabled {
                true => button.opacity(0.45).cursor_not_allowed(),
                false => button.cursor_pointer().on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default()).on_click(press).on_key_down(keys),
            });
        let button = Ring::on(button, &focus, theme, self.window);
        div()
            .flex()
            .flex_col()
            .flex_none()
            .map(|field| if own.full_width { field.w_full() } else { field.min_w(px(t::SIZE_FIELD)) })
            .when(!own.label.is_empty(), |field| field.pt(px(name::HEIGHT / 2.)))
            .child(button)
            .children(follow)
            .when(open, |field| field.child(self.options(own, &items, &state, at)))
            .into_any_element()
    }

    /// The menu of one that's open.
    fn options(&mut self, own: &PaperSelectMenu, items: &[&PaperSelectMenuItem], state: &Entity<Select>, at: Place) -> AnyElement {
        let theme = self.theme;
        let field = state.read(self.cx).search.clone();
        let typed = field.as_ref().map(|field| field.read(self.cx).text.to_lowercase()).unwrap_or_default();
        let fits = |item: &PaperSelectMenuItem| {
            let own = format!("{} {} {}", item.children, item.value, item.description).to_lowercase();
            typed.split_whitespace().all(|word| own.contains(word))
        };
        let row = if items.iter().any(|item| !item.description.is_empty()) { TALL_ROW } else { ROW };
        let (values, items): (Vec<_>, Vec<_>) = items
            .iter()
            .filter(|item| fits(item))
            .map(|item| {
                let words = [&item.children, &item.icon, &item.description].map(SharedString::from);
                let picture = item.front.iter().find_map(|node| if let Node::PaperIcon(own) = node { Some(own) } else { None });
                let picture = picture.and_then(|own| self.shape(own, at.child(&item.value)));
                ((!item.disabled).then(|| item.value.clone()), (words, picture, item.disabled, item.value == own.value))
            })
            .unzip();
        let (picked, scroll, menu, bounds) = state.update(self.cx, |state, _| {
            (state.values, state.on) = (values, own.on_value_change.clone());
            (state.picked, state.scroll.clone(), state.menu.clone(), state.bounds)
        });
        let none = items.is_empty().then(|| {
            let words = div().px(px(t::UIGAP_THREEFOURTHS)).py(px(t::UIGAP_HALF)).text_size(px(t::TEXT_SIZE_2)).text_color(theme.text_subtle);
            words.child(self.view.say("select.noMatches"))
        });
        let wide = self.widest(&items.iter().map(|(words, ..)| words[0].clone()).collect::<Vec<_>>());
        let height = (items.len() as f32 * (row + GAP)).min(TALLEST);
        let subtle = theme.text_subtle;
        let (gutter, bar) = bar(Scrolled::Part(scroll.0.borrow().base_handle.clone()), Axis::Vertical, at.child("bar").id(), self.window, self.cx);
        let rows =
            {
                let state = state.clone();
                uniform_list(at.child("rows").id(), items.len(), move |range, window, cx| {
                    let option =
                        |place: usize| {
                            let ([words, symbol, about], picture, disabled, chosen) = items[place].clone();
                            let (state, hovered) = (state.clone(), state.clone());
                            let lit = f32::from(u8::from(place == picked && !disabled));
                            let lit = toward(("lit", place), lit, lit, t::TINY_TRANSITION, EASE, window, cx);
                            let own =
                                div()
                                    .id(place)
                                    .role(Role::ListBoxOption)
                                    .aria_label(words.clone())
                                    .aria_selected(chosen)
                                    .flex()
                                    .items_center()
                                    .gap(px(t::UIGAP_THREEFOURTHS))
                                    .w_full()
                                    .h(px(row))
                                    .px(px(t::UIGAP_THREEFOURTHS))
                                    .rounded(px(t::BORDER_RADIUS_HALF))
                                    .map(|own| match disabled {
                                        true => own.opacity(0.45).cursor_not_allowed(),
                                        false => own.cursor_pointer().bg(tint(theme.contrast, 0.06 * lit)).on_hover(move |is_over, _, cx| {
                                            if *is_over {
                                                hovered.update(cx, |state, cx| {
                                                    state.picked = place;
                                                    cx.notify();
                                                });
                                            }
                                        }),
                                    })
                                    .children(picture.map(|own| div().flex_none().size(px(t::ICON_SIZE_MEDIUM)).child(own.cover(Corners::default()))))
                                    .when(!symbol.is_empty(), |own| own.child(icon(symbol, t::ICON_SIZE_MEDIUM).text_color(theme.primary_ink)))
                                    .child(div().flex_1().min_w_0().child(div().truncate().child(words)).when(!about.is_empty(), |own| {
                                        own.child(div().truncate().text_size(px(t::TEXT_SIZE_1)).text_color(subtle).child(about))
                                    }))
                                    .when(chosen, |own| own.child(icon("check", t::ICON_SIZE_SMALL).text_color(theme.primary)))
                                    .on_click(move |_, window, cx| state.update(cx, |state, cx| state.choose(place, window, cx)));
                            div().w_full().h(px(row + GAP)).child(own)
                        };
                    range.map(option).collect::<Vec<_>>()
                })
            };
        let keys = state.clone();
        let menu = div()
            .id(at.child("menu").id())
            .role(Role::ListBox)
            .track_focus(&menu)
            .on_key_down(move |event, window, cx| keys.update(cx, |state, cx| state.on_key(event, window, cx)))
            .occlude()
            .on_any_mouse_down(|_, _, cx| cx.stop_propagation())
            .flex()
            .flex_col()
            .gap(px(t::UIGAP_ONEFOURTH))
            .w(wide.clamp(bounds.size.width.max(px(NARROWEST)), bounds.size.width.max(px(t::SIZE_MENU_MAX))))
            .p(px(t::UIGAP_HALF))
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .border_color(theme.border)
            .bg(theme.surface_raised)
            .shadow(vec![heavy_shadow()])
            .children(field)
            .children(none)
            // The last one has a gap after it too
            .child(div().relative().w_full().h(px(height)).mb(px(-GAP)).child(rows.track_scroll(&scroll).size_full().pr(gutter)).child(bar));
        // Above it, when there's more room
        let menu = anchored().attach(bounds, Anchor::BottomLeft).offset(point(px(0.), px(t::UIGAP_ONEFOURTH))).child(menu);
        let size = crate::inside(self.window).size;
        let away = state.clone();
        let cover = div().id(at.child("cover").id()).w(size.width).h(size.height).occlude().on_any_mouse_down(move |_, window, cx| {
            cx.stop_propagation();
            window.prevent_default();
            away.update(cx, |state, cx| state.close(window, cx));
        });
        div()
            .absolute()
            .child(deferred(anchored().position(inside(self.window).origin).child(cover)).with_priority(2))
            .child(deferred(menu).with_priority(3))
            .into_any_element()
    }

    /// How wide a menu of these is.
    fn widest(&self, all: &[SharedString]) -> Pixels {
        let mut longest: Vec<_> = all.iter().collect();
        longest.sort_unstable_by_key(|words| std::cmp::Reverse(words.len()));
        let run = TextStyle { font_family: FONT.into(), ..Default::default() }.to_run(0);
        let wide = |words: &SharedString| {
            let run = TextRun { len: words.len(), ..run.clone() };
            self.window.text_system().shape_line(words.clone(), px(t::TEXT_SIZE_3), &[run], None).width()
        };
        let around = t::UIGAP_HALF * 2. + t::UIGAP_THREEFOURTHS * 4. + t::ICON_SIZE_MEDIUM + t::ICON_SIZE_SMALL + t::UIGAP;
        longest.into_iter().take(LONGEST).map(wide).fold(px(0.), Pixels::max) + px(around)
    }

    pub(super) fn progress(&mut self, own: &PaperProgress, at: Place) -> AnyElement {
        let share = own.value.map(|value| self.grown(at, value / 100.));
        progress(at.id(), share, own.variant.map_or(self.theme.primary, |variant| self.theme.role(variant)), self.theme)
    }

    /// How long a bar for this share is, which grows there.
    pub(super) fn grown(&mut self, at: Place, share: f32) -> f32 {
        let share = share.clamp(0., 1.);
        toward(at.child("grows").id(), share, share, t::MID_TRANSITION, t::EASE_SYMMETRIC, self.window, self.cx)
    }
}

/// A bar that's this full, or on which something runs along for as long as nobody knows.
pub fn progress(id: ElementId, share: Option<f32>, color: Rgba, theme: Theme) -> AnyElement {
    const HEIGHT: f32 = t::THICKEST_BORDER_WIDTH * 2.;
    let bar = div().absolute().top_0().h(px(HEIGHT)).rounded(px(HEIGHT / 2.)).bg(color);
    let track = div().relative().flex_none().w_full().h(px(HEIGHT)).rounded(px(HEIGHT / 2.)).overflow_hidden().bg(tint(theme.contrast, 0.08));
    let bar = match share {
        Some(share) => bar.left_0().w(relative(share)).into_any_element(),
        None => {
            const WIDTH: f32 = 0.35;
            let time = Animation::new(Duration::from_millis(1100)).repeat_synced().with_easing(|along| t::EASE_INDETERMINATE.at(along)).with_max_fps(60.);
            let sweep = move |bar: Div, turn: f32| {
                // From before its start until past its end
                let from = -WIDTH + turn * (1. + WIDTH);
                bar.left(relative(from.max(0.))).w(relative((from + WIDTH).min(1.) - from.max(0.)))
            };
            bar.with_animation("sweep", time, sweep).into_any_element()
        }
    };
    track.id(id).role(Role::ProgressIndicator).child(bar).into_any_element()
}
