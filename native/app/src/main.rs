use gpui::*;
use gpui_platform::application;
use std::{borrow::Cow, time::Instant};

struct Probe {
    frames: u32,
    since: Instant,
    scroll: UniformListScrollHandle,
    at: usize,
}

impl Render for Probe {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.frames += 1;
        if self.since.elapsed().as_secs() >= 1 {
            eprintln!("{} fps", self.frames);
            self.frames = 0;
            self.since = Instant::now();
        }
        self.at = (self.at + 7) % 99_000;
        if std::env::var("SPIN").is_ok() {
            self.scroll.scroll_to_item(self.at, ScrollStrategy::Top);
            cx.on_next_frame(window, |_, _, cx| cx.notify());
        }
        let weight = |w: f32, text: &'static str| div().font_weight(FontWeight(w)).child(text);
        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(rgb(0x141517))
            .text_color(rgb(0xf5f5f5))
            .font_family("Nunito Sans")
            .text_size(px(16.))
            .p(px(18.))
            .gap(px(12.))
            .child(
                div()
                    .flex()
                    .gap(px(12.))
                    .child(weight(400., "Regular"))
                    .child(weight(500., "Medium"))
                    .child(weight(600., "Semibold"))
                    .child(weight(700., "Bold"))
                    .child(weight(800., "Extrabold")),
            )
            .child(
                div()
                    .flex()
                    .gap(px(12.))
                    .text_size(px(26.))
                    .font_family("Material Symbols Rounded")
                    .text_color(rgb(0x6ea7f9))
                    .child("terminal")
                    .child("content_copy")
                    .child("side_navigation"),
            )
            .child(div().font_family("SUSE Mono").child("pxlkt@atlas:~$ git log --oneline -> ok"))
            .child(
                div().flex().child(
                    div()
                        .id("b")
                        .h(px(40.))
                        .px(px(18.))
                        .flex()
                        .items_center()
                        .rounded(px(12.))
                        .bg(rgb(0x3e89f7))
                        .font_family("Nunito")
                        .font_weight(FontWeight(500.))
                        .hover(|s| s.opacity(0.8))
                        .child("Open Terminal"),
                ),
            )
            .child(
                uniform_list("rows", 100_000, |range, _, _| {
                    range
                        .map(|i| {
                            div()
                                .id(i)
                                .h(px(44.))
                                .px(px(9.))
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .bg(rgb(0x27282b))
                                .border_b_1()
                                .border_color(rgb(0x3a3c40))
                                .child(div().font_family("Material Symbols Rounded").text_size(px(26.)).text_color(rgb(0x6ea7f9)).child("folder"))
                                .child(format!("Row number {i}"))
                        })
                        .collect()
                })
                .track_scroll(&self.scroll)
                .flex_1(),
            )
    }
}

fn main() {
    let start = Instant::now();
    application().run(move |cx: &mut App| {
        let dir = std::env::var("FONTS").unwrap();
        let fonts = std::fs::read_dir(dir).unwrap().map(|f| Cow::Owned(std::fs::read(f.unwrap().path()).unwrap())).collect();
        cx.text_system().add_fonts(fonts).unwrap();
        let bounds = Bounds::centered(None, size(px(1000.), px(700.)), cx);
        cx.open_window(WindowOptions { window_bounds: Some(WindowBounds::Windowed(bounds)), ..Default::default() }, |_, cx| {
            cx.new(|_| Probe { frames: 0, since: Instant::now(), scroll: UniformListScrollHandle::new(), at: 0 })
        })
        .detach();
        eprintln!("window opened after {:?}", start.elapsed());
        cx.activate(true);
    });
}
