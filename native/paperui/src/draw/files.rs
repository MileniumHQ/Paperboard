//! The files of a folder, the way to it, and what files can be let go on.
use std::rc::Rc;

use super::{
    beside::{Back, Over, Place as Stand, SPLIT},
    *,
};
use crate::files::{Carried, Does, FileBrowser, FileView, Filling, Handed, Menu, SPRING, Shown, dot};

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

    /// The tree of all files and, beside it or over it, the one that's open. Its own buttons and menus tell the
    /// browser what's done with them.
    pub(super) fn file_browser(&mut self, own: &PaperFileBrowser, at: Place) -> AnyElement {
        self.seen.insert(at.id());
        let theme = self.theme;
        let (narrow, measure) = self.is_narrow(SPLIT, at);
        let view = match self.view.browsers.get(&at.id()) {
            Some(view) => view.clone(),
            None => {
                let (lang, says, act, fetches) = (self.view.lang(), self.view.says.clone(), self.act.clone(), self.view.fetches.clone());
                let view = self.cx.new(|cx| FileBrowser::new(own, lang, says, act, fetches, cx));
                self.cx.observe(&view, |_, _, cx| cx.notify()).detach();
                self.view.browsers.insert(at.id(), view.clone());
                view
            }
        };
        view.update(self.cx, |view, cx| view.settle(own, narrow, cx));
        let told = view.clone();
        let tells = view::Act(Rc::new(move |out, cx| {
            let told = told.clone();
            cx.defer(move |cx| told.update(cx, |own, cx| own.on_own(out, cx)));
        }));
        let act = std::mem::replace(&mut self.act, tells);
        let say = |key: &str| view.read(self.cx).say(key);
        let refresh = PaperButton {
            size: ControlSize::Tiny,
            icon: true,
            variant: PaperButtonVariant::Text,
            title: say("refresh"),
            on_click: Action::new(Does::Refresh),
            children: nodes![PaperIcon { symbol: "refresh".into(), ..Default::default() }],
            ..Default::default()
        };
        let refresh = self.node(&refresh.into(), at.child("refresh"));
        let title = div()
            .flex()
            .flex_1()
            .min_w_0()
            .items_center()
            .gap(px(t::UIGAP_HALF))
            .text_size(px(t::TEXT_SIZE_2))
            .font_weight(FontWeight(t::WEIGHT_BOLD))
            .text_color(theme.text_subtle)
            .child(icon("folder", t::ICON_SIZE_SMALL).text_color(theme.primary))
            .child(div().truncate().child(SharedString::from(&own.root_label)));
        let head = div()
            .flex()
            .flex_none()
            .items_center()
            .p(px(t::UIGAP_HALF))
            .pl(px(t::UIGAP_THREEFOURTHS))
            .gap(px(t::UIGAP_HALF))
            .border_b_1()
            .border_color(theme.border_subtle)
            .child(title)
            .child(refresh);
        let tree = div()
            .flex()
            .flex_col()
            .min_h_0()
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .border_color(theme.border)
            .bg(theme.surface)
            .overflow_hidden()
            .child(head)
            .child(view.clone());
        let viewer = self.viewer(&view, at);
        let open = view.read(self.cx).open.is_some();
        if open {
            let told = view.clone();
            let back = narrow.then(|| Rc::new(move |_: &mut Window, cx: &mut App| told.update(cx, |own, cx| own.leave_file(cx))) as Back);
            self.stands.push(Stand { title: view.read(self.cx).name().to_string().into(), back });
        }
        let menus = self.menus_of_files(&view, at);
        self.act = act;
        let root = div().id(at.id()).relative().flex().flex_1().min_w_0().min_h_0().gap(px(t::UIGAP)).child(measure);
        if !narrow {
            return root.child(tree.flex_none().w(px(t::SIZE_SPLIT_SIDE))).child(viewer).children(menus).into_any_element();
        }
        if open {
            self.over = Some(Over(viewer.children(menus)));
            return root.items_start().child(tree.w_full().max_h_full()).into_any_element();
        }
        root.items_start().child(tree.w_full().max_h_full()).children(menus).into_any_element()
    }

    fn viewer(&mut self, view: &Entity<FileBrowser>, at: Place) -> Div {
        let theme = self.theme;
        let own = view.read(self.cx);
        let (dirty, saving, writes) = (own.is_dirty(self.cx), own.is_saving(), own.text().is_some());
        let (way, open) = (own.way(), own.open.is_some());
        let words = |key: &str| own.say(key);
        let (save, actions) = (words(if saving { "saving" } else { "save" }), words("actions"));
        let notice = own.notice.as_ref().map(|own| (own.words.clone(), own.is_bad, own.reloads));
        let reload = words("reload");
        let cursor = own.text().map(|text| {
            let (line, column) = text.input.read(self.cx).line_and_letter();
            (WORDS.get(&self.view.lang(), "files.browser.cursor", &[("line", &line), ("column", &column)]), own.language())
        });

        let last = way.len() - 1;
        let steps = way.into_iter().enumerate().flat_map(|(place, step)| {
            let between = (place > 0).then(|| div().flex_none().text_color(theme.text_faint).child("/"));
            let ink = |own: Div| own.text_color(theme.text).font_weight(FontWeight(t::WEIGHT_BOLD));
            between.into_iter().chain([div().min_w_0().truncate().when(place == last, ink).child(SharedString::from(step))])
        });
        let crumbs = div()
            .flex()
            .flex_1()
            .min_w_0()
            .items_center()
            .gap(px(t::UIGAP_ONEFOURTH))
            .overflow_hidden()
            .text_size(px(t::TEXT_SIZE_2))
            .text_color(theme.text_subtle)
            .children(steps)
            .when(dirty, |own| own.child(dot(theme)));
        let save = writes.then(|| PaperButton {
            size: ControlSize::Small,
            variant: PaperButtonVariant::Primary,
            disabled: !dirty || saving,
            on_click: Action::new(Does::Save),
            children: nodes![PaperIcon { symbol: "save".into(), ..Default::default() }, save],
            ..Default::default()
        });
        let more = open.then(|| PaperButton {
            key: FILE_MENU.into(),
            size: ControlSize::Small,
            icon: true,
            variant: PaperButtonVariant::Text,
            title: actions,
            on_click: Action::new(Does::Menu),
            children: nodes![PaperIcon { symbol: "more_vert".into(), ..Default::default() }],
            ..Default::default()
        });
        let save = save.map(|button| self.node(&button.into(), at.child("save")));
        let more = more.map(|button| self.node(&button.into(), at.child("more")));
        let bar = div().flex().flex_none().items_center().gap(px(t::UIGAP_HALF)).min_h(px(t::CONTROL_SIZE_SMALL)).child(crumbs).children(save).children(more);
        let notice = notice.map(|(words, is_bad, reloads)| {
            let (color, ink) = if is_bad { (theme.danger, theme.danger_ink) } else { (theme.success, theme.success_ink) };
            let button = PaperButton {
                size: ControlSize::Tiny,
                variant: PaperButtonVariant::Text,
                on_click: Action::new(Does::Reload),
                children: nodes![PaperIcon { symbol: "sync".into(), ..Default::default() }, reload],
                ..Default::default()
            };
            let button = reloads.then(|| self.node(&button.into(), at.child("reload")));
            div()
                .flex()
                .flex_none()
                .items_center()
                .gap(px(t::UIGAP_HALF))
                .px(px(t::UIGAP_THREEFOURTHS))
                .py(px(t::UIGAP_HALF))
                .rounded(px(t::BORDER_RADIUS_HALF))
                .text_size(px(t::TEXT_SIZE_2))
                .text_color(ink)
                .bg(tint(color, 0.12))
                .child(icon(if is_bad { "warning" } else { "check_circle" }, t::TEXT_SIZE_2))
                .child(div().flex_1().min_w_0().child(words))
                .children(button)
        });
        let body = self.opened(view, at);
        let status = cursor.map(|(cursor, language)| {
            let own = div().flex().flex_none().justify_end().gap(px(t::UIGAP)).text_size(px(t::TEXT_SIZE_1)).text_color(theme.text_subtle);
            own.child(cursor).child(language)
        });
        let body = div().flex().flex_1().min_w_0().min_h_0().child(body);
        div().flex().flex_col().flex_1().min_w_0().min_h_0().gap(px(t::UIGAP_HALF)).child(bar).children(notice).child(body).children(status)
    }

    /// What's in the file, or why it isn't shown.
    fn opened(&mut self, view: &Entity<FileBrowser>, at: Place) -> AnyElement {
        let theme = self.theme;
        let own = view.read(self.cx);
        let empty = |symbol: &str, title: String, description: String| PaperEmptyState { icon: symbol.into(), title, description, children: Vec::new() };
        let state = match own.open.as_ref().map(|open| &open.shown) {
            None => empty("draft", own.folder().map_or_else(|| own.say("chooseTitle"), String::from), own.say("chooseHint")),
            Some(Shown::Loading) => {
                let loader = PaperLoader { loader_status: LoaderStatus::Indeterminate, label: own.say("opening"), ..Default::default() };
                let loader = self.loader(&loader, at.child("loading"));
                return div().flex().size_full().items_center().justify_center().child(loader).into_any_element();
            }
            Some(Shown::Failed(why)) => {
                let title = WORDS.get(&self.view.lang(), "files.browser.openFailed", &[("name", &own.name())]);
                let button = PaperButton {
                    size: ControlSize::Small,
                    on_click: Action::new(Does::Reload),
                    children: nodes![PaperIcon { symbol: "refresh".into(), ..Default::default() }, self.view.say("files.tryAgain")],
                    ..Default::default()
                };
                PaperEmptyState { children: nodes![button], ..empty("error", title, why.clone()) }
            }
            Some(Shown::Unavailable(why)) => empty("visibility_off", own.say("unavailable"), why.clone()),
            Some(Shown::Photo(photo)) => {
                let frame = div().size_full().overflow_hidden().rounded(px(t::BORDER_RADIUS)).border_1().border_color(theme.border).bg(theme.surface_sunken);
                return frame.child(photo.clone()).into_any_element();
            }
            Some(Shown::Text(text)) => {
                let (input, told) = (text.input.clone(), view.clone());
                let focused = input.read(self.cx).focus_handle(self.cx).is_focused(self.window);
                let own = div().size_full().overflow_hidden().rounded(px(t::BORDER_RADIUS)).border_1().bg(theme.surface_sunken);
                let own = own
                    .id(at.child("text").id())
                    .border_color(if focused { theme.border_emphasis } else { theme.border })
                    .on_key_down(move |event, window, cx| told.update(cx, |own, cx| own.typing_key(event, window, cx)))
                    .child(input);
                // As far from it as it's wide
                let width = t::THICK_BORDER_WIDTH;
                let ring = div().absolute().inset(px(-2. * width)).rounded(px(t::BORDER_RADIUS + 2. * width)).border(px(width)).border_color(theme.primary);
                return div().relative().size_full().when(focused, |all| all.child(ring)).child(own).into_any_element();
            }
        };
        let state = self.empty_state(&state, at.child("state"));
        div().flex().size_full().items_center().justify_center().child(state).into_any_element()
    }

    /// The menu that's open, or the question about changes.
    fn menus_of_files(&mut self, view: &Entity<FileBrowser>, at: Place) -> Vec<AnyElement> {
        let own = view.read(self.cx);
        let say = |key: &str| own.say(key);
        let item = |symbol: &str, words: String, does| PaperContextMenuItem {
            icon: symbol.into(),
            on_click: Action::new(does),
            children: words,
            ..Default::default()
        };
        let mut all = Vec::new();
        if let Some(menu) = &own.menu {
            let theirs = |node: &Node| match node {
                Node::PaperContextMenuItem(item) => PaperContextMenuItem { on_click: Action::new(Does::Theirs(item.on_click.clone())), ..item.clone() }.into(),
                other => other.clone(),
            };
            let (text, dirty) = (own.text().is_some(), own.is_dirty(self.cx));
            let children = match own.tree_menu() {
                Some(items) => items.iter().map(theirs).collect(),
                None => nodes![
                    PaperContextMenuItem { keybind: "Mod+S".into(), disabled: !dirty || own.is_saving(), ..item("save", say("save"), Does::Save) },
                    PaperContextMenuItem { disabled: !dirty, ..item("undo", say("revert"), Does::Revert) },
                    item("sync", say("reload"), Does::Reload),
                    PaperContextMenuItem { checked: own.wraps, disabled: !text, ..item("wrap_text", say("wordWrap"), Does::Wrap) },
                    PaperContextMenuItem { checked: own.numbered, disabled: !text, ..item("format_list_numbered", say("lineNumbers"), Does::Number) },
                    item("content_copy", say("copyPath"), Does::CopyPath),
                ],
            };
            let target = if *menu == Menu::File { FILE_MENU.into() } else { String::new() };
            let menu = PaperContextMenu { key: "files".into(), target, placement: MenuPlacement::BelowRight, on_close: Action::new(Does::CloseMenu), children };
            self.view.pointer = own.pointer;
            all.push(self.node(&menu.into(), at.child("menu")));
            return all;
        }
        if own.is_asking() {
            let button = |words: String, variant, does| PaperButton { variant, on_click: Action::new(does), children: nodes![words], ..Default::default() };
            let modal = PaperModal {
                key: "unsaved".into(),
                title: WORDS.get(&self.view.lang(), "files.browser.saveTitle", &[("name", &own.name())]),
                size: ModalSize::Small,
                on_close: Action::new(Does::Stay),
                children: nodes![PaperText { color: Some(PaperColor::TextSubtle), children: say("saveHint"), ..Default::default() }],
                footer: nodes![
                    button(self.view.say("terminal.cancel"), PaperButtonVariant::Text, Does::Stay),
                    button(say("discard"), PaperButtonVariant::Danger, Does::Discard),
                    button(say("save"), PaperButtonVariant::Primary, Does::SaveFirst),
                ],
                ..Default::default()
            };
            all.push(self.node(&modal.into(), at.child("asks")));
        }
        all
    }
}

/// The key of the button that a file's own menu opens under.
const FILE_MENU: &str = "file actions";
