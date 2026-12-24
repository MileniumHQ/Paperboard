//! What Tab gets to.
use super::*;

/// A place that the keyboard can be.
pub(super) struct Stop {
    pub focus: FocusHandle,
    tabs: bool,
    view: WeakEntity<PaperView>,
    /// Brings it into view, when Tab has just got to it.
    follow: Option<AnyElement>,
}

impl Stop {
    /// A press leaves the field that's typed in, which is when that checks what it has. A shell or a text keeps the keyboard.
    pub fn on(self, own: Stateful<Div>) -> Stateful<Div> {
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
        Stop { follow: self.follow(&focus), focus, tabs: self.tabs, view: self.cx.weak_entity() }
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
