//! What Tab gets to.
use super::*;

/// A place that the keyboard can be.
pub(super) struct Stop {
    pub focus: FocusHandle,
    tabs: bool,
    /// Brings it into view, when Tab has just got to it.
    follow: Option<AnyElement>,
}

impl Stop {
    /// A press doesn't get to it, so whatever is typed in keeps the keyboard.
    pub fn on(self, own: Stateful<Div>) -> Stateful<Div> {
        let focus = self.focus.tab_stop(self.tabs);
        own.track_focus(&focus).children(self.follow).on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
    }
}

impl Pen<'_, '_> {
    pub(super) fn stop(&mut self, at: Place) -> Stop {
        let focus = self.window.use_keyed_state(at.child("focus").id(), self.cx, |_, cx| cx.focus_handle()).read(self.cx).clone();
        Stop { follow: self.follow(&focus), focus, tabs: self.tabs }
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
        let view = self.cx.entity();
        let measure = canvas(
            move |own, _, cx| {
                let (room, edge) = (scroll.bounds(), px(t::UIGAP_DOUBLE));
                let by = (room.top() + edge - own.top()).max(px(0.)) - (own.bottom() + edge - room.bottom()).max(px(0.));
                if by != px(0.) {
                    let to = (scroll.offset().y + by).clamp(-scroll.max_offset().y, px(0.));
                    scroll.set_offset(point(scroll.offset().x, to));
                    cx.defer(move |cx| view.update(cx, |_, cx| cx.notify()));
                }
            },
            |_, _, _, _| {},
        );
        Some(div().absolute().inset_0().child(measure.size_full()).into_any_element())
    }
}
