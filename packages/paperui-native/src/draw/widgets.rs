//! What's in Home's tiles. Everything is as large as the tile has room for, and what doesn't fit is left out whole.
use super::*;

/// How much room a widget has, before Home is drawn smaller by `zoom`.
#[derive(Clone, Copy)]
pub(super) struct Tiled {
    pub size: Size<f32>,
    pub zoom: f32,
    /// Between the widget's title and what's at its bottom.
    pub body: Size<f32>,
    /// How many figures under each other share that.
    pub figures: f32,
}

impl Default for Tiled {
    fn default() -> Self {
        Self { size: Size::default(), zoom: 1., body: Size::default(), figures: 1. }
    }
}

const PAD: f32 = t::UIGAP;
const TEXT: f32 = t::TEXT_SIZE_1;
const LINE: f32 = TEXT * t::LEADING_SNUG;
const HEADER: f32 = t::TEXT_SIZE_2 * t::LEADING_SNUG;
const GAP: f32 = t::UIGAP_ONEFOURTH;
const METER: f32 = t::THICKEST_BORDER_WIDTH * 2.;
/// Narrower than this, the title needs the icon's room.
const NARROW: f32 = 150.;
/// How much smaller a figure gets before its meter goes.
const SHRINKS: f32 = 0.7;
/// How thick a ring is, for how large it is, and how far apart its parts are for how long it is.
const RING: f32 = 0.13;
const APART: f32 = 0.008;

/// What a figure is shown with: how large it is, and what there's room for.
#[derive(Debug, PartialEq)]
struct Fit {
    size: f32,
    caption: bool,
    meter: bool,
}

impl Fit {
    /// `tall` is how much of the body it has, and `wide` how wide the figure is for each unit of its size.
    fn of(body: Size<f32>, tall: f32, width: f32, wide: f32, caption: bool, meter: bool) -> Self {
        let (share, most) = match (meter, caption) {
            (true, _) => (0.3, t::TEXT_SIZE_12),
            (false, true) => (0.4, t::TEXT_SIZE_12),
            (false, false) => (0.6, t::TEXT_SIZE_14),
        };
        let size = (body.height * share).min(width * 0.2).min(most).max(t::TEXT_SIZE_3).min(width / wide.max(0.01));
        let under = GAP + t::UIGAP_SIXTH + METER;
        let left = tall - if meter { under } else { 0. };
        if left >= size + if caption { GAP + LINE } else { 0. } {
            Self { size, caption, meter }
        } else if !meter || left >= size * SHRINKS {
            Self { size: size.min(left), caption: false, meter }
        } else {
            Self { size: size.min(tall), caption: false, meter: false }
        }
    }
}

/// How many of this many rows fit, and how many are counted in a line under them.
fn rows_in(height: f32, rows: usize, tall: f32) -> (usize, usize) {
    let shown = if rows as f32 * tall <= height { rows } else { (((height - TEXT) / tall).max(0.) as usize).min(rows) };
    (shown, rows - shown)
}

/// A role's color for words.
fn ink(theme: &Theme, role: PaperRole) -> Rgba {
    match role {
        PaperRole::Primary | PaperRole::Brand => theme.primary_ink,
        PaperRole::Success => theme.success_ink,
        PaperRole::Danger => theme.danger_ink,
        PaperRole::Warning => theme.warning_deep,
        PaperRole::Attention => theme.attention_deep,
        PaperRole::Extra1 => theme.extra_1_deep,
        PaperRole::Extra2 => theme.extra_2_deep,
        PaperRole::Extra3 => theme.extra_3_deep,
    }
}

/// Something round, that much of a turn from its top.
fn on_circle(middle: Point<Pixels>, far: Pixels, turn: f32) -> Point<Pixels> {
    let angle = turn * TAU - FRAC_PI_2;
    middle + point(far * angle.cos(), far * angle.sin())
}

fn paint_line(points: impl IntoIterator<Item = Point<Pixels>>, mut path: PathBuilder, color: impl Into<Background>, window: &mut Window) {
    for (place, at) in points.into_iter().enumerate() {
        if place == 0 { path.move_to(at) } else { path.line_to(at) }
    }
    if let Ok(path) = path.build() {
        window.paint_path(path, color);
    }
}

fn paint_dot(at: Point<Pixels>, side: Pixels, color: impl Into<Background>, window: &mut Window) {
    window.paint_quad(fill(Bounds::centered_at(at, size(side, side)), color).corner_radii(side / 2.));
}

impl Pen<'_, '_> {
    /// As large as this is where Home is drawn as large as it can be.
    fn z(&self, length: f32) -> Pixels {
        px(length * self.tiled.zoom)
    }

    pub(super) fn say_of(&self, key: &str, values: &[(&str, &dyn std::fmt::Display)]) -> String {
        WORDS.get(&self.view.lang(), key, values)
    }

    /// How wide words are, and over how many lines when there's only this much room.
    fn wide(&self, words: &str, size: f32, weight: f32, room: Option<f32>) -> (f32, usize) {
        let words = SharedString::from(words.replace('\n', " "));
        let color = self.theme.text.into();
        let font = Font { weight: FontWeight(weight), ..font(FONT) };
        let run = TextRun { len: words.len(), font, color, background_color: None, underline: None, strikethrough: None };
        let text = self.window.text_system();
        let Some(room) = room else { return (f32::from(text.shape_line(words, px(size), &[run], None).width()), 1) };
        let lines = text.shape_text(words, px(size), &[run], Some(px(room)), None);
        (room, lines.map_or(1, |lines| lines.iter().map(|line| line.wrap_boundaries().len() + 1).sum()))
    }

    pub(super) fn widget(&mut self, own: &PaperWidget, at: Place) -> AnyElement {
        let (theme, before) = (self.theme, self.tiled);
        let Size { width, height } = before.size;
        let gap = (width.min(height) * 0.045).clamp(t::UIGAP_HALF, t::UIGAP);
        let has_header = !own.title.is_empty() || !own.detail.is_empty() || !own.action.is_empty();
        let ends = [(has_header, HEADER), (!own.footer.is_empty(), t::CONTROL_SIZE_TINY)];
        let taken: f32 = ends.iter().filter(|(there, _)| *there).map(|(_, tall)| tall + gap).sum();
        let figures = own.children.iter().filter(|node| matches!(node, Node::PaperWidgetStat(_))).count().max(1) as f32;
        let left = (height - PAD * 2. - taken - gap * (figures - 1.)).max(0.);
        (self.tiled.body, self.tiled.figures) = (size((width - PAD * 2.).max(0.), left), figures);

        let header = has_header.then(|| {
            let icon = match own.picture.as_str() {
                _ if width <= NARROW => None,
                "" if own.icon.is_empty() => None,
                "" => Some(icon(own.icon.clone(), t::ICON_SIZE_TINY * self.tiled.zoom).text_color(theme.text_subtle).into_any_element()),
                name => {
                    let picture = self.view.picture_of(name, self.cx).map(|own| own.cover(Corners::default()));
                    Some(div().flex_none().size(self.z(t::ICON_SIZE_TINY)).children(picture).into_any_element())
                }
            };
            let title = div().flex_auto().min_w_0().truncate().font_weight(FontWeight::BOLD).child(SharedString::from(&own.title));
            let detail = (!own.detail.is_empty()).then(|| {
                let own = div().flex().flex_none().items_center().gap(self.z(t::UIGAP_ONEFOURTH)).ml_auto().whitespace_nowrap();
                own.text_size(self.z(TEXT)).text_color(theme.text_subtle)
            });
            let detail = detail.map(|line| line.children(self.nodes(&own.detail, at.child("detail"))));
            // A detail that doesn't fit beside the title goes to a second line, which isn't seen
            let heading = div().flex().flex_1().flex_wrap().min_w_0().h_full().gap_x(self.z(t::UIGAP_HALF)).overflow_hidden().child(title).children(detail);
            let action = (!own.action.is_empty()).then(|| {
                let own = self.nodes(&own.action, at.child("action"));
                div().flex().flex_none().items_center().my(self.z((HEADER - t::CONTROL_SIZE_TINY) / 2.)).mr(self.z(-t::UIGAP_ONEFOURTH)).children(own)
            });
            let line = div().flex().flex_none().items_center().gap(self.z(t::UIGAP_HALF)).h(self.z(HEADER)).line_height(self.z(HEADER));
            line.text_size(self.z(t::TEXT_SIZE_2)).children(icon).child(heading).children(action)
        });
        let children = self.nodes(&own.children, at.child("body"));
        let hangs = own.children.iter().any(|node| matches!(node, Node::PaperWidgetRows(_)));
        let body = div().flex().flex_1().flex_col().min_h_0().min_w_0().gap(self.z(gap)).overflow_hidden();
        let body = if hangs { body } else { body.justify_center() }.children(children);
        let footer = (!own.footer.is_empty()).then(|| {
            let line = div().flex().flex_none().items_center().justify_between().gap(self.z(t::UIGAP_HALF)).min_h(self.z(t::CONTROL_SIZE_TINY));
            line.text_color(theme.text_subtle).children(self.nodes(&own.footer, at.child("footer")))
        });
        let press = (!own.on_press.is_none()).then(|| {
            let (stop, act, on) = (self.stop(at.child("press")).inside(), self.act.clone(), own.on_press.clone());
            div()
                .id(at.child("press").id())
                .role(Role::Button)
                .aria_label(own.press_label.clone())
                .absolute()
                .inset_0()
                .cursor_pointer()
                .map(|own| self.warms(own, at.child("press"), |own, share| own.bg(tint(theme.surface_inset, share))))
                .map(|own| stop.on(own))
                .on_click(move |_, _, cx| act.send(&on, Value::Null, cx))
        });
        self.tiled = before;
        let layout = div().relative().size_full().p(self.z(PAD)).flex().flex_col().gap(self.z(gap)).children(header).child(body).children(footer);
        div().relative().size_full().overflow_hidden().text_size(self.z(TEXT)).line_height(self.z(LINE)).children(press).child(layout).into_any_element()
    }

    pub(super) fn widget_dot(&self, own: &PaperWidgetDot) -> AnyElement {
        let line = div().flex().items_center().gap(self.z(t::UIGAP_ONEFOURTH)).whitespace_nowrap();
        line.child(self.state_dot(own.tone)).child(SharedString::from(&own.children)).into_any_element()
    }

    /// Without a role it's hollow.
    fn state_dot(&self, role: Option<PaperRole>) -> Div {
        let own = div().flex_none().size(self.z(t::UIGAP_HALF)).rounded_full();
        match role {
            Some(role) => own.bg(self.theme.role(role)),
            None => own.border(self.z(t::THICK_BORDER_WIDTH)).border_color(self.theme.text_faint),
        }
    }

    pub(super) fn widget_stat(&mut self, own: &PaperWidgetStat, among: usize, at: Place) -> AnyElement {
        let (theme, body, among) = (self.theme, self.tiled.body, among.max(1) as f32);
        let width = (body.width - PAD * (among - 1.)) / among;
        let wide = self.wide(&own.value, 100., t::WEIGHT_BOLD, None).0 / 100.;
        let fit = Fit::of(body, body.height / self.tiled.figures, width, wide, !own.caption.is_empty(), own.meter.is_some());
        let value = div().whitespace_nowrap().font_weight(FontWeight::BOLD).text_size(self.z(fit.size)).line_height(self.z(fit.size));
        let value = value.when_some(own.tone, |own, role| own.text_color(ink(&theme, role))).child(SharedString::from(&own.value));
        let caption = fit.caption.then(|| {
            let line = div().flex().items_center().gap(self.z(t::UIGAP_ONEFOURTH)).min_w_0().text_color(theme.text_subtle);
            line.child(div().min_w_0().truncate().child(SharedString::from(&own.caption)))
                .children(own.dot.map(|role| self.state_dot(Some(role))))
                .when(!own.dot_label.is_empty(), |line| line.child(div().flex_none().child(SharedString::from(&own.dot_label))))
        });
        let meter = own.meter.filter(|_| fit.meter).map(|share| {
            let round = self.z(METER / 2.);
            let track = div().flex_none().w_full().h(self.z(METER)).mt(self.z(t::UIGAP_SIXTH)).rounded(round).overflow_hidden().bg(tint(theme.contrast, 0.08));
            track.child(div().h_full().w(relative(self.grown(at, share))).rounded(round).bg(theme.role(own.meter_tone)))
        });
        let label = if own.label.is_empty() { format!("{} {}", own.value, own.caption) } else { own.label.clone() };
        let stat =
            div().id(at.id()).role(Role::Image).aria_label(label).flex().flex_col().justify_center().flex_1().flex_basis(px(0.)).min_w_0().gap(self.z(GAP));
        let stat = stat.when(self.hints && !own.hint.is_empty(), |stat| stat.tooltip(hint(&own.hint)));
        stat.child(value).children(caption).children(meter).into_any_element()
    }

    pub(super) fn widget_stats(&mut self, own: &PaperWidgetStats, at: Place) -> AnyElement {
        let stats: Vec<_> = own.stats.iter().enumerate().map(|(place, stat)| self.widget_stat(stat, own.stats.len(), at.child(place))).collect();
        div().id(at.id()).role(Role::Group).aria_label(own.label.clone()).flex().flex_none().gap(self.z(PAD)).min_w_0().children(stats).into_any_element()
    }

    pub(super) fn widget_rows(&mut self, own: &PaperWidgetRows, at: Place) -> AnyElement {
        let theme = self.theme;
        let tall = LINE + t::UIGAP_SIXTH * 2.;
        let (shown, left) = rows_in(self.tiled.body.height, own.rows.len(), tall);
        let has_dots = |row: &WidgetRow| row.tone.is_some() || row.hollow;
        let rows: Vec<_> = own.rows[..shown]
            .iter()
            .map(|row| {
                let place = at.child(&row.key);
                let label = div().flex_1().min_w_0().truncate().when(row.code, |own| own.font_family(FONT_CODE)).child(SharedString::from(&row.label));
                let picture = self.view.picture_of(&row.picture, self.cx).map(|own| own.cover(Corners::default()).into_any_element());
                let glyph = || icon(row.icon.clone(), LINE * self.tiled.zoom).text_color(theme.text_subtle).into_any_element();
                let front = picture.or_else(|| (!row.icon.is_empty()).then(glyph)).map(|own| div().flex_none().size(self.z(LINE)).child(own));
                let detail = div().flex_none().max_w(relative(0.45)).truncate().text_color(theme.text_subtle).child(SharedString::from(&row.detail));
                let line = div().id(place.id()).flex().flex_none().items_center().gap(self.z(t::UIGAP_HALF)).h(self.z(tall));
                let line = line
                    .when(has_dots(row), |own| own.child(self.state_dot(row.tone)))
                    .children(front)
                    .child(label)
                    .when(!row.detail.is_empty(), |own| own.child(detail));
                if row.on_click.is_none() {
                    return line.into_any_element();
                }
                let (stop, act, on) = (self.stop(place).inside(), self.act.clone(), row.on_click.clone());
                // What it's marked with reaches past the words
                line.role(Role::Button)
                    .aria_label(if row.about.is_empty() { row.label.clone() } else { row.about.clone() })
                    .relative()
                    .mx(self.z(-t::UIGAP_THIRD))
                    .px(self.z(t::UIGAP_THIRD))
                    .rounded(self.z(t::BORDER_RADIUS_HALF))
                    .cursor_pointer()
                    .map(|own| self.warms(own, place, |own, share| own.bg(tint(theme.surface_inset, share))))
                    .map(|own| stop.on(own))
                    .on_click(move |_, _, cx| {
                        cx.stop_propagation();
                        act.send(&on, Value::Null, cx);
                    })
                    .into_any_element()
            })
            .collect();
        let more =
            (left > 0).then(|| div().flex_none().line_height(self.z(TEXT)).text_color(theme.text_subtle).child(self.say_of("home.more", &[("count", &left)])));
        // The room for what the rows are marked with is outside of what's cut off
        div().flex().flex_col().children(rows).children(more).into_any_element()
    }

    pub(super) fn widget_message(&mut self, own: &PaperWidgetMessage, at: Place) -> AnyElement {
        let (theme, body) = (self.theme, self.tiled.body);
        let title = self.wide(&own.title, t::TEXT_SIZE_2, t::WEIGHT_SEMIBOLD, Some(body.width)).1.min(2);
        let described = self.wide(&own.description, TEXT, 400., Some(body.width)).1;
        let buttons = if own.children.is_empty() { 0. } else { t::CONTROL_SIZE_TINY + t::UIGAP_ONEFOURTH + GAP };
        let left = body.height - title as f32 * HEADER - buttons;
        let is_described = !own.description.is_empty() && left >= described as f32 * LINE + GAP;
        // When even the title is too tall, it's one line
        let (lines, tall) = if left >= 0. || title == 1 && buttons > 0. { (title, HEADER) } else { (1, t::TEXT_SIZE_2) };
        let words = div().max_w_full().text_size(self.z(t::TEXT_SIZE_2)).line_height(self.z(tall)).font_weight(FontWeight(t::WEIGHT_SEMIBOLD));
        let words = words.line_clamp(lines).text_ellipsis().when_some(own.tone, |own, role| own.text_color(ink(&theme, role)));
        let description = is_described.then(|| div().text_color(theme.text_subtle).child(SharedString::from(&own.description)));
        let buttons = (!own.children.is_empty()).then(|| {
            let line = div().flex().flex_wrap().gap(self.z(t::UIGAP_HALF)).mt(self.z(t::UIGAP_ONEFOURTH)).ml(self.z(-t::UIGAP_THREEFOURTHS));
            line.children(self.nodes(&own.children, at))
        });
        let message = div().id(at.id()).flex().flex_col().flex_none().items_start().gap(self.z(GAP)).min_w_0();
        let message = message.when(self.hints && !own.hint.is_empty(), |message| message.tooltip(hint(&own.hint)));
        message.child(words.child(SharedString::from(&own.title))).children(description).children(buttons).into_any_element()
    }

    pub(super) fn widget_ring(&mut self, own: &PaperWidgetRing, at: Place) -> AnyElement {
        let (theme, body) = (self.theme, self.tiled.body);
        let is_tall = !own.trend.is_empty();
        let gap = if is_tall { (self.tiled.size.width.min(self.tiled.size.height) * 0.045).clamp(t::UIGAP_HALF, t::UIGAP) } else { PAD };
        // It takes the rows it has when it's under the ring, and those that fit beside it
        let rows = if is_tall { own.fits.len() } else { ((body.height / LINE) as usize).clamp(1, own.fits.len().max(1)) };
        let parts = rows.checked_sub(1).and_then(|place| own.fits.get(place)).map_or(&[][..], Vec::as_slice);
        let named = &parts[parts.len().saturating_sub(rows)..];
        let color = |part: &WidgetPart| part.color.map_or(mix(theme.contrast, 0.16, theme.surface_raised), |own| theme.color(own).into());
        let legend = div().flex().flex_col().min_w_0().overflow_hidden().children(named.iter().map(|part| {
            let swatch = div().flex_none().size(self.z(t::UIGAP * 2. / 3.)).rounded_full().bg(color(part)).border_1().border_color(theme.border_strong);
            let detail = div().flex_none().text_color(theme.text_subtle).child(SharedString::from(&part.detail));
            let line = div().flex().flex_none().items_center().gap(self.z(t::UIGAP_HALF)).h(self.z(LINE)).min_w_0().child(swatch);
            line.child(div().flex_1().min_w_0().truncate().child(SharedString::from(&part.label))).child(detail)
        }));
        let side = if is_tall { (body.height - named.len() as f32 * LINE - gap).max(0.) } else { body.height };
        let shares = parts.iter().filter(|part| part.color.is_some()).enumerate().map(|(place, part)| {
            let id = at.child("share").child(place).id();
            (toward(id, part.share, part.share, t::MID_TRANSITION, t::EASE_SYMMETRIC, self.window, self.cx), color(part))
        });
        let shares: Vec<_> = shares.collect();
        let paint = move |bounds: Bounds<Pixels>, (): (), window: &mut Window, _: &mut App| {
            let thick = bounds.size.width * RING;
            let far = (bounds.size.width - thick) / 2.;
            let mut arc = |from: f32, share: f32, color: Hsla| {
                let steps = (share * 72.).ceil().max(1.) as usize;
                let points = (0..=steps).map(|step| on_circle(bounds.center(), far, from + share * step as f32 / steps as f32));
                paint_line(points, PathBuilder::stroke(thick), color, window);
            };
            arc(0., 1., tint(theme.contrast, 0.08));
            let (mut from, is_alone) = (0., shares.len() < 2);
            for (share, color) in &shares {
                let drawn = if is_alone { *share } else { share - APART };
                // One that's thinner than what's between them isn't seen
                if drawn > 0. {
                    arc(from, drawn, *color);
                }
                from += share;
            }
        };
        let figure = self.z(body.height * if is_tall { 0.09 } else { 0.22 });
        let figure =
            div().absolute().inset_0().flex().items_center().justify_center().text_size(figure).line_height(relative(1.1)).font_weight(FontWeight::BOLD);
        let ring = div().relative().flex_none().size(self.z(side)).child(canvas(|_, _, _| {}, paint).absolute().inset_0());
        let ring = ring.child(figure.child(SharedString::from(&own.value)));
        let whole = div().id(at.id()).role(Role::Image).aria_label(own.label.clone()).flex().flex_1().min_h_0();
        if is_tall {
            let trends: Vec<_> = own.trend.iter().map(|own| self.widget_trend(own, at.child("trend"))).collect();
            let charts = div().flex().flex_1().min_h_0().items_center().gap(self.z(PAD)).child(ring).children(trends);
            return whole.flex_col().gap(self.z(gap)).child(charts).child(legend.flex_none()).into_any_element();
        }
        whole.items_center().gap(self.z(PAD)).child(ring).child(legend.flex_1()).into_any_element()
    }

    pub(super) fn widget_trend(&mut self, own: &PaperWidgetTrend, at: Place) -> AnyElement {
        let theme = self.theme;
        let lines: Vec<_> = own.lines.iter().map(|line| (line.values.clone(), theme.color(line.color))).collect();
        let (span, fills, width) = (own.span.max(2) as usize - 1, own.fill, self.z(t::THICK_BORDER_WIDTH));
        let paint = move |bounds: Bounds<Pixels>, (): (), window: &mut Window, _: &mut App| {
            for (values, color) in &lines {
                let begins = values.len().saturating_sub(span + 1);
                let values = &values[begins..];
                // One figure is no line yet
                if values.len() < 2 {
                    continue;
                }
                let at = |(place, value): (usize, &f32)| {
                    let along = 1. - (values.len() - 1 - place) as f32 / span as f32;
                    bounds.origin + point(bounds.size.width * along, bounds.size.height * (1. - value.clamp(0., 1.)))
                };
                let points: Vec<_> = values.iter().enumerate().map(at).collect();
                if fills {
                    let ends = [points[points.len() - 1], points[0]].map(|own| point(own.x, bounds.bottom()));
                    let mut path = PathBuilder::fill();
                    path.add_polygon(&[&points[..], &ends].concat(), true);
                    if let Ok(path) = path.build() {
                        window.paint_path(path, tint(*color, 0.14));
                    }
                }
                paint_line(points, round_stroke(width), *color, window);
            }
        };
        let said = own.lines.iter().map(|line| format!("{} {}", line.label, line.detail)).collect::<Vec<_>>().join(", ");
        let chart = div().id(at.id()).role(Role::Image).aria_label(format!("{}: {said}", own.label)).relative().flex_1().min_w_0().min_h_0().h_full();
        chart.border_b_1().border_color(theme.border_subtle).child(canvas(|_, _, _| {}, paint).absolute().inset_0()).into_any_element()
    }

    pub(super) fn widget_drop(&mut self, own: &PaperWidgetDrop, at: Place) -> AnyElement {
        const ZONE: &str = "widget drop";
        let (theme, Size { width, height }) = (self.theme, self.tiled.size);
        let (is_wide, is_small) = (width >= height * 1.5, width - PAD * 2. <= NARROW);
        let symbol = icon(own.icon.clone(), (width.min(height) * 0.4).clamp(t::ICON_SIZE_MEDIUM, t::ICON_SIZE_XLARGE) * self.tiled.zoom);
        let words = div().min_w_0().text_size(self.z(if is_small { TEXT } else { t::TEXT_SIZE_2 })).font_weight(FontWeight::BOLD).text_color(theme.text);
        let words = words.when(is_small, |own| own.whitespace_nowrap()).child(SharedString::from(&own.children));
        let zone = div().flex().size_full().items_center().justify_center().p(self.z(t::UIGAP_HALF)).rounded(self.z(t::BORDER_RADIUS_HALF));
        let zone = zone.border(self.z(t::THICK_BORDER_WIDTH)).border_dashed().border_color(theme.border).text_color(theme.text_subtle);
        let zone = if is_wide { zone.gap(self.z(t::UIGAP_HALF)) } else { zone.flex_col().text_center().gap(self.z(GAP)) };
        // GPUI styles only what the pointer can be over, which its cursor makes it
        let zone = zone
            .cursor_pointer()
            .group_drag_over::<ExternalPaths>(ZONE, move |style| style.border_color(theme.primary).bg(tint(theme.primary, 0.1)).text_color(theme.primary_ink));
        let (stop, act, on) = (self.stop(at).inside(), self.act.clone(), own.on_offer.clone());
        let (dropped, onto) = (act.clone(), on.clone());
        div()
            .id(at.id())
            .group(ZONE)
            .role(Role::Button)
            .aria_label(own.label.clone())
            .size_full()
            .p(self.z(PAD))
            .line_height(relative(t::LEADING_SNUG))
            .cursor_pointer()
            .map(|own| self.warms(own, at, |own, share| own.bg(tint(theme.surface_inset, share))))
            .map(|own| stop.on(own))
            .on_click(move |_, _, cx| act.press(&on, Some(FileKind::File), cx))
            .on_drop(move |paths: &ExternalPaths, _, cx| dropped.offer(&onto, None, Handed::Paths(paths.paths().to_vec()), cx))
            .child(zone.child(symbol).child(words))
            .into_any_element()
    }

    pub(super) fn clock(&mut self, own: &PaperClock, at: Place) -> AnyElement {
        let (theme, Size { width, height }) = (self.theme, self.tiled.size);
        let has_hands = own.size.h > 1;
        self.view.tick(Duration::from_secs(if has_hands { 1 } else { 60 }), self.cx);
        let (now, [time, weekday, date, short]) = crate::dates::now(&self.view.lang());
        let label = format!("{time}, {weekday}, {date}");
        let clock =
            div().id(at.id()).role(Role::Image).aria_label(label).size_full().flex().items_center().whitespace_nowrap().line_height(relative(t::LEADING_SNUG));
        if has_hands {
            let day = short.split([',', ' ']).next().unwrap_or_default().to_uppercase();
            return clock
                .p(self.z(PAD))
                .justify_center()
                .child(self.face(&now, format!("{day} {}", now.day()), width.min(height) - PAD * 2.))
                .into_any_element();
        }
        let time = |size: f32| {
            let own = div().font_family(FONT_ROUNDED).font_weight(FontWeight::BOLD).text_size(self.z(size)).line_height(relative(1.));
            own.child(time.clone())
        };
        let date_of = |words: String, size: f32| div().text_size(self.z(size)).text_color(theme.text_subtle).child(words);
        let clock = clock.py(self.z(PAD)).px(self.z(t::UIGAP_DOUBLE));
        if own.size.w > 2 {
            let weekday = div().text_size(self.z((height * 0.19).clamp(t::TEXT_SIZE_2, t::TEXT_SIZE_5))).font_weight(FontWeight::BOLD).child(weekday);
            let day = div().flex().flex_col().items_end().gap(self.z(GAP)).child(weekday).child(date_of(date, (height * 0.15).clamp(TEXT, t::TEXT_SIZE_3)));
            return clock.justify_between().gap(self.z(PAD)).child(time(height * 0.48)).child(day).into_any_element();
        }
        let clock = clock.flex_col().justify_center().gap(self.z(GAP));
        clock.child(time((height * 0.4).min(width * 0.2))).child(date_of(short, (height * 0.14).clamp(TEXT, t::TEXT_SIZE_2))).into_any_element()
    }

    /// A clock with hands, in hundredths of its size.
    fn face(&self, now: &jiff::Zoned, day: String, side: f32) -> Div {
        let theme = self.theme;
        let seconds = f32::from(now.second());
        let minutes = f32::from(now.minute()) + seconds / 60.;
        let hours = f32::from(now.hour() % 12) + minutes / 60.;
        let paint = move |bounds: Bounds<Pixels>, (): (), window: &mut Window, _: &mut App| {
            let part = |own: f32| bounds.size.width * (own / 100.);
            let middle = bounds.center();
            let disc = Bounds::centered_at(middle, size(part(96.6), part(96.6)));
            window.paint_quad(quad(disc, part(48.3), theme.surface, part(0.6), theme.border_subtle, BorderStyle::Solid));
            let line = |turn: f32, from: f32, to: f32, wide: f32, color: Rgba, window: &mut Window| {
                let ends = [from, to].map(|own| on_circle(middle, part(own), turn));
                paint_line(ends, PathBuilder::stroke(part(wide)), color, window);
                if wide > 0.5 {
                    ends.into_iter().for_each(|at| paint_dot(at, part(wide), color, window));
                }
            };
            for tick in 0..60u8 {
                let turn = f32::from(tick) / 60.;
                match tick % 5 {
                    0 => line(turn, 37., 44., 1.6, theme.text, window),
                    _ => line(turn, 40.5, 43.5, 0.5, theme.text_faint, window),
                }
            }
            line(hours / 12., 0., 23., 3.6, theme.text, window);
            line(minutes / 60., 0., 36., 2.4, theme.text, window);
            line(seconds / 60., -8., 39., 0.9, theme.attention, window);
            paint_dot(middle, part(4.), theme.attention, window);
        };
        // Its words are under the hands
        let words = div().absolute().left_0().right_0().top(relative(0.625)).text_center().text_size(self.z(side * 0.07)).line_height(self.z(side * 0.09));
        let words = words.font_weight(FontWeight::BOLD).text_color(theme.text_subtle).child(day);
        div().relative().flex_none().size(self.z(side)).child(canvas(|_, _, _| {}, paint).absolute().inset_0()).child(words)
    }

    pub(super) fn stripes(&self, own: &PaperStripes, at: Place) -> AnyElement {
        let theme = self.theme;
        let color = |name: &String| match serde_json::from_value::<PaperColor>(Value::String(name.clone())) {
            Ok(own) => theme.color(own),
            Err(_) => Rgba::try_from(name.as_str()).unwrap_or(theme.surface_inset),
        };
        let stripes = own.stripes.iter().map(|name| div().flex_1().w_full().bg(color(name)));
        div().id(at.id()).role(Role::Image).aria_label(own.label.clone()).size_full().flex().flex_col().children(stripes).into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use gpui::size;

    use super::{Fit, rows_in};

    #[test]
    fn what_does_not_fit_is_left_out_whole() {
        let fit = |height: f32, caption, meter| Fit::of(size(100., height), height, 100., 2., caption, meter);
        assert_eq!(fit(100., true, true), Fit { size: 20., caption: true, meter: true });
        // The caption goes first, then the figure is a little smaller, and then the meter goes
        assert_eq!(fit(40., true, true), Fit { size: 16., caption: false, meter: true });
        assert_eq!(fit(24., true, true), Fit { size: 13., caption: false, meter: true });
        assert_eq!(fit(20., true, true), Fit { size: 16., caption: false, meter: false });
        assert_eq!(fit(12., true, false), Fit { size: 12., caption: false, meter: false });
        // A long figure is as small as it takes to be whole
        assert_eq!(Fit::of(size(100., 100.), 100., 100., 10., true, false).size, 10.);
    }

    #[test]
    fn rows_are_whole_and_the_others_counted() {
        assert_eq!(rows_in(57., 3, 19.), (3, 0));
        assert_eq!(rows_in(56., 3, 19.), (2, 1));
        assert_eq!((rows_in(10., 3, 19.), rows_in(0., 0, 19.)), ((0, 3), (0, 0)));
    }
}
