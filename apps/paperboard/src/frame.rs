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
/// The room around it for its shadow.
const SHADOW: f32 = 20.;

/// What a window is opened with to have none of the system's.
pub fn options() -> (TitlebarOptions, WindowDecorations) {
    let bar = TitlebarOptions { title: Some("Paperboard".into()), appears_transparent: true, traffic_light_position: Some(point(px(13.), px(12.))) };
    (bar, WindowDecorations::Client)
}

/// How large a window is with this much in it: its shadow is a part of it where it draws that itself.
pub fn size_of(width: f32, height: f32) -> Size<Pixels> {
    let shadow = if cfg!(any(windows, target_os = "macos")) { 0. } else { SHADOW * 2. };
    size(px(width + shadow), px(height + shadow))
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

/// Puts everything in a window: its corners are round and it casts a shadow, where the system does neither.
pub fn around(own: Div, window: &mut Window, cx: &App) -> Div {
    if !matches!(window.window_decorations(), Decorations::Client { .. }) || cfg!(any(windows, target_os = "macos")) {
        return own;
    }
    window.set_client_inset(px(SHADOW));
    let round = ui::corners(window);
    window.set_client_corner_radii(round);
    let (inside, whole) = (ui::inside(window), window.viewport_size());
    let is_free = inside.size.width < whole.width && inside.size.height < whole.height;
    let strength = if window.is_window_active() { 0.35 } else { 0.2 };
    let shadow = BoxShadow::new(px(0.), px(3.), Hsla { a: strength, ..black() }).blur_radius(px(SHADOW * 0.55));
    let rounded = |own: Div| own.rounded_tl(round.top_left).rounded_tr(round.top_right).rounded_br(round.bottom_right).rounded_bl(round.bottom_left);
    let line = rounded(div().absolute().inset_0()).border_1().border_color(Theme::now(cx).border);
    let line = is_free.then(|| deferred(line).with_priority(10));
    let place = div().absolute().left(inside.left()).top(inside.top()).w(inside.size.width).h(inside.size.height);
    let place = rounded(place).when(is_free, |own| own.shadow(vec![shadow]));
    div().relative().size_full().child(place.child(rounded(own)).children(line).children(draw_edges(window)))
}

/// What the window is pulled by: its shadow, and a little of what's within that.
fn draw_edges(window: &Window) -> Option<AnyElement> {
    let Decorations::Client { tiling } = window.window_decorations() else { return None };
    if window.is_fullscreen() || window.is_maximized() {
        return None;
    }
    let edge = |at: ResizeEdge| {
        let (out, thick, long) = (px(-SHADOW), px(SHADOW + EDGE), px(CORNER));
        let own = div().id(ElementId::NamedInteger("edge".into(), at as u64)).absolute().occlude();
        let corner = px(SHADOW + CORNER);
        let own = match at {
            ResizeEdge::Top => own.top(out).left(long).right(long).h(thick).cursor_ns_resize(),
            ResizeEdge::Bottom => own.bottom(out).left(long).right(long).h(thick).cursor_ns_resize(),
            ResizeEdge::Left => own.left(out).top(long).bottom(long).w(thick).cursor_ew_resize(),
            ResizeEdge::Right => own.right(out).top(long).bottom(long).w(thick).cursor_ew_resize(),
            // The buttons are near to the upper ones
            ResizeEdge::TopLeft => own.top(out).left(out).size(thick).cursor_nwse_resize(),
            ResizeEdge::BottomRight => own.bottom(out).right(out).size(corner).cursor_nwse_resize(),
            ResizeEdge::TopRight => own.top(out).right(out).size(thick).cursor_nesw_resize(),
            ResizeEdge::BottomLeft => own.bottom(out).left(out).size(corner).cursor_nesw_resize(),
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
    let over = div().absolute().inset_0().children(all.into_iter().filter(|(_, held)| !held).map(|(at, _)| edge(at)));
    Some(deferred(over).with_priority(10).into_any_element())
}
