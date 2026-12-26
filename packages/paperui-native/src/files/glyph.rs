//! A file the way people know it on sight: a folder, or a sheet of paper in its kind's color.
use std::f32::consts::{FRAC_PI_2, SQRT_2};

use gpui::{prelude::FluentBuilder, *};
use paper::{FileKind, FileRow};

use super::kind::{extension, look};
use crate::{
    Picture,
    draw::{icon, shadow},
    mix,
    tokens::{self as t, Theme},
};

/// Folders whose names say what they hold wear a small symbol of it.
fn badge_of(folder: &str) -> Option<&'static str> {
    Some(match folder.to_lowercase().as_str() {
        "photos" | "pictures" => "photo_camera",
        "music" => "music_note",
        "movies" | "videos" => "movie",
        "downloads" => "download",
        "documents" => "description",
        "projects" => "code",
        _ => return None,
    })
}

/// One with a small picture of it is that, by how much of it has come. `on_primary` is for one in a row that's chosen, where a blue folder wouldn't be seen.
pub fn glyph(row: &FileRow, picture: Option<(Picture, f32)>, size: f32, on_primary: bool, theme: Theme) -> Div {
    let own = div().relative().flex_none().size(px(size)).flex().items_center().justify_center();
    let small = size < 40.;
    let own = if row.kind == FileKind::Folder {
        let symbol = if row.icon.is_empty() { "folder".into() } else { SharedString::from(&row.icon) };
        let badge = badge_of(row.name()).filter(|_| !small && row.icon.is_empty());
        own.child(icon(symbol, size * 1.16).text_color(if on_primary { theme.on_color } else { theme.primary })).children(badge.map(|symbol| {
            let wide = size * 0.3;
            let ink = mix(theme.primary_deep, 0.7, rgba(0x000000ff)).opacity(0.55);
            icon(symbol, wide).absolute().left(px((size - wide) / 2.)).top(px(size * 0.58 - wide / 2.)).text_color(ink)
        }))
    } else if let Some((picture, comes)) = picture {
        own.child(photo(picture, size, small, theme).opacity(comes))
    } else {
        own.child(sheet(row, size, small, on_primary, theme))
    };
    let Some(badge) = &row.badge else { return own };
    let ink = badge.tone.map_or(theme.success, |tone| theme.role(tone));
    let mark = div().absolute().right_0().bottom(px(size * 0.04)).p(px(size * 0.04)).rounded_full().bg(theme.surface_raised).shadow(vec![cast()]);
    own.child(mark.child(icon(badge.icon.clone(), (size * 0.26).max(t::TEXT_SIZE_1)).text_color(ink)))
}

/// Whole and framed like a print. In a list it fills its square.
fn photo(picture: Picture, size: f32, small: bool, theme: Theme) -> Div {
    let ring = shadow(0., 0., t::BORDER_WIDTH, theme.border_subtle);
    if small {
        let round = px(t::BORDER_RADIUS_HALF);
        return div().flex_none().size(px(size)).rounded(round).shadow(vec![cast(), ring]).child(picture.cover(Corners::all(round)));
    }
    let own = picture.size();
    let scale = (size / f32::from(own.width.max(own.height)).max(1.)).min(1.);
    let (edge, round) = (px(size * 0.03), px(size * 0.07));
    let own = own.map(|side| (side * scale).max(px(1.)) + edge * 2.);
    let frame = div().flex_none().w(own.width).h(own.height).rounded(round).border(edge).border_color(theme.surface_raised).bg(theme.surface_raised);
    frame.shadow(vec![cast(), ring]).child(picture.cover(Corners::all(round - edge)))
}

/// What everything that lies on a page casts.
fn cast() -> BoxShadow {
    shadow(2., 4., 0., rgba(0x0000000d))
}

fn sheet(row: &FileRow, size: f32, small: bool, on_primary: bool, theme: Theme) -> Div {
    let own = look(row);
    let tone = theme.color(own.color);
    let (width, height) = (size * if small { 0.78 } else { 0.74 }, size * 0.94);
    // Its edge is around it
    let (width, height) = (width + 2. * t::BORDER_WIDTH, height + 2. * t::BORDER_WIDTH);
    let round = px(size * if small { 0.14 } else { 0.09 });
    let edge = if on_primary { rgba(0) } else { theme.border };
    let fold = (!small).then(|| mix(tone, 0.22, theme.surface_element));
    let sheet = div().relative().flex_none().w(px(width)).h(px(height)).flex().flex_col().items_center().justify_center().text_color(tone);
    let sheet = sheet.rounded(round).shadow(vec![cast()]).child(paper(size, round, theme.surface_raised, edge, fold));
    if small {
        return sheet.child(icon(own.symbol, size * 0.56));
    }
    let extension = extension(row.name()).to_uppercase();
    let wide = size * 0.13;
    let words = div().flex().max_w(relative(0.92)).overflow_hidden().gap(px(wide * 0.05)).text_size(px(wide)).font_weight(FontWeight(t::WEIGHT_BLACK));
    let letters = extension.chars().map(|letter| SharedString::from(letter.to_string()));
    sheet
        .gap(px(size * 0.04))
        .child(icon(own.symbol, size * 0.36).h(px(size * 0.36 * 1.15)))
        .when(!extension.is_empty(), |own| own.child(words.line_height(relative(1.2)).children(letters)))
}

/// The sheet itself. A corner is missing within its edge, and folded over on a large one.
fn paper(size: f32, round: Pixels, fill: Rgba, edge: Rgba, fold: Option<Hsla>) -> Div {
    let paint = canvas(
        |_, _, _| {},
        move |bounds, (), window, _| {
            let draw = |path: PathBuilder, color: Hsla, window: &mut Window| match path.build() {
                Ok(path) => window.paint_path(path, color),
                Err(error) => eprintln!("paperboard: a sheet can't be drawn: {error}"),
            };
            let within = bounds.inset(px(t::BORDER_WIDTH));
            let (corner, inner) = (px(size * 0.15 * SQRT_2), (round - px(t::BORDER_WIDTH)).max(px(0.)));
            let (left, right, top, bottom) = (within.left(), within.right(), within.top(), within.bottom());
            let radii = point(inner, inner);
            let mut path = PathBuilder::fill();
            path.move_to(point(left + inner, top));
            path.line_to(point(right - corner, top));
            path.line_to(point(right, top + corner));
            path.line_to(point(right, bottom - inner));
            path.arc_to(radii, px(FRAC_PI_2), false, true, point(right - inner, bottom));
            path.line_to(point(left + inner, bottom));
            path.arc_to(radii, px(FRAC_PI_2), false, true, point(left, bottom - inner));
            path.line_to(point(left, top + inner));
            path.arc_to(radii, px(FRAC_PI_2), false, true, point(left + inner, top));
            path.close();
            draw(path, fill.into(), window);
            window.paint_quad(quad(bounds, Corners::all(round), rgba(0), px(t::BORDER_WIDTH), edge, BorderStyle::Solid));
            let Some(fold) = fold else { return };
            let (left, bottom, inner) = (bounds.right() - px(size * 0.21), bounds.top() + px(size * 0.21), px(size * 0.05));
            let mut path = PathBuilder::fill();
            path.move_to(point(left, bounds.top()));
            path.line_to(point(bounds.right(), bottom));
            path.line_to(point(left + inner, bottom));
            path.curve_to(point(left, bottom - inner), point(left, bottom));
            path.close();
            draw(path, fold, window);
        },
    );
    div().absolute().inset_0().child(paint.size_full())
}
