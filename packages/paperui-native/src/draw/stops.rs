//! What Tab gets to.
use super::*;

/// A place that the keyboard can be.
pub(super) struct Stop {
    pub focus: FocusHandle,
    tabs: bool,
    view: WeakEntity<PaperView>,
    /// While it's on this, how it shows.
    ring: Option<Ring>,
    /// Brings it into view, when Tab has just got to it.
    follow: Option<AnyElement>,
}

/// The outline of what the keyboard is on. A shadow would do, but GPUI fills what has no color of its own with it.
#[derive(Clone, Copy)]
pub struct Ring {
    color: Rgba,
    /// How far out it begins.
    out: f32,
}

impl Ring {
    fn of(focus: &FocusHandle, theme: Theme, window: &Window) -> Option<Self> {
        (focus.is_focused(window) && window.last_input_was_keyboard()).then_some(Self { color: theme.primary, out: 2. })
    }

    /// The same on something, if the keyboard is on that.
    pub fn on<T: ParentElement + Styled>(own: T, focus: &FocusHandle, theme: Theme, window: &Window) -> T {
        match Self::of(focus, theme, window) {
            Some(ring) => ring.around(own),
            None => own,
        }
    }

    /// Something of the window itself that Tab gets to, and that has its corners already.
    pub fn stop(own: Stateful<Div>, id: impl Into<ElementId>, theme: Theme, window: &mut Window, cx: &mut App) -> Stateful<Div> {
        let focus = window.use_keyed_state((id.into(), "focus"), cx, |_, cx| cx.focus_handle()).read(cx).clone();
        Self::on(own.track_focus(&focus.clone().tab_stop(true)), &focus, theme, window)
    }

    /// Around something that has its border and its corners already.
    fn around<T: ParentElement + Styled>(self, mut own: T) -> T {
        let style = own.style();
        let length = |length: Option<AbsoluteLength>| length.map_or(px(0.), |length| length.to_pixels(px(16.)));
        let (edge, round) = (length(style.border_widths.top), length(style.corner_radii.top_left));
        let out = px(self.out + t::THICK_BORDER_WIDTH);
        // What's in something begins inside its border
        own.child(div().absolute().inset(-out - edge).rounded((round + out).max(px(0.))).border_2().border_color(self.color))
    }
}

impl Stop {
    /// Shows on a part of it instead.
    pub fn shows_on<T: ParentElement + Styled>(&mut self, own: T) -> T {
        match self.ring.take() {
            Some(ring) => ring.around(own),
            None => own,
        }
    }

    /// Shows inside its edge, as something that cuts off what's in it has to.
    pub fn inside(mut self) -> Self {
        self.ring = self.ring.map(|ring| Ring { out: -t::THICK_BORDER_WIDTH, ..ring });
        self
    }

    /// It shows this itself.
    pub fn bare(self) -> Self {
        Self { ring: None, ..self }
    }

    /// A press leaves the field that's typed in, which is when that checks what it has. A shell or a text keeps the keyboard.
    pub fn on(mut self, own: Stateful<Div>) -> Stateful<Div> {
        let own = self.shows_on(own);
        let (focus, view) = (self.focus.tab_stop(self.tabs), self.view);
        own.track_focus(&focus).children(self.follow).on_mouse_down(MouseButton::Left, move |_, window, cx| {
            window.prevent_default();
            if view.upgrade().is_some_and(|view| view.read(cx).is_in_field(window, cx)) {
                window.focus(&focus, cx);
            }
        })
    }
}

impl Pen<'_, '_> {
    pub(super) fn stop(&mut self, at: Place) -> Stop {
        let focus = self.window.use_keyed_state(at.child("focus").id(), self.cx, |_, cx| cx.focus_handle()).read(self.cx).clone();
        Stop { follow: self.follow(&focus), ring: Ring::of(&focus, self.theme, self.window), focus, tabs: self.tabs, view: self.cx.weak_entity() }
    }

    /// Draws what's scrolled by this.
    pub(super) fn within<T>(&mut self, scroll: Option<&ScrollHandle>, draw: impl FnOnce(&mut Self) -> T) -> T {
        let before = self.scrolled.clone();
        self.scrolled = scroll.cloned().or(before.clone());
        let drawn = draw(self);
        self.scrolled = before;
        drawn
    }

    pub(super) fn follow(&mut self, focus: &FocusHandle) -> Option<AnyElement> {
        let scroll = self.scrolled.clone().filter(|_| self.view.tabbed && focus.is_focused(self.window))?;
        let (view, across) = (self.cx.entity(), self.across.clone());
        let measure = canvas(
            move |own, _, cx| {
                let edge = px(t::UIGAP_DOUBLE);
                // How far what's from `first` to `last` has to move to be in the room between these
                let by = |first: Pixels, last: Pixels, from: Pixels, upto: Pixels| (from + edge - first).max(px(0.)) - (last + edge - upto).max(px(0.));
                let down = by(own.top(), own.bottom(), scroll.bounds().top(), scroll.bounds().bottom());
                let mut is_moved = down != px(0.);
                scroll.set_offset(point(scroll.offset().x, (scroll.offset().y + down).clamp(-scroll.max_offset().y, px(0.))));
                if let Some(row) = across {
                    let right = by(own.left(), own.right(), row.bounds().left(), row.bounds().right());
                    is_moved |= right != px(0.);
                    row.set_offset(point((row.offset().x + right).clamp(-row.max_offset().x, px(0.)), row.offset().y));
                }
                if is_moved {
                    cx.defer(move |cx| view.update(cx, |_, cx| cx.notify()));
                }
            },
            |_, _, _, _| {},
        );
        Some(div().absolute().inset_0().child(measure.size_full()).into_any_element())
    }
}
