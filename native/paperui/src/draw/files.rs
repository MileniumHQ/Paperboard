//! The files of a folder, the way to it, and what files can be let go on.
use super::*;
use crate::files::{Carried, FileView, Filling, Handed, SPRING};

/// Narrower than this, a way is only its last step, with a button back.
const NARROW: f32 = 360.;

/// What a component does with files that are let go on it.
pub(super) struct Takes<'a> {
    pub on: &'a Action,
    /// The folder they go to, and the list it's in, as far as that's known.
    pub folder: &'a str,
    pub list: Option<&'a str>,
    /// Those of these lists move there.
    pub moves: Vec<String>,
}

impl Pen<'_, '_> {
    pub(super) fn takes(&self, own: Stateful<Div>, takes: Takes) -> Stateful<Div> {
        if takes.on.is_none() {
            return own;
        }
        let (theme, folder, on) = (self.theme, takes.folder.to_string(), takes.on.clone());
        let (list, moves) = (takes.list.map(String::from), takes.moves);
        let copies = move |own: &Carried, held| own.copies(&folder, list.as_deref(), own.files.iter().all(|file| moves.contains(&file.list)), held);
        let (act, folder) = (self.act.clone(), takes.folder.to_string());
        let (can, does) = (copies.clone(), copies);
        let (carried_act, carried_on, carried_folder) = (act.clone(), on.clone(), folder.clone());
        own.can_drop(move |own, window, _| own.downcast_ref::<Carried>().is_none_or(|own| can(own, window.modifiers()).is_some()))
            .drag_over::<Carried>(move |style, _, _, _| style.bg(theme.selection))
            .drag_over::<ExternalPaths>(move |style, _, _, _| style.bg(theme.selection))
            .on_drop(move |own: &Carried, window, cx| {
                if let Some(copy) = does(own, window.modifiers()) {
                    let put = FilesPut { folder: carried_folder.clone(), files: own.files.to_vec(), copy, ..Default::default() };
                    carried_act.send(&carried_on, serde_json::json!(put), cx);
                }
            })
            .on_drop(move |paths: &ExternalPaths, _, cx| act.offer(&on, Some(folder.clone()), Handed::Paths(paths.paths().to_vec()), cx))
    }

    pub(super) fn breadcrumbs(&mut self, own: &PaperBreadcrumbs, at: Place) -> AnyElement {
        let (narrow, measure) = self.is_narrow(NARROW, at);
        let line = div().id(at.id()).role(Role::Navigation).aria_label(own.label.clone()).relative().flex().flex_1().min_w_0().items_center().child(measure);
        let Some((last, above)) = own.items.split_last() else { return line.into_any_element() };
        if !narrow {
            let mut steps = Vec::new();
            // Of a long way it's the top and the end, with one step for what's between them
            let hidden = if above.len() > 3 { 1..above.len() - 1 } else { 0..0 };
            for (place, crumb) in above.iter().enumerate() {
                if hidden.contains(&place) && place + 1 != hidden.end {
                    continue;
                }
                let between = Crumb { value: crumb.value.clone(), label: "…".into() };
                steps.push(self.crumb(own, if hidden.contains(&place) { &between } else { crumb }, false, t::UIGAP, at));
                steps.push(icon("chevron_right", t::ICON_SIZE_SMALL).text_color(self.theme.text_faint).into_any_element());
            }
            return line.children(steps).child(self.crumb(own, last, true, t::UIGAP, at)).into_any_element();
        }
        // On a phone it's the folder's name, with a way back
        let up = above.last().map(|above| {
            let button = PaperButton {
                size: ControlSize::Small,
                variant: PaperButtonVariant::Text,
                icon: true,
                title: self.view.say("files.up"),
                children: nodes![PaperIcon { symbol: "chevron_left".into(), ..Default::default() }],
                ..Default::default()
            };
            let (act, on, value) = (self.act.clone(), own.on_navigate.clone(), above.value.clone());
            self.button_that(&button, at.child("up"), move |_, cx| act.send(&on, value.clone(), cx))
        });
        let around = if up.is_some() { t::UIGAP_HALF } else { t::UIGAP };
        line.children(up).child(self.crumb(own, last, true, around, at)).into_any_element()
    }

    fn crumb(&mut self, own: &PaperBreadcrumbs, crumb: &Crumb, last: bool, around: f32, at: Place) -> AnyElement {
        let theme = self.theme;
        let at = at.child(&crumb.value);
        let step = div()
            .id(at.id())
            .role(if last { Role::Label } else { Role::Link })
            .aria_label(crumb.label.clone())
            .flex()
            .min_w_0()
            .items_center()
            .h(px(t::FIELD_SIZE_SMALL))
            .px(px(around))
            .rounded(px(t::CONTROL_RADIUS))
            .font_family(FONT_ROUNDED)
            .font_weight(FontWeight::MEDIUM)
            .text_size(px(t::TEXT_SIZE_2))
            .child(div().truncate().child(SharedString::from(&crumb.label)));
        let takes = Takes { on: &own.on_put, folder: &crumb.value, list: Some(&own.list), moves: vec![own.list.clone()] };
        let step = self.takes(step, takes);
        if last {
            return step.flex_shrink(2.).into_any_element();
        }
        let step = step.max_w(px(t::SIZE_FIELD)).text_color(theme.text_muted).cursor_pointer();
        let (stop, act, on, value) = (self.stop(at), self.act.clone(), own.on_navigate.clone(), crumb.value.clone());
        let (hold, held) =
            ((self.act.clone(), on.clone(), value.clone()), self.window.use_keyed_state(at.child("held").id(), self.cx, |_, _| None::<Task<()>>));
        stop.on(step)
            .focus_visible(ring(theme))
            .hover(move |style| style.bg(tint(theme.contrast, 0.08)))
            .on_click(move |_, _, cx| act.send(&on, value.clone(), cx))
            // Files held over it open it
            .on_drag_move(move |event: &DragMoveEvent<Carried>, _, cx| {
                let is_over = event.bounds.contains(&event.event.position);
                if is_over == held.read(cx).is_some() {
                    return;
                }
                let (act, on, value) = hold.clone();
                held.update(cx, |held, cx| {
                    *held = is_over.then(|| {
                        cx.spawn(async move |_, cx| {
                            cx.background_executor().timer(SPRING).await;
                            cx.update(|cx| act.send(&on, value, cx));
                        })
                    });
                });
            })
            .into_any_element()
    }

    pub(super) fn file_view(&mut self, own: &PaperFileView, at: Place) -> AnyElement {
        self.seen.insert(at.id());
        let theme = self.theme;
        let view = match self.view.files.get(&at.id()) {
            Some(view) => view.clone(),
            None => {
                let (lang, send, fetches) = (self.view.lang(), self.act.0.clone(), self.view.fetches.clone());
                let view = self.cx.new(|cx| FileView::new(own, lang, send, fetches, cx));
                self.view.files.insert(at.id(), view.clone());
                // The keys work without a click first
                if self.tabs && !self.view.focus.contains_focused(self.window, self.cx) {
                    let focus = view.read(self.cx).focus.clone();
                    self.window.focus(&focus, self.cx);
                }
                view
            }
        };
        view.update(self.cx, |view, cx| {
            view.describe(own, cx);
            view.settle(self.window, cx);
        });
        let filling = view.read(self.cx).filling();
        let filled = match filling {
            Filling::Files => None,
            Filling::Loading => Some(vec![loader(at.child("loading").id(), LoaderStatus::Indeterminate, t::CONTROL_SIZE_LARGE, None, theme)]),
            Filling::Empty if own.empty.is_empty() => {
                let state = PaperEmptyState { icon: "folder_open".into(), title: self.view.say("files.empty"), ..Default::default() };
                Some(vec![self.empty_state(&state, at.child("empty"))])
            }
            Filling::Empty => Some(self.nodes(&own.empty, at.child("empty"))),
            Filling::Failed(why) => {
                let state = PaperEmptyState { icon: "error".into(), title: self.view.say("files.openFailed"), description: why, ..Default::default() };
                let button = PaperButton { children: nodes![self.view.say("files.tryAgain")], ..Default::default() };
                let view = view.clone();
                let again = self.button_that(&button, at.child("again"), move |_, cx| view.update(cx, |view, cx| view.try_again(cx)));
                Some(vec![self.empty_state_with(&state, vec![again])])
            }
        };
        let filled = filled.map(|filled| div().absolute().inset_0().flex().flex_col().items_center().justify_center().children(filled));
        let notes = view.read(self.cx).notes();
        let below = (!notes.is_empty()).then(|| {
            let line = |note: &String| div().child(SharedString::from(note));
            let own = div().id(at.child("notes").id()).role(Role::Status).flex_none().px(px(t::UIGAP)).py(px(t::UIGAP_HALF));
            own.border_t_1().border_color(theme.border).text_size(px(t::TEXT_SIZE_1)).text_color(theme.text_muted).children(notes.iter().map(line))
        });
        let files = div().relative().flex().flex_col().flex_1().min_h_0().w_full().child(view).children(filled);
        div().flex().flex_col().flex_1().min_w_0().min_h_0().w_full().child(files).children(below).into_any_element()
    }
}
