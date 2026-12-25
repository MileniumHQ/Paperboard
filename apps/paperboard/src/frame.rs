//! What's around a window's inside where the system doesn't draw it: the strip that it's moved by, the buttons that close
//! and size it, and the edges it's pulled by.
use gpui::{prelude::FluentBuilder, *};
use paperui::{self as ui, Theme, icon, tint};

/// How tall the strip is, on every page.
pub const HEIGHT: f32 = 38.;
/// The room that the system's own buttons take on a Mac.
const LIGHTS: f32 = 84. - 12.;
const BUTTON: f32 = if cfg!(windows) { 46. } else { 36. };
/// How near to an edge it's pulled by that edge, and how far along it by its corner.
const EDGE: f32 = 5.;
const CORNER: f32 = 14.;

/// What a window is opened with to have none of the system's.
pub fn options() -> (TitlebarOptions, WindowDecorations) {
    let bar = TitlebarOptions { title: Some("Paperboard".into()), appears_transparent: true, traffic_light_position: Some(point(px(13.), px(12.))) };
    (bar, WindowDecorations::Client)
}

/// Those that this window has here, in their order.
fn buttons(window: &Window, cx: &App) -> Vec<WindowButton> {
    let all = [WindowButton::Minimize, WindowButton::Maximize, WindowButton::Close];
    if cfg!(windows) {
        return all.into();
    }
    if cfg!(target_os = "macos") || !matches!(window.window_decorations(), Decorations::Client { .. }) {
        return Vec::new();
    }
    let (can, wanted) = (window.window_controls(), cx.button_layout());
    let is_wanted = |own: &WindowButton| wanted.is_none_or(|wanted| wanted.left.iter().chain(&wanted.right).any(|named| named.as_ref() == Some(own)));
    let can = |own: &WindowButton| match own {
        WindowButton::Minimize => can.minimize,
        WindowButton::Maximize => can.maximize,
        WindowButton::Close => true,
    };
    all.into_iter().filter(|own| can(own) && is_wanted(own)).collect()
}

/// How much of the strip isn't free, from the left and from the right.
pub fn taken(window: &Window, cx: &App) -> (Pixels, Pixels) {
    #[expect(clippy::cast_precision_loss, reason = "there are three at most")]
    let right = buttons(window, cx).len() as f32 * BUTTON;
    (px(if cfg!(target_os = "macos") && !window.is_fullscreen() { LIGHTS } else { 0. }), px(right))
}

/// Has the window move with the pointer, and take the whole screen at a double click.
pub fn moves(strip: Stateful<Div>) -> Stateful<Div> {
    if cfg!(windows) {
        return strip.window_control_area(WindowControlArea::Drag);
    }
    strip
        .on_mouse_down(MouseButton::Left, |event, window, _| match event.click_count {
            2 if cfg!(target_os = "macos") => window.titlebar_double_click(),
            2 => window.zoom_window(),
            _ => window.start_window_move(),
        })
        .on_mouse_down(MouseButton::Right, |event, window, _| window.show_window_menu(event.position))
}

pub fn draw_buttons(window: &Window, say: impl Fn(&str) -> String, close: impl Fn(&mut Window, &mut App) + 'static, cx: &App) -> Option<Div> {
    let theme = Theme::now(cx);
    let own = buttons(window, cx);
    let mut close = Some(close);
    let drawn: Vec<_> = own
        .iter()
        .map(|own| {
            let (symbol, words, area) = match own {
                WindowButton::Minimize => ("remove", "minimize", WindowControlArea::Min),
                WindowButton::Maximize if window.is_maximized() => ("filter_none", "restore", WindowControlArea::Max),
                WindowButton::Maximize => ("crop_square", "maximize", WindowControlArea::Max),
                WindowButton::Close => ("close", "close", WindowControlArea::Close),
            };
            // The icons for these two are filled
            let square = || div().absolute().size(px(9.)).rounded(px(1.5)).border_1().border_color(theme.text);
            let picture = match symbol {
                "crop_square" => div().relative().size(px(9.)).child(square()),
                "filter_none" => div().relative().size(px(11.)).child(square().top_0().right_0()).child(square().bottom_0().left_0().bg(theme.surface_app)),
                _ => icon(symbol, ui::ICON_SIZE_SMALL),
            };
            let button = div()
                .id(own.id())
                .role(Role::Button)
                .aria_label(say(words))
                .flex()
                .items_center()
                .justify_center()
                .w(px(BUTTON))
                .h_full()
                .occlude()
                .hover(move |style| match symbol {
                    "close" if cfg!(windows) => style.bg(theme.danger).text_color(theme.on_primary),
                    _ => style.bg(tint(theme.contrast, 0.08)),
                })
                .active(move |style| style.bg(tint(theme.contrast, 0.14)))
                .child(picture);
            // Windows sees to a press on these itself
            if cfg!(windows) {
                return button.window_control_area(area);
            }
            let close = if *own == WindowButton::Close { close.take() } else { None };
            button.on_click(move |_, window, cx| match (area, &close) {
                (WindowControlArea::Min, _) => window.minimize_window(),
                (_, Some(close)) => close(window, cx),
                _ => window.zoom_window(),
            })
        })
        .collect();
    (!drawn.is_empty()).then(|| div().absolute().top_0().right_0().h(px(HEIGHT)).flex().text_color(theme.text).children(drawn))
}

/// The edges, over everything that's in the window. The system has its own on Windows and a Mac.
pub fn draw_edges(window: &Window, cx: &App) -> Option<AnyElement> {
    let Decorations::Client { tiling } = window.window_decorations() else { return None };
    if cfg!(any(windows, target_os = "macos")) || window.is_fullscreen() || window.is_maximized() {
        return None;
    }
    let edge = |at: ResizeEdge| {
        let (thick, long) = (px(EDGE), px(CORNER));
        let own = div().id(ElementId::NamedInteger("edge".into(), at as u64)).absolute().occlude();
        let own = match at {
            ResizeEdge::Top => own.top_0().left(long).right(long).h(thick).cursor_ns_resize(),
            ResizeEdge::Bottom => own.bottom_0().left(long).right(long).h(thick).cursor_ns_resize(),
            ResizeEdge::Left => own.left_0().top(long).bottom(long).w(thick).cursor_ew_resize(),
            ResizeEdge::Right => own.right_0().top(long).bottom(long).w(thick).cursor_ew_resize(),
            ResizeEdge::TopLeft => own.top_0().left_0().size(thick).cursor_nwse_resize(),
            ResizeEdge::BottomRight => own.bottom_0().right_0().size(long).cursor_nwse_resize(),
            ResizeEdge::TopRight => own.top_0().right_0().size(thick).cursor_nesw_resize(),
            ResizeEdge::BottomLeft => own.bottom_0().left_0().size(long).cursor_nesw_resize(),
        };
        own.on_mouse_down(MouseButton::Left, move |_, window, cx| {
            cx.stop_propagation();
            window.start_window_resize(at);
        })
    };
    let all = [
        (ResizeEdge::Top, tiling.top),
        (ResizeEdge::Bottom, tiling.bottom),
        (ResizeEdge::Left, tiling.left),
        (ResizeEdge::Right, tiling.right),
        (ResizeEdge::TopLeft, tiling.top || tiling.left),
        (ResizeEdge::TopRight, tiling.top || tiling.right),
        (ResizeEdge::BottomLeft, tiling.bottom || tiling.left),
        (ResizeEdge::BottomRight, tiling.bottom || tiling.right),
    ];
    let line = div().absolute().inset_0().when(!tiling.is_tiled(), |own| own.border_1().border_color(Theme::now(cx).border));
    let over = div().absolute().inset_0().child(line).children(all.into_iter().filter(|(_, held)| !held).map(|(at, _)| edge(at)));
    Some(deferred(over).with_priority(10).into_any_element())
}
