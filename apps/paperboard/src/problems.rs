//! What went wrong in the panels of every computer, on their tiles. Each computer's comes over a line to
//! Paperboard's own blocks there, as a script would use it.
use std::{cell::Cell, rc::Rc};

use gpui::{prelude::FluentBuilder, *};
use paper::nodes;
use paper::{
    Action, ComputerInfo, Control, Frame, ModalSize, Node, Opening, PaperBadge, PaperBadgeVariant, PaperButton, PaperButtonVariant, PaperModal, PaperText,
    ToastVariant,
    blocks::{BlockAnswer, BlockAsk, BlockNews, BlockWant, PAPERBOARD},
};
use paperui::{self as ui, PaperView, Theme, icon, tint};
use serde::{Deserialize, Serialize};
use serde_json::{Map, json};

use crate::shell::{Shell, ask_in};

const PROBLEMS: &str = "problems";
/// Between the list and the window's edges.
const EDGE: f32 = 8.;
/// How far inside the list the middle of its tail stays.
const TAIL_INSET: f32 = 14.;

#[derive(Default)]
pub struct Problems {
    lines: Vec<Line>,
    asked: u32,
    /// The panel whose list is open.
    pub open: Option<String>,
    scroll: ScrollHandle,
    /// Where the button is that opened it, and how tall it is.
    seen: Rc<Cell<(Bounds<Pixels>, Pixels)>>,
    /// Asks whether a panel's files are to go. None until it has.
    pub dialog: Option<Entity<PaperView>>,
}

/// A computer's line, and what it last said.
struct Line {
    view: u64,
    computer: String,
    name: String,
    /// The oldest first.
    problems: Vec<Problem>,
    /// What it was last asked to read. An answer to an earlier one is old.
    read: u32,
}

#[derive(Clone, Serialize, Deserialize)]
struct Problem {
    panel: String,
    key: String,
    title: String,
    message: String,
    /// In milliseconds since 1970.
    at: u64,
    /// The panel that's gone for good, and whose files are still there.
    #[serde(rename = "left-by", default, skip_serializing_if = "Option::is_none")]
    left_by: Option<GonePanel>,
}

#[derive(Clone, Serialize, Deserialize)]
struct GonePanel {
    id: String,
    name: String,
}

#[derive(Serialize, Deserialize)]
enum Act {
    Cancel,
    /// Takes away all that this panel left on the computer of this line.
    Delete {
        view: u64,
        panel: String,
    },
}

impl Problems {
    fn of<'a>(&'a self, panel: &'a str) -> impl Iterator<Item = (&'a Line, &'a Problem)> {
        self.lines.iter().flat_map(move |line| line.problems.iter().filter(move |own| own.panel == panel).map(move |own| (line, own)))
    }
}

impl Shell {
    /// This computer's name, when there are others.
    pub fn computer(&self) -> Option<String> {
        self.problems.lines.first().filter(|_| self.problems.lines.len() > 1).map(|own| own.name.clone())
    }

    fn ask_line(&mut self, view: u64, want: BlockWant) -> u32 {
        self.problems.asked += 1;
        let ask = self.problems.asked;
        self.send(Frame::json(paper::FrameKind::View, view, &BlockAsk { ask, lang: self.lang.clone(), want }));
        ask
    }

    fn read_problems(&mut self, view: u64) {
        let ask = self.ask_line(view, BlockWant::Read { block: PROBLEMS.into(), inputs: Map::new() });
        self.problems.lines.iter_mut().filter(|line| line.view == view).for_each(|line| line.read = ask);
    }

    /// Follows these computers, and none but these.
    pub fn follow_problems(&mut self, computers: Vec<ComputerInfo>) {
        let Some(mut next) = self.views else { return };
        let mut known = std::mem::take(&mut self.problems.lines);
        for ComputerInfo { id, name, .. } in computers {
            let line = match known.iter().position(|line| line.computer == id) {
                Some(at) => Line { name, ..known.swap_remove(at) },
                None => {
                    let line = Line { view: next, computer: id, name, problems: Vec::new(), read: 0 };
                    next += 1;
                    let (panel, computer) = (PAPERBOARD.into(), line.computer.clone());
                    self.control(&Control::OpenView(Opening { view: line.view, panel, computer, by: "home".into(), ..Default::default() }));
                    line
                }
            };
            self.problems.lines.push(line);
        }
        self.views = Some(next);
        for Line { view, .. } in known {
            self.control(&Control::CloseView { view });
        }
        self.close_empty();
    }

    /// Whether this was about one of these lines. `there` is whether its other end is.
    pub fn problems_line(&mut self, view: u64, there: bool) -> bool {
        let Some(line) = self.problems.lines.iter_mut().find(|line| line.view == view) else { return false };
        if there {
            self.ask_line(view, BlockWant::Listen { block: PROBLEMS.into(), inputs: Map::new() });
            self.read_problems(view);
        } else {
            line.problems.clear();
            self.close_empty();
        }
        true
    }

    /// Whether this came over one of these lines.
    pub fn hear_problems(&mut self, frame: &Frame, cx: &mut Context<Self>) -> bool {
        let Some(line) = self.problems.lines.iter_mut().find(|line| line.view == frame.view) else { return false };
        let mut is_read = false;
        let news = frame.read_json::<BlockAnswer>().map_err(anyhow::Error::from).and_then(|BlockAnswer { ask, news }| {
            is_read = ask == line.read;
            match news {
                BlockNews::Done { value } if is_read => {
                    line.problems = serde_json::from_value(value)?;
                    line.problems.reverse();
                    Ok(false)
                }
                BlockNews::Happened { .. } => Ok(true),
                BlockNews::Failed { why } => Err(anyhow::anyhow!(why)),
                BlockNews::Progress { .. } | BlockNews::Done { .. } => Ok(false),
            }
        });
        match news {
            Ok(true) => self.read_problems(frame.view),
            Ok(false) => self.close_empty(),
            Err(why) => {
                let computer = line.name.clone();
                let key = if is_read { "problems.notRead" } else { "problems.notCleared" };
                let title = self.say_of(key, &[("computer", &computer)]);
                self.toast(title, why.to_string(), ToastVariant::Danger, cx);
            }
        }
        cx.notify();
        true
    }

    fn ask_to_delete(&mut self, view: u64, gone: &GonePanel, computer: &str, cx: &mut Context<Self>) {
        self.problems.open = None;
        let button = |key: &str, variant, act| PaperButton {
            key: key.into(),
            variant,
            on_click: Action::new(act),
            children: nodes![self.say(&format!("problems.{key}"))],
            ..Default::default()
        };
        let words = self.say_of("problems.deleteText", &[("computer", &computer)]);
        let modal = PaperModal {
            key: "delete files".into(),
            title: self.say_of("problems.deleteTitle", &[("name", &gone.name)]),
            size: ModalSize::Small,
            on_close: Action::new(Act::Cancel),
            children: nodes![PaperText { children: words, ..Default::default() }],
            footer: nodes![
                button("cancel", PaperButtonVariant::Text, Act::Cancel),
                button("delete", PaperButtonVariant::Danger, Act::Delete { view, panel: gone.id.clone() })
            ],
            ..Default::default()
        };
        let lang = self.lang.clone();
        ask_in(&mut self.problems.dialog, lang, Node::from(modal), Self::act_on_problem, cx);
        cx.notify();
    }

    fn act_on_problem(&mut self, act: &Act, cx: &mut Context<Self>) {
        if let Some(dialog) = &self.problems.dialog {
            dialog.update(cx, PaperView::close);
        }
        if let Act::Delete { view, panel } = act {
            let inputs = Map::from_iter([("panel".to_string(), json!(panel)), ("data".to_string(), json!(true))]);
            self.ask_line(*view, BlockWant::Run { block: "remove-panel".into(), inputs });
        }
        cx.notify();
    }

    fn close_empty(&mut self) {
        if self.problems.open.as_ref().is_some_and(|panel| self.problems.of(panel).next().is_none()) {
            self.problems.open = None;
        }
    }

    /// Counts a panel's problems on its tile, and opens the list of them.
    pub fn draw_problems(&self, panel: &str, window: &mut Window, cx: &mut Context<Self>) -> Option<Stateful<Div>> {
        let theme = Theme::now(cx);
        let count = Some(self.problems.of(panel).count()).filter(|count| *count > 0)?;
        let badge = PaperBadge { variant: PaperBadgeVariant::Danger, children: count.to_string(), ..Default::default() };
        let is_open = self.problems.open.as_deref() == Some(panel);
        let seen = is_open.then(|| {
            let seen = self.problems.seen.clone();
            let look = move |bounds: Bounds<Pixels>, window: &mut Window, _: &mut App| {
                if seen.get().0 != bounds {
                    seen.set((bounds, seen.get().1));
                    window.request_animation_frame();
                }
            };
            canvas(look, |_, _, _, _| {}).absolute().inset_0()
        });
        let own = panel.to_string();
        let focus = focus_of(format!("problems of {panel}"), window, cx);
        let words = self.say_of("problems.count", &[("name", &self.name_of(panel)), ("count", &count)]);
        let button = div()
            .id("problems")
            .role(Role::Button)
            .aria_label(words.clone())
            .aria_expanded(is_open)
            // The tile under it isn't pointed at
            .block_mouse_except_scroll()
            .relative()
            .rounded(px(ui::BORDER_RADIUS_HALF))
            .bg(theme.surface_app)
            .font_family(ui::FONT_ROUNDED)
            .text_size(px(ui::TEXT_SIZE_2))
            .cursor_pointer()
            .track_focus(&focus.clone().tab_stop(true))
            .tooltip(ui::hint(&words))
            .map(|own| self.touch.warms(own, "problems", window, |own, share| own.bg(tint(theme.contrast, 0.08 * share))))
            // Its margins are for when it's among words
            .child(div().mx(px(-ui::UIGAP_ONEFOURTH)).child(ui::badge(&badge, theme)))
            .children(seen)
            .on_click(cx.listener(move |shell, _, _, cx| {
                cx.stop_propagation();
                shell.problems.seen = Rc::default();
                shell.problems.open = if shell.problems.open.as_ref() == Some(&own) { None } else { Some(own.clone()) };
                cx.notify();
            }));
        Some(ui::Ring::on(button, &focus, theme, window))
    }

    /// The list that's open. PaperUI's `PaperPopover` with a `PaperList` that fills it.
    pub fn draw_problem_list(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<Deferred> {
        let panel = self.problems.open.as_ref()?;
        let theme = Theme::now(cx);
        let several = self.problems.lines.len() > 1;
        let screen = ui::inside(window).size;
        let origin = ui::inside(window).origin;
        let rows = self.problems.of(panel).map(|(line, own)| {
            let hint = [several.then_some(&line.name), Some(&own.message)].into_iter().flatten().filter(|part| !part.is_empty());
            let hint = hint.map(String::as_str).collect::<Vec<_>>().join(" · ");
            let (view, problem) = (line.view, json!(own));
            let id = SharedString::from(format!("dismiss {}/{}/{}", line.view, own.panel, own.key));
            let close = div()
                .id(id.clone())
                .role(Role::Button)
                .aria_label(self.say_of("problems.dismiss", &[("title", &own.title)]))
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .size(px(ui::CONTROL_SIZE_TINY))
                .rounded(px(ui::BORDER_RADIUS_HALF))
                .cursor_pointer()
                .map(|own| ui::Ring::stop(own, id.clone(), theme, window, cx))
                .map(|own| self.touch.tints(own, id, theme, window))
                .child(icon("close", ui::ICON_SIZE_SMALL))
                .on_click(cx.listener(move |shell, _, _, _| {
                    let inputs = Map::from_iter([("problem".to_string(), problem.clone())]);
                    shell.ask_line(view, BlockWant::Run { block: "dismiss-problem".into(), inputs });
                }));
            let delete = own.left_by.clone().map(|gone| {
                let id = SharedString::from(format!("delete files {}/{}", line.view, gone.id));
                let computer = line.name.clone();
                div()
                    .id(id.clone())
                    .role(Role::Button)
                    .flex_none()
                    .flex()
                    .items_center()
                    .h(px(ui::CONTROL_SIZE_TINY))
                    .px(px(ui::UIGAP_THREEFOURTHS))
                    .rounded(px(ui::BORDER_RADIUS_HALF))
                    .font_weight(FontWeight::MEDIUM)
                    .cursor_pointer()
                    .map(|own| ui::Ring::stop(own, id.clone(), theme, window, cx))
                    .map(|own| self.touch.tints(own, id, theme, window))
                    .child(self.say("problems.deleteFiles"))
                    .on_click(cx.listener(move |shell, _, _, cx| shell.ask_to_delete(view, &gone, &computer, cx)))
            });
            let title = div().font_weight(FontWeight::SEMIBOLD).child(own.title.clone());
            let hint = div().text_size(px(ui::TEXT_SIZE_1)).font_weight(FontWeight::MEDIUM).text_color(theme.text_subtle).child(hint);
            div()
                .flex()
                .flex_none()
                .items_center()
                .gap(px(ui::UIGAP))
                .py(px(ui::UIGAP_THREEFOURTHS))
                .pl(px(ui::UIGAP))
                .pr(px(ui::UIGAP_HALF))
                .border_t_1()
                .border_color(theme.border_subtle)
                .bg(theme.surface_raised)
                .child(div().flex_1().min_w_0().flex().flex_col().child(title).child(hint))
                .children(delete)
                .child(close)
        });
        // In the middle of the button that opened it, as far as the window has room, and over it when there's more there
        let (seen, height) = self.problems.seen.get();
        let button = seen - origin;
        let width = px(ui::SIZE_MENU_MAX).min(screen.width - px(ui::UIGAP_DOUBLE));
        let middle = button.center().x;
        let left = (middle - width / 2.).min(screen.width - width - px(EDGE)).max(px(EDGE));
        let tail = (middle - left).min(width - px(TAIL_INSET)).max(px(TAIL_INSET));
        let gap = px(ui::UIGAP_THREEFOURTHS);
        let (under, over) = (screen.height - button.bottom() - gap - px(EDGE), button.top() - gap - px(EDGE));
        let above = under < height && over > under;
        let top = if above { button.top() - gap - height } else { button.bottom() + gap }.max(px(EDGE));
        let measure = {
            let seen = self.problems.seen.clone();
            move |bounds: Bounds<Pixels>, window: &mut Window, _: &mut App| {
                if seen.get().1 != bounds.size.height {
                    seen.set((seen.get().0, bounds.size.height));
                    window.request_animation_frame();
                }
            }
        };
        let list = div()
            .id("problem list")
            .role(Role::Dialog)
            .absolute()
            .left(left)
            .top(top)
            .w(width)
            .max_h(if above { over } else { under })
            // Not until it's known where it goes
            .when(button.size.width == px(0.) || height == px(0.), |own| own.invisible())
            .occlude()
            .flex()
            .flex_col()
            .rounded(px(ui::BORDER_RADIUS))
            .border_1()
            .border_color(theme.border_strong)
            .bg(theme.surface_inset)
            .child(canvas(measure, |_, _, _, _| {}).absolute().inset(px(-ui::BORDER_WIDTH)))
            .child(draw_tail(tail, above, theme))
            .child(
                div()
                    .flex_none()
                    .py(px(ui::UIGAP_THREEFOURTHS))
                    .px(px(ui::UIGAP))
                    .text_size(px(ui::TEXT_SIZE_1))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(theme.text_subtle)
                    .child(self.name_of(panel)),
            )
            .child(ui::scroll::rolls(
                div().id("problem rows").flex().flex_col().min_h_0().rounded_b(px(ui::BORDER_RADIUS - ui::BORDER_WIDTH)).children(rows),
                Axis::Vertical,
                &self.problems.scroll,
                "problems bar",
                window,
                cx,
            ))
            .on_mouse_down_out(cx.listener(move |shell, press: &MouseDownEvent, _, cx| {
                // Its button's own press closes it
                if !seen.contains(&press.position) {
                    shell.problems.open = None;
                    cx.notify();
                }
            }));
        let share = ui::motion::toward("problems come", 0., 1., ui::SHORT_TRANSITION, ui::EASE_EMPHASIZED, window, cx);
        let from = if above { ui::UIGAP_ONEFOURTH } else { -ui::UIGAP_ONEFOURTH };
        let list = list.top(top + px(from * (1. - share)));
        Some(deferred(if share < 1. { list.opacity(share) } else { list }).with_priority(1))
    }
}

fn focus_of(name: String, window: &mut Window, cx: &mut App) -> FocusHandle {
    window.use_keyed_state(SharedString::from(name), cx, |_, cx| cx.focus_handle()).read(cx).clone()
}

/// Points at what the list is about: a square on its corner, half of it behind the list.
fn draw_tail(middle: Pixels, above: bool, theme: Theme) -> impl IntoElement {
    const HALF: f32 = (ui::UIGAP_THREEFOURTHS + ui::BORDER_WIDTH) * std::f32::consts::FRAC_1_SQRT_2;
    let paint = move |bounds: Bounds<Pixels>, (): (), window: &mut Window, _: &mut App| {
        let turn = if above { -1. } else { 1. };
        let at = |x: f32, y: f32| point(bounds.center().x + px(x), bounds.center().y + px(y * turn));
        // Where its round tip begins, and how far it gets
        let round = HALF * 0.55;
        let side = |to: &mut PathBuilder, inset: f32, base: f32| {
            to.move_to(at(-HALF + inset - base, base));
            to.line_to(at(-round, -(HALF - round) + inset));
            to.curve_to(at(round, -(HALF - round) + inset), at(0., -HALF + inset));
            to.line_to(at(HALF - inset + base, base));
        };
        let mut fill = PathBuilder::fill();
        side(&mut fill, 0., ui::BORDER_WIDTH);
        let mut edge = PathBuilder::stroke(px(ui::BORDER_WIDTH));
        side(&mut edge, ui::BORDER_WIDTH / 2., 0.);
        if let (Ok(fill), Ok(edge)) = (fill.build(), edge.build()) {
            window.paint_path(fill, if above { theme.surface_raised } else { theme.surface_inset });
            window.paint_path(edge, theme.border);
        }
    };
    let own = canvas(|_, _, _| {}, paint).absolute().left(middle - px(ui::BORDER_WIDTH + HALF)).w(px(HALF * 2.)).h(px(ui::BORDER_WIDTH));
    if above { own.bottom(px(-ui::BORDER_WIDTH)) } else { own.top(px(-ui::BORDER_WIDTH)) }
}
