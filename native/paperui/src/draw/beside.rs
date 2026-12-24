//! Something to choose from, and beside it what's chosen. Where there's no room for both, what's
//! chosen covers the rest, with a way back.
use super::*;

/// The narrowest that a menu, and a list, have what's chosen beside them.
pub(super) const PANEL: f32 = 520.;
const SPLIT: f32 = 680.;

type Back = Box<dyn Fn(&mut Window, &mut App)>;
/// A symbol, or none, and the words.
type Title = (String, String);

/// What covers the page that it's in.
pub(super) struct Over {
    title: Title,
    back: Back,
    page: Div,
}

impl Pen<'_, '_> {
    pub(super) fn panel(&mut self, own: &PaperPanel, at: Place) -> AnyElement {
        let (narrow, measure) = self.is_narrow(PANEL, at);
        let open = self.window.use_keyed_state(at.child("open").id(), self.cx, |_, _| false);
        if !narrow {
            // Made narrow, the window still shows what's chosen
            open.update(self.cx, |open, _| *open = true);
        }
        let root = div().id(at.id()).relative().flex().flex_1().min_w_0().min_h_0().child(measure);
        if narrow && !*open.read(self.cx) {
            let before = self.pages.replace(open);
            let menu = self.nodes(&own.menu, at.child("menu"));
            self.pages = before;
            return root.flex_col().children(menu).into_any_element();
        }
        if narrow {
            let back: Back = Box::new(move |_, cx| {
                open.update(cx, |open, cx| {
                    *open = false;
                    cx.notify();
                })
            });
            let title = chosen(&own.menu);
            let before = std::mem::replace(&mut self.named, title.1.clone());
            let page = column().children(self.nodes(&own.children, at));
            self.named = before;
            return root.child(self.whole(Some((title, back)), page, at)).into_any_element();
        }
        let menu = self.nodes(&own.menu, at.child("menu"));
        let page = column().children(self.nodes(&own.children, at));
        root.children(menu).child(self.whole(None, page, at)).into_any_element()
    }

    pub(super) fn split(&mut self, own: &PaperSplit, at: Place) -> AnyElement {
        let (narrow, measure) = self.is_narrow(SPLIT, at);
        let root = div().id(at.id()).relative().flex().flex_1().min_w_0().min_h_0().gap(px(t::UIGAP)).child(measure);
        let side = column().children(self.nodes(&own.side, at.child("side")));
        if narrow {
            if own.detail_active {
                let (act, on) = (self.act.clone(), own.on_detail_close.clone());
                let back: Back = Box::new(move |_, cx| act.send(&on, Value::Null, cx));
                let page = column().p(px(t::UIGAP)).children(self.nodes(&own.children, at));
                self.over = Some(Over { title: (String::new(), own.detail_title.clone()), back, page });
            }
            return root.child(side).into_any_element();
        }
        let side = side.flex_none().w(px(t::SIZE_SPLIT_SIDE));
        root.child(side).child(column().children(self.nodes(&own.children, at))).into_any_element()
    }

    /// Whether it has less room than this, and what finds that out.
    pub(super) fn is_narrow(&mut self, least: f32, at: Place) -> (bool, Div) {
        // Until it's known, it's as wide as the window
        let width = self.window.viewport_size().width;
        let state = self.window.use_keyed_state(at.child("narrow").id(), self.cx, |_, _| width < px(least));
        let narrow = *state.read(self.cx);
        let measure = canvas(
            move |bounds, _, cx| {
                let now = bounds.size.width < px(least);
                if now != narrow {
                    cx.defer(move |cx| {
                        state.update(cx, |narrow, cx| {
                            *narrow = now;
                            cx.notify();
                        })
                    });
                }
            },
            |_, _, _, _| {},
        );
        (narrow, div().absolute().inset_0().child(measure.size_full()))
    }

    /// A page, with what covers it if something in it does. Its bar has the way back from whichever
    /// is on top, and names both. One that's always there has a bar only while it's covered.
    pub(super) fn whole(&mut self, own: Option<(Title, Back)>, page: Div, at: Place) -> Div {
        let (title, back) = own.unzip();
        let mut titles: Vec<Title> = title.into_iter().collect();
        let Some(over) = self.over.take() else {
            return column().children(back.map(|back| self.bar(titles, back, at))).child(page);
        };
        titles.push(over.title);
        // It's still laid out, as that tells whether there's room for both by now
        let page = page.absolute().inset_0().invisible();
        column().child(self.bar(titles, over.back, at)).child(column().relative().child(page).child(over.page))
    }

    fn bar(&mut self, titles: Vec<Title>, back: Back, at: Place) -> Div {
        let theme = self.theme;
        let button = PaperButton {
            variant: PaperButtonVariant::Text,
            icon: true,
            title: self.view.say("back"),
            children: nodes![PaperIcon { symbol: "arrow_back".into(), ..Default::default() }],
            ..Default::default()
        };
        let button = self.button_that(&button, at.child("back"), back);
        let last = titles.len().saturating_sub(1);
        let titles = titles.into_iter().enumerate().flat_map(|(place, (symbol, title))| {
            let between = (place > 0).then(|| div().flex_none().text_color(theme.text_subtle).child("›"));
            let title = div().min_w_0().truncate().child(SharedString::from(title));
            let symbol = (!symbol.is_empty()).then(|| div().flex_none().child(icon(symbol, t::ICON_SIZE_MEDIUM)));
            [between, symbol, Some(if place == last { title } else { title.flex_none() })].into_iter().flatten()
        });
        div()
            .flex()
            .flex_none()
            .items_center()
            .gap(px(t::UIGAP_HALF))
            .h(px(t::SIZE_BAR))
            .px(px(t::UIGAP_HALF))
            .bg(theme.surface_sunken)
            .border_b_1()
            .border_color(theme.border)
            .text_size(px(t::TEXT_SIZE_4))
            .font_weight(FontWeight::BOLD)
            .child(button)
            .children(titles)
    }

    pub(super) fn chip(&mut self, own: &PaperChip, at: Place) -> AnyElement {
        let (theme, stop) = (self.theme, self.stop(at));
        let (act, on) = (self.act.clone(), own.on_click.clone());
        let (background, border, ink): (Hsla, Hsla, Hsla) = match own.selected {
            true => (tint(theme.primary, 0.12), tint(theme.primary, 0.4), theme.primary_ink.into()),
            false => (theme.surface_raised.into(), theme.border.into(), theme.text_subtle.into()),
        };
        div()
            .id(at.id())
            .role(Role::Button)
            .aria_label(own.children.clone())
            .aria_toggled(if own.selected { Toggled::True } else { Toggled::False })
            .flex()
            .flex_none()
            .items_center()
            .gap(px(t::UIGAP_HALF))
            .h(px(t::CONTROL_SIZE_SMALL))
            .px(px(t::UIGAP_THREEFOURTHS))
            .rounded_full()
            .border_1()
            .border_color(border)
            .bg(background)
            .text_color(ink)
            .text_size(px(t::TEXT_SIZE_2))
            .font_weight(FontWeight(t::WEIGHT_SEMIBOLD))
            .whitespace_nowrap()
            .cursor_pointer()
            .map(|own| stop.on(own))
            .focus_visible(ring(theme))
            .when(!own.selected, |own| own.hover(move |style| style.bg(theme.surface_inset).text_color(theme.text)))
            .on_click(move |_, _, cx| act.send(&on, Value::Null, cx))
            .when(!own.icon.is_empty(), |chip| chip.child(icon(own.icon.clone(), t::TEXT_SIZE_2)))
            .child(SharedString::from(&own.children))
            .children(own.count.map(|count| div().font_weight(FontWeight::BOLD).opacity(0.75).child(count.to_string())))
            .into_any_element()
    }
}

fn column() -> Div {
    div().flex().flex_col().flex_1().min_w_0().min_h_0()
}

/// The words of what's chosen in a menu.
fn chosen(menu: &[Node]) -> Title {
    let items = menu.iter().filter_map(|node| if let Node::PaperList(list) = node { Some(list) } else { None });
    let mut items = items.flat_map(|list| list.children.iter().map(move |node| (list, node)));
    items
        .find_map(
            |(list, node)| {
                if let Node::PaperListItem(item) = node { (item.value == list.value).then(|| (item.icon.clone(), item.children.clone())) } else { None }
            },
        )
        .unwrap_or_default()
}
