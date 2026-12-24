//! Words that look different in parts.
use super::*;
use paper::styled::{Ink, Look};

type Part = fn(&mut Look) -> &mut bool;

/// Each with its symbol, and what it's called among the words.
const FORMATS: [(&str, &str, Part); 5] = [
    ("format_bold", "styled.bold", |look| &mut look.bold),
    ("format_italic", "styled.italic", |look| &mut look.italic),
    ("format_underlined", "styled.underline", |look| &mut look.underline),
    ("format_strikethrough", "styled.strikethrough", |look| &mut look.strikethrough),
    ("blur_on", "styled.hidden", |look| &mut look.hidden),
];

impl Pen<'_, '_> {
    pub(super) fn styled_input(&mut self, own: &PaperStyledInput, at: Place) -> AnyElement {
        self.seen.insert(at.id());
        let entity = match self.view.inputs.get(&at.id()) {
            Some(entity) => entity.clone(),
            None => {
                let entity = self.cx.new(|cx| Input::styled(own, cx));
                let act = self.act.clone();
                self.cx
                    .subscribe(&entity, move |_, input, typed, cx| {
                        if let (Typed::Changed, Some(on)) = (typed, input.read(cx).on_styled()) {
                            let written = input.update(cx, |input, _| input.tell());
                            act.send(&on, written, cx);
                        }
                    })
                    .detach();
                // What's pressed above it is what the words at the caret look like
                self.cx.observe(&entity, |_, _, cx| cx.notify()).detach();
                if own.auto_focus {
                    let focus = entity.focus_handle(self.cx);
                    self.window.focus(&focus, self.cx);
                }
                self.view.inputs.insert(at.id(), entity.clone());
                entity
            }
        };
        let name = self.setting.as_ref().map(|own| own.name.clone()).unwrap_or_default();
        entity.update(self.cx, |input, _| {
            input.describe_styled(own);
            input.name = name;
        });
        let mut look = entity.read(self.cx).look();
        let mut tools = Vec::new();
        for (symbol, words, which) in FORMATS.into_iter().take(if own.hides { 5 } else { 4 }) {
            let on = *which(&mut look);
            tools.push(self.tool(&entity, symbol, words, Some(on), at, move |look| *which(look) = !on));
        }
        tools.push(self.tool(&entity, "format_clear", "styled.clear", None, at, |look| *look = Look::default()));
        let mut swatches = Vec::new();
        for color in &own.colors {
            let Some(ink) = Ink::from_hex(&color.color) else { continue };
            swatches.push(self.swatch(&entity, color, ink, look.ink == Some(ink), at));
        }
        let row = |own: Vec<AnyElement>| div().flex().flex_wrap().gap(px(t::UIGAP_ONEFOURTH)).children(own);
        let focus = entity.focus_handle(self.cx);
        let follow = self.follow(&focus);
        div()
            .flex()
            .flex_col()
            .w_full()
            .gap(px(t::UIGAP_HALF))
            .child(row(tools))
            .when(!swatches.is_empty(), |own| own.child(row(swatches).w(px(8. * t::CONTROL_SIZE_TINY + 7. * t::UIGAP_ONEFOURTH))))
            .child(entity)
            .children(follow)
            .into_any_element()
    }

    fn tool(&mut self, of: &Entity<Input>, symbol: &str, words: &str, on: Option<bool>, at: Place, turn: impl Fn(&mut Look) + 'static) -> AnyElement {
        let button = PaperButton {
            size: ControlSize::Tiny,
            icon: true,
            title: WORDS.get(&self.view.lang(), words, &[]),
            pressed: on,
            children: nodes![PaperIcon { symbol: symbol.into(), ..Default::default() }],
            ..Default::default()
        };
        let input = of.clone();
        self.button_that(&button, at.child(symbol), move |window, cx| input.update(cx, |input, cx| input.turn(&turn, window, cx)))
    }

    /// Shows the color as the words will have it.
    fn swatch(&mut self, of: &Entity<Input>, color: &StyledColor, ink: Ink, on: bool, at: Place) -> AnyElement {
        let (theme, at, input) = (self.theme, at.child(&color.color), of.clone());
        let dot = div().size(px(t::SWATCH_SIZE_MEDIUM)).rounded_full().bg(crate::styled::ink(ink, &theme));
        let stop = self.stop(at);
        let own = div()
            .id(at.id())
            .role(Role::Button)
            .aria_label(SharedString::from(&color.name))
            .aria_toggled(if on { Toggled::True } else { Toggled::False })
            .relative()
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .size(px(t::CONTROL_SIZE_TINY))
            .rounded(px(t::BORDER_RADIUS_HALF))
            .cursor_pointer()
            .when(on, |own| own.bg(tint(theme.contrast, 0.14)))
            .hover(move |style| style.bg(tint(theme.contrast, 0.08)));
        stop.on(own)
            .focus_visible(ring(theme))
            .when(self.hints, |own| own.tooltip(hint(&color.name)))
            .on_click(move |_, window, cx| input.update(cx, |input, cx| input.turn(|look| look.ink = Some(ink), window, cx)))
            .child(dot)
            .into_any_element()
    }
}
