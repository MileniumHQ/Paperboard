//! Something to choose from, and beside it what's chosen. Where there's no room for both, what's
//! chosen covers the rest, with a way back.
use std::{
    rc::Rc,
    time::{Duration, Instant},
};

use super::{Place as At, *};
use crate::files::{NARROW, photos_edge};

/// The narrowest that a menu, and a list, have what's chosen beside them.
pub(crate) const PANEL: f32 = 520.;
pub(super) const SPLIT: f32 = 680.;
/// And tabs down their side: a phone's width and a half.
const SIDE: f32 = PANEL * 1.5;

pub(super) type Back = Rc<dyn Fn(&mut App)>;

/// Where someone is in what's drawn: the bar over it names these.
#[derive(Clone)]
pub struct Place {
    pub title: SharedString,
    /// Leaves it for the one before.
    pub back: Option<Back>,
}

/// The page that someone just came from. It goes on being drawn until the one they're on now has taken its place.
pub(crate) struct Turn {
    left: Vec<Node>,
    /// They went into something, and not back out of it.
    deeper: bool,
    since: Instant,
}

impl Turn {
    /// From what a view showed to what it shows next, when someone went into a place that can be left, or out of it. What
    /// stays the same page only shows something else, as a list of files does in the next folder.
    pub fn between(before: &Node, now: &Node) -> Option<Self> {
        let (before, now) = (places_of(before)?, places_of(now)?);
        let depth = |own: &PaperPlaces| own.places.iter().filter(|place| !place.on_back.is_none()).count();
        let page = |own: &PaperPlaces| own.children.first().map(|node| (std::mem::discriminant(node), key_of(node).map(String::from)));
        let (from, to) = (depth(before), depth(now));
        let turns = from != to && page(before) != page(now);
        turns.then(|| Self { left: before.children[..pages(&before.children)].to_vec(), deeper: to > from, since: Instant::now() })
    }
}

fn places_of(root: &Node) -> Option<&PaperPlaces> {
    let mut found = None;
    root.each(&mut |node| {
        if let Node::PaperPlaces(own) = node {
            found = found.or(Some(own));
        }
    });
    found
}

/// How many of these are the page itself. The menus and dialogs over it come after.
fn pages(nodes: &[Node]) -> usize {
    nodes.iter().position(|node| matches!(node, Node::PaperModal(_) | Node::PaperContextMenu(_))).unwrap_or(nodes.len())
}

/// How long a page takes to come over another, or to leave it.
const SLIDES: Duration = Duration::from_millis(300);

/// Whether something that covers a page is there, and since when it comes or leaves.
struct Slide {
    is_open: bool,
    leaves: bool,
    since: Option<Instant>,
}

/// How far that is by now.
pub(super) struct Slid {
    slide: Entity<Slide>,
    /// 1 where it covers all of the page, and 0 while it isn't there.
    share: f32,
    pub leaves: bool,
}

impl Slid {
    /// What takes it away: it leaves first, so that it shows the same until it's gone.
    pub fn back(&self, then: impl Fn(&mut App) + 'static) -> Back {
        let (slide, then) = (self.slide.clone(), Rc::new(then));
        Rc::new(move |cx| {
            if is_still(cx) {
                return then(cx);
            }
            slide.update(cx, |slide, cx| {
                (slide.leaves, slide.since) = (true, Some(Instant::now()));
                cx.notify();
            });
            let then = then.clone();
            cx.spawn(async move |cx| {
                cx.background_executor().timer(SLIDES).await;
                cx.update(|cx| then(cx));
            })
            .detach();
        })
    }
}

/// What covers the page that it's in.
pub(super) struct Over(pub Div, pub Slid);

impl Pen<'_, '_> {
    pub(super) fn panel(&mut self, own: &PaperPanel, at: At) -> AnyElement {
        let (narrow, measure) = self.is_narrow(PANEL, at);
        if let [Node::PaperList(menu)] = &own.menu[..]
            && menu.direction == Direction::Horizontal
        {
            let menu = PaperList { direction: if narrow { Direction::Horizontal } else { Direction::Vertical }, clear: true, ..menu.clone() };
            let menu = self.nodes(&[menu.into()], at.child("menu"));
            // It fills a dialog, whose corner isn't cut from what's in it
            let menu = div().flex().flex_col().flex_none().bg(self.theme.surface).when(!narrow, |own| own.rounded_bl(px(t::BORDER_RADIUS - 1.))).children(menu);
            let page = self.roomy(&own.children, at);
            let root = div().id(at.id()).relative().flex().flex_1().min_w_0().min_h_0().child(measure).child(menu).child(page);
            return if narrow { root.flex_col() } else { root }.into_any_element();
        }
        let open = self.window.use_keyed_state(at.child("open").id(), self.cx, |_, _| false);
        if !narrow {
            // Made narrow, the window still shows what's chosen
            open.update(self.cx, |open, _| *open = true);
        }
        let root = div().id(at.id()).relative().flex().flex_1().min_w_0().min_h_0().child(measure);
        let is_open = *open.read(self.cx);
        let slid = self.slid(at, is_open, is_open, narrow);
        let title = chosen(&own.menu);
        if narrow {
            let menu = (slid.share < 1.).then(|| {
                let before = self.pages.replace(open.clone());
                let menu = self.nodes(&own.menu, at.child("menu"));
                self.pages = before;
                div().flex().flex_col().children(menu)
            });
            if !is_open {
                return root.flex_col().children(menu.map(|own| own.flex_1().min_h_0())).into_any_element();
            }
            if !slid.leaves {
                let back = slid.back(move |cx| {
                    open.update(cx, |open, cx| {
                        *open = false;
                        cx.notify();
                    })
                });
                self.stands.push(Place { title: title.clone().into(), back: Some(back) });
            }
            let before = std::mem::replace(&mut self.named, title);
            let page = self.roomy(&own.children, at);
            self.named = before;
            let page = self.whole(page);
            return root.child(self.cover(menu.unwrap_or_else(div), page, slid.share)).into_any_element();
        }
        let menu = self.nodes(&own.menu, at.child("menu"));
        self.stands.push(Place { title: title.into(), back: None });
        let page = self.roomy(&own.children, at);
        root.children(menu).child(self.whole(page)).into_any_element()
    }

    /// These, which look different where there's only a phone's room for them.
    fn roomy(&mut self, nodes: &[Node], at: At) -> Div {
        // Told apart by as little as photos are moved in by it
        let (width, measure) = self.by_room(at.child("roomy"), |width| px((f32::from(width) / 20.).ceil() * 20.));
        let before = (self.slim, self.photos_edge);
        self.has_room(width);
        let page = column().relative().child(measure).children(self.nodes(nodes, at));
        (self.slim, self.photos_edge) = before;
        page
    }

    pub(super) fn has_room(&mut self, width: Pixels) {
        self.slim = width <= px(NARROW);
        self.photos_edge = photos_edge(width);
    }

    /// What's shown, and a list at its end, or over it on a phone.
    pub(super) fn aside(&mut self, own: &PaperAside, at: At) -> AnyElement {
        let narrow = self.on_phone();
        let aside = self.nodes(&own.aside, at.child("aside"));
        let page = self.roomy(&own.children, at);
        let theme = self.theme;
        let aside = div().flex().flex_none().flex_col().min_h_0().child(ground(theme.surface)).border_color(theme.border_subtle).children(aside);
        let root = div().id(at.id()).flex().flex_1().min_w_0().min_h_0();
        match narrow {
            true => root.flex_col().child(aside.w_full().max_h(relative(0.3)).border_b_1()).child(page),
            false => root.child(page).child(aside.w(px(t::SIZE_FIELD_WIDE)).border_l_1()),
        }
        .into_any_element()
    }

    /// The window is as narrow as a phone.
    pub(super) fn on_phone(&self) -> bool {
        crate::inside(self.window).size.width < px(PANEL)
    }

    pub(super) fn tabs_of(&mut self, own: &PaperTabs, at: At) -> AnyElement {
        let has_side = crate::inside(self.window).size.width >= px(SIDE);
        let vertical = own.vertical && has_side;
        let tabs = own.tabs.iter().map(|node| match node {
            Node::PaperList(list) => {
                let direction = if vertical { Direction::Vertical } else { Direction::Horizontal };
                PaperList { direction, compact: vertical || self.on_phone(), flex: true, ..list.clone() }.into()
            }
            other => other.clone(),
        });
        let tabs: Vec<Node> = tabs.collect();
        let tabs = div().flex().flex_1().min_w_0().min_h_0().children(self.nodes(&tabs, at.child("tabs")));
        let mut tools = own.tools.clone();
        if has_side {
            let (symbol, title) = if vertical { ("top_panel_open", "tabs.alongTop") } else { ("side_navigation", "tabs.downSide") };
            tools.extend(nodes![PaperButton {
                key: "turn".into(),
                size: ControlSize::Tiny,
                icon: true,
                title: self.view.say(title),
                on_click: own.on_turn.clone(),
                children: nodes![PaperIcon { symbol: symbol.into(), ..Default::default() }],
                ..Default::default()
            }]);
        }
        let tools = self.nodes(&tools, at.child("tools"));
        let tools = div().flex().flex_none().items_center().gap(px(t::UIGAP_HALF)).px(px(t::UIGAP_HALF)).children(tools);
        let bar = div().flex().flex_none().bg(self.theme.surface_inset);
        let bar = match vertical {
            true => bar.flex_col().h_full().child(tabs).child(tools.py(px(t::UIGAP_HALF))),
            false => bar.w_full().items_center().child(tabs).child(tools),
        };
        let page = column().children(self.nodes(&own.children, at));
        div().id(at.id()).flex().flex_1().min_w_0().min_h_0().when(!vertical, |own| own.flex_col()).child(bar).child(page).into_any_element()
    }

    pub(super) fn split(&mut self, own: &PaperSplit, at: At) -> AnyElement {
        let (narrow, measure) = self.is_narrow(SPLIT, at);
        let root = div().id(at.id()).relative().flex().flex_1().min_w_0().min_h_0().gap(px(t::UIGAP)).child(measure);
        let side = column().children(self.nodes(&own.side, at.child("side")));
        let slid = self.slid(at, own.detail_active, own.detail_active, narrow);
        if own.detail_active && !slid.leaves {
            let (act, on) = (self.act.clone(), own.on_detail_close.clone());
            let back = narrow.then(|| slid.back(move |cx| act.send(&on, Value::Null, cx)));
            self.stands.push(Place { title: own.detail_title.clone().into(), back });
        }
        if narrow {
            if own.detail_active {
                let before = std::mem::replace(&mut self.named, own.detail_title.clone());
                let page = column().children(self.nodes(&own.children, at));
                self.named = before;
                self.over = Some(Over(page, slid));
            }
            return root.child(side).into_any_element();
        }
        let side = side.flex_none().w(px(t::SIZE_SPLIT_SIDE));
        root.child(side).child(column().children(self.nodes(&own.children, at))).into_any_element()
    }

    /// Whether it has less room than this, and what finds that out.
    pub(super) fn is_narrow(&mut self, least: f32, at: At) -> (bool, Div) {
        self.by_room(at, move |width| width < px(least))
    }

    /// What follows from how much room it has, and what finds that out.
    pub(super) fn by_room<T: Copy + PartialEq + 'static>(&mut self, at: At, follows: impl Fn(Pixels) -> T + 'static) -> (T, Div) {
        // Until it's known, it's as wide as the window
        let width = crate::inside(self.window).size.width;
        let state = self.window.use_keyed_state(at.child("room").id(), self.cx, |_, _| follows(width));
        let before = *state.read(self.cx);
        let measure = canvas(
            move |bounds, _, cx| {
                let now = follows(bounds.size.width);
                if now != before {
                    cx.defer(move |cx| {
                        state.update(cx, |own, cx| {
                            *own = now;
                            cx.notify();
                        })
                    });
                }
            },
            |_, _, _, _| {},
        );
        (before, div().absolute().inset_0().child(measure.size_full()))
    }

    /// A page, with what covers it if something in it does.
    pub(super) fn whole(&mut self, page: Div) -> Div {
        let Some(Over(over, slid)) = self.over.take() else { return column().child(page) };
        self.cover(page, over, slid.share)
    }

    /// A page, and another that's this far over it.
    fn cover(&self, page: Div, over: Div, share: f32) -> Div {
        // It's still laid out, as that tells whether there's room for both by now
        let (page, over) = (page.absolute().inset_0(), div().size_full().relative().flex().flex_col().child(ground(self.theme.surface)).child(over));
        if share >= 1. {
            return column().relative().child(page.invisible()).child(over);
        }
        let over = column()
            .relative()
            .left(relative(1. - share))
            .occlude()
            .child(div().absolute().top_0().bottom_0().left(px(-t::BORDER_WIDTH)).w(px(t::BORDER_WIDTH)).bg(self.theme.border))
            .child(over);
        column().relative().overflow_hidden().child(page).child(over)
    }

    /// How far something is that covers a page while it's `open`. It comes and leaves only where it covers it: a window
    /// that's made narrow has it there at once. `was` is how it is before it's drawn for the first time.
    pub(super) fn slid(&mut self, at: At, was: bool, open: bool, covers: bool) -> Slid {
        let slide = self.window.use_keyed_state(at.child("slide").id(), self.cx, |_, _| Slide { is_open: was, leaves: false, since: None });
        let moves = covers && open && !is_still(self.cx);
        let (since, leaves) = slide.update(self.cx, |own, _| {
            if own.is_open != open {
                *own = Slide { is_open: open, leaves: false, since: moves.then(Instant::now) };
            }
            (own.since, own.leaves)
        });
        let along = since.map_or(1., |since| (since.elapsed().as_secs_f32() / SLIDES.as_secs_f32()).min(1.));
        if along < 1. {
            self.window.request_animation_frame();
        }
        let along = ease_out_quint()(along);
        let share = match (open, leaves) {
            (false, _) => 0.,
            (_, true) => 1. - along,
            _ => along,
        };
        Slid { slide, share, leaves }
    }

    /// Whether a dialog is a page of its own, as on a phone.
    pub(super) fn covers(&self) -> impl Fn(&PaperModal) -> bool + use<> {
        let narrow = self.on_phone();
        move |own| narrow && !own.page.is_empty()
    }

    pub(super) fn covering(&mut self, own: &PaperModal, at: At) -> AnyElement {
        let slid = self.slid(at, false, true, true);
        if !slid.leaves {
            let (act, on) = (self.act.clone(), own.on_close.clone());
            let back = slid.back(move |cx| act.send(&on, Value::Null, cx));
            self.stands.push(Place { title: own.page.clone().into(), back: Some(back) });
        }
        let scroll = self.scroll(at);
        let children = self.within(Some(&scroll), |pen| pen.nodes(&own.children, at));
        let inside = div().flex().flex_col().flex_none().p(px(t::UIGAP)).children(children);
        let away = relative(1. - slid.share);
        let page = div().id(at.id()).absolute().top_0().bottom_0().left(away).w_full().occlude().flex().flex_col().child(ground(self.theme.surface));
        let page = page.when(slid.share < 1., |own| {
            own.child(div().absolute().top_0().bottom_0().left(px(-t::BORDER_WIDTH)).w(px(t::BORDER_WIDTH)).bg(self.theme.border))
        });
        self.rolls(page.child(inside), Axis::Vertical, &scroll, at).into_any_element()
    }

    pub(super) fn places(&mut self, own: &PaperPlaces, at: At) -> AnyElement {
        for place in &own.places {
            let (act, on) = (self.act.clone(), place.on_back.clone());
            let back: Option<Back> = (!on.is_none()).then(|| Rc::new(move |cx: &mut App| act.send(&on, Value::Null, cx)) as Back);
            self.stands.push(Place { title: place.title.clone().into(), back });
        }
        let (narrow, measure) = self.is_narrow(PANEL, at);
        // Where it's as narrow as a phone, a place that's left for another is a page of its own
        let is_page = own.places.iter().any(|place| !place.on_back.is_none());
        let page = column().relative().child(measure).when(narrow && is_page, |own| own.child(ground(self.theme.surface)));
        let mut children = self.nodes(&own.children, at);
        let Some(turn) = self.view.turn.take() else { return page.children(children).into_any_element() };
        let overs = children.split_off(pages(&own.children));
        page.child(self.turned(turn, column().children(children), narrow, at)).children(overs).into_any_element()
    }

    /// The page that someone went to, with the one they left: as a panel comes over the launcher, or as pages do on a phone.
    fn turned(&mut self, turn: Turn, page: Div, narrow: bool, at: At) -> Div {
        // Another one begins anew
        let name = |own: &str| at.child((own, turn.since)).id();
        let left = self.gone(&turn.left, at);
        let (along, goes) = if narrow {
            let along = toward(name("slides"), 0., 1., SLIDES, t::EASE_EMPHASIZED, self.window, self.cx);
            (along, 1. - along)
        } else {
            let goes = goes(name("goes"), self.window, self.cx);
            (if turn.deeper { comes(name("comes"), true, self.window, self.cx) } else { 1. - goes }, goes)
        };
        let both = match (narrow, turn.deeper) {
            (true, true) => self.cover(left, page, along),
            (true, false) if goes > 0. => self.cover(page, left, goes),
            (true, false) => page,
            (false, deeper) => {
                let page = if deeper { arrives(page, along) } else { page.opacity(along) };
                // Nothing of it can be pressed anymore
                let left =
                    (goes > 0.).then(|| div().absolute().inset_0().flex().flex_col().opacity(goes).child(left).child(div().absolute().inset_0().occlude()));
                column().relative().children(left).child(page)
            }
        };
        if along < 1. || goes > 0. {
            self.view.turn = Some(turn);
        }
        both
    }

    /// Draws a page that nobody is on anymore. It says nothing, neither where someone is nor what's pressed.
    fn gone(&mut self, nodes: &[Node], at: At) -> Div {
        let act = std::mem::replace(&mut self.act, view::Act(Rc::new(|_, _| {})));
        let before = (std::mem::take(&mut self.tabs), std::mem::take(&mut self.hints), self.stands.len(), self.over.take());
        let page = column().children(self.nodes(nodes, at));
        let page = self.whole(page);
        self.act = act;
        self.stands.truncate(before.2);
        (self.tabs, self.hints, self.over) = (before.0, before.1, before.3);
        page
    }

    pub(super) fn chip(&mut self, own: &PaperChip, at: At) -> AnyElement {
        let (theme, stop) = (self.theme, self.stop(at));
        let (act, on) = (self.act.clone(), own.on_click.clone());
        let (to, over) = (f32::from(u8::from(own.selected)), self.view.touch.over(&at.id(), self.window));
        let chosen = toward(at.child("chosen").id(), to, to, t::TINY_TRANSITION, EASE, self.window, self.cx);
        let background = mix(tint(theme.primary, 0.12), chosen, mix(theme.surface_inset, over, theme.surface_raised));
        let border = mix(tint(theme.primary, 0.4), chosen, theme.border);
        let ink = mix(theme.primary_ink, chosen, mix(theme.text, over, theme.text_subtle));
        div()
            .id(at.id())
            .role(Role::Button)
            .aria_label(own.children.clone())
            .aria_toggled(if own.selected { Toggled::True } else { Toggled::False })
            .flex()
            .flex_none()
            .items_center()
            .gap(px(t::UIGAP_HALF))
            .h(px(t::CONTROL_SIZE_TINY))
            .px(px(t::UIGAP_THREEFOURTHS))
            .rounded_full()
            .border_1()
            .border_color(border)
            .bg(background)
            .text_color(ink)
            .text_size(px(t::TEXT_SIZE_2))
            .font_weight(FontWeight::MEDIUM)
            .whitespace_nowrap()
            .cursor_pointer()
            .map(|own| stop.on(own))
            .map(|own| self.touched(own, at))
            .on_click(move |_, _, cx| act.send(&on, Value::Null, cx))
            .when(!own.icon.is_empty(), |chip| chip.child(icon(own.icon.clone(), t::TEXT_SIZE_2)))
            .children(own.shape.map(|shape| {
                let [wide, tall] = [shape.w, shape.h].map(|own| px(t::UIGAP_HALF * own as f32));
                div().w(wide).h(tall).rounded(px(t::THICK_BORDER_WIDTH)).bg(ink).opacity(t::OPACITY_DISABLED)
            }))
            .child(SharedString::from(&own.children))
            .children(own.count.map(|count| div().font_weight(FontWeight::SEMIBOLD).opacity(0.75).child(count.to_string())))
            .into_any_element()
    }
}

fn column() -> Div {
    div().flex().flex_col().flex_1().min_w_0().min_h_0()
}

/// The words of what's chosen in a menu.
fn chosen(menu: &[Node]) -> String {
    let items = menu.iter().filter_map(|node| if let Node::PaperList(list) = node { Some(list) } else { None });
    let mut items = items.flat_map(|list| list.children.iter().map(move |node| (list, node)));
    items
        .find_map(|(list, node)| if let Node::PaperListItem(item) = node { (item.value == list.value).then(|| item.children.clone()) } else { None })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    // Not all of GPUI, whose `test` would take the place of Rust's
    use paper::{Action, Node, PaperFlex, PaperModal, PaperPage, PaperPlaces, nodes};

    use super::Turn;

    fn view(page: &str, folders: usize, dialog: bool) -> Node {
        let places = (0..folders).map(|at| paper::Place { title: at.to_string(), on_back: Action::new(at) }).collect();
        let mut children = nodes![PaperPage { key: page.into(), ..Default::default() }];
        children.extend(dialog.then(|| PaperModal::default().into()));
        PaperFlex { children: nodes![PaperPlaces { places, children, ..Default::default() }], ..Default::default() }.into()
    }

    #[test]
    fn a_page_gives_way_only_to_another_one_at_another_depth() {
        let turn = |from: &Node, to: &Node| Turn::between(from, to).map(|own| (own.deeper, own.left.len()));
        assert_eq!(turn(&view("servers", 0, true), &view("server", 1, false)), Some((true, 1)), "its dialogs aren't part of it");
        assert_eq!(turn(&view("server", 1, false), &view("servers", 0, false)), Some((false, 1)));
        // The next folder in the same list, and another page in the same place
        assert_eq!(turn(&view("files", 1, false), &view("files", 2, false)), None);
        assert_eq!(turn(&view("setting up", 1, false), &view("server", 1, false)), None);
        assert_eq!(turn(&PaperFlex::default().into(), &view("server", 1, false)), None);
    }
}
