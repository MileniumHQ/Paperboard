//! Things to set, and the numbers that are dragged to what they should be.
use super::*;
use paper::lang::decimal;

/// The narrowest that a list's rows have what they set beside what it's called.
const ROOM: f32 = 480.;
const TRACK: f32 = t::THICKEST_BORDER_WIDTH * 2.;

/// What a control sets.
pub(super) struct Setting {
    pub name: String,
    /// It has a row of its own, and all of it.
    pub alone: bool,
}

/// Where someone drags a number to.
struct Slide {
    dragged: bool,
    /// Shown instead of what the panel says, until it says something else.
    at: Option<f64>,
    was: f64,
    track: Bounds<Pixels>,
}

impl Pen<'_, '_> {
    /// What a control is called: the setting it's in, or else what it says itself.
    pub(super) fn name_of(&self, own: &str) -> SharedString {
        self.setting.as_ref().map_or(own, |setting| &setting.name).to_string().into()
    }

    pub(super) fn setting_list(&mut self, own: &PaperSettingList, at: Place) -> AnyElement {
        let theme = self.theme;
        let (narrow, measure) = self.is_narrow(ROOM, at);
        let elsewhere = |node: &&Node| matches!(node, Node::PaperSettingItem(item) if item.only == Some(ShownIn::Browser));
        let shown: Vec<_> = own.children.iter().filter(|node| !elsewhere(node)).collect();
        let last = shown.len().saturating_sub(1);
        let mut rows = Vec::new();
        for (place, node) in shown.into_iter().enumerate() {
            let at = key_of(node).map_or(at.child(place), |key| at.child(key));
            let row = if let Node::PaperSettingItem(item) = node { self.setting_item(item, narrow, at) } else { self.node(node, at) };
            rows.push(div().when(place < last, |row| row.border_b_1().border_color(theme.border_subtle)).child(row));
        }
        div()
            .relative()
            .flex()
            .flex_col()
            .flex_none()
            .w_full()
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .border_color(theme.border)
            .bg(theme.surface_raised)
            .children(rows)
            .child(measure)
            .into_any_element()
    }

    pub(super) fn setting_item(&mut self, own: &PaperSettingItem, narrow: bool, at: Place) -> AnyElement {
        // What's typed in or dragged needs the room, and a switch doesn't
        let wide = own.children.iter().any(|node| matches!(node, Node::PaperInput(_) | Node::PaperRange(_)));
        let before = self.setting.replace(Setting { name: own.title.clone(), alone: narrow && wide });
        let controls = self.nodes(&own.children, at);
        self.setting = before;
        let (size, weight) = preset(PaperTextPreset::Label);
        let title = div().text_size(px(TEXT_SIZES[usize::from(size)])).font_weight(FontWeight(weight)).child(SharedString::from(&own.title));
        let title = title.when(own.family == TextFamily::Code, |title| title.font_family(FONT_CODE));
        let words = [&own.description, &own.warning].into_iter().filter(|own| !own.is_empty()).cloned().collect::<Vec<_>>().join(" ");
        let bold = words.len() - own.warning.len()..words.len();
        let highlights = (!bold.is_empty()).then(|| (bold, FontWeight::BOLD.into()));
        let about = (!words.is_empty())
            .then(|| StyledText::new(words).with_highlights(highlights))
            .map(|words| div().text_size(px(t::TEXT_SIZE_1)).font_weight(FontWeight::MEDIUM).text_color(self.theme.text_subtle).child(words));
        let control = div().flex().items_center().justify_end().max_w_full().children(controls);
        let row = div().id(at.id()).flex();
        let row = match narrow {
            true => {
                let (beside, under) = if wide { (None, Some(control.mt(px(t::UIGAP_HALF)))) } else { (Some(control.flex_none()), None) };
                let first = div().flex().items_center().gap(px(t::UIGAP)).child(title.flex_1().min_w_0()).children(beside);
                row.flex_col().gap(px(t::UIGAP_HALF)).p(px(t::UIGAP)).child(first).children(about).children(under)
            }
            false => {
                let words = div().flex().flex_col().flex_1().flex_basis(px(t::SIZE_FIELD)).min_w_0();
                row.flex_wrap()
                    .items_center()
                    .justify_between()
                    .gap(px(t::UIGAP))
                    .px(px(t::INSET))
                    .py(px(t::UIGAP))
                    .child(words.child(title).children(about))
                    .child(control.flex_none())
            }
        };
        row.into_any_element()
    }

    pub(super) fn range(&mut self, own: &PaperRange, at: Place) -> AnyElement {
        let theme = self.theme;
        let (min, max) = (own.min, if own.max > own.min { own.max } else { own.min + 100. });
        let step = own.step.filter(|step| *step > 0.).unwrap_or(1.);
        let state =
            self.window.use_keyed_state(at.child("slide").id(), self.cx, |_, _| Slide { dragged: false, at: None, was: own.value, track: Bounds::default() });
        let value = state.update(self.cx, |state, _| {
            if state.was != own.value {
                (state.was, state.at) = (own.value, state.at.filter(|_| state.dragged));
            }
            state.at.unwrap_or(own.value).max(min).min(max)
        });
        let share = |value: f64| ((value - min) / (max - min)) as f32;
        // Without what adding tenths leaves behind
        let digits = step.to_string().split_once('.').map_or(0, |(_, digits)| digits.len());
        let fit = move |value: f64| {
            let near = min + ((value - min) / step).round() * step;
            format!("{near:.digits$}").parse().unwrap_or(near).max(min).min(max)
        };
        let under = move |track: Bounds<Pixels>, x: Pixels| fit(min + f64::from((x - track.left()) / track.size.width).clamp(0., 1.) * (max - min));
        let words = own.format_value.replace("{value}", &decimal(&self.view.lang(), value));

        let overlay = canvas(
            {
                let state = state.clone();
                move |bounds, _, cx| state.update(cx, |state, _| state.track = bounds)
            },
            {
                let (state, act, on) = (state.clone(), self.act.clone(), own.on_change.clone());
                move |_, _, window, cx| {
                    if !state.read(cx).dragged {
                        return;
                    }
                    let moved = state.clone();
                    window.on_mouse_event(move |event: &MouseMoveEvent, _, _, cx| {
                        moved.update(cx, |state, cx| {
                            let now = Some(under(state.track, event.position.x));
                            if state.dragged && state.at != now {
                                state.at = now;
                                cx.notify();
                            }
                        });
                    });
                    window.on_mouse_event(move |_: &MouseUpEvent, _, _, cx| {
                        let went = state.update(cx, |state, cx| {
                            cx.notify();
                            std::mem::take(&mut state.dragged).then_some(state.at).flatten().filter(|at| *at != state.was)
                        });
                        if let Some(value) = went {
                            act.send(&on, value, cx);
                        }
                    });
                }
            },
        );
        let bar = div().h_full().w(relative(share(value))).rounded(px(TRACK / 2.)).bg(theme.primary);
        let ticks = own.marks.iter().filter(|mark| (min..=max).contains(mark)).map(|mark| {
            let color = if *mark <= value { theme.primary } else { theme.border_strong };
            // The last one would be past the end
            div().absolute().top(px(TRACK + t::UIGAP_HALF)).left(relative(share(*mark))).ml(px(-share(*mark))).w(px(1.)).h(px(t::UIGAP_HALF)).bg(color)
        });
        let focus = self.window.use_keyed_state(at.child("focus").id(), self.cx, |_, cx| cx.focus_handle()).read(self.cx).clone();
        let follow = self.follow(&focus);
        let used = focus.is_focused(self.window) && self.window.last_input_was_keyboard();
        let track = div()
            .relative()
            .w_full()
            .h(px(TRACK))
            .rounded(px(TRACK / 2.))
            .bg(mix(theme.contrast, 0.08, theme.surface_raised))
            .child(bar)
            .children(ticks)
            .children(used.then(|| div().absolute().inset(px(-4.)).border_2().border_color(theme.primary).rounded(px(TRACK / 2. + 4.))));
        let said = (!words.is_empty()).then(|| div().flex().justify_end().font_weight(FontWeight::SEMIBOLD).child(words.clone()));
        let slider = div()
            .id(at.id())
            .role(Role::Slider)
            .aria_label(self.name_of(""))
            .aria_numeric_value(value)
            .aria_min_numeric_value(min)
            .aria_max_numeric_value(max)
            .aria_value(words)
            .relative()
            .flex()
            .flex_col()
            .gap(px(t::UIGAP_HALF))
            .py(px(t::UIGAP_HALF))
            .rounded(px(t::BORDER_RADIUS_HALF))
            .map(|own| match &self.setting {
                Some(Setting { alone: false, .. }) => own.w(px(t::SIZE_FIELD_WIDE)),
                _ => own.w_full(),
            })
            .children(said)
            .child(track)
            .child(overlay.absolute().inset_0());
        if own.disabled {
            return slider.opacity(0.45).cursor_not_allowed().into_any_element();
        }
        let (act, on) = (self.act.clone(), own.on_change.clone());
        let pressed = state.clone();
        slider
            // Pressed, it's what the arrow keys are for next
            .track_focus(&focus.tab_stop(self.tabs))
            .children(follow)
            .cursor_pointer()
            .on_mouse_down(MouseButton::Left, move |event, _, cx| {
                pressed.update(cx, |state, cx| {
                    (state.dragged, state.at) = (true, Some(under(state.track, event.position.x)));
                    cx.notify();
                });
            })
            .on_key_down(move |event, _, cx| {
                let page = step.max((max - min) / 10.);
                let next = match event.keystroke.key.as_str() {
                    "right" | "up" => value + step,
                    "left" | "down" => value - step,
                    "pageup" => value + page,
                    "pagedown" => value - page,
                    "home" => min,
                    "end" => max,
                    _ => return,
                };
                cx.stop_propagation();
                let next = fit(next);
                if next != value {
                    state.update(cx, |state, cx| {
                        state.at = Some(next);
                        cx.notify();
                    });
                    act.send(&on, next, cx);
                }
            })
            .into_any_element()
    }
}
