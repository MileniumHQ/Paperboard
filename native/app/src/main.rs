//! Paperboard's window: Home, and the panel that's open. What a panel shows comes from its own
//! program, through the daemon.
// Without this, Windows opens a console beside the window
#![cfg_attr(windows, windows_subsystem = "windows")]

mod daemon;
mod files;
mod shell;

use gpui::*;
use paper::place;

fn main() {
    paper::end_on_mistakes();
    let Some(home) = place::home() else {
        eprintln!("paperboard: neither PAPERBOARD_DIR nor a home folder is set");
        std::process::exit(1);
    };
    gpui_platform::application().run(move |cx| {
        if let Err(error) = paperui::init(cx) {
            eprintln!("paperboard: its fonts can't be read: {error:#}");
            return cx.quit();
        }
        shell::init(cx);
        if let Err(error) = files::forget_opened() {
            eprintln!("paperboard: files that were opened before can't be taken away: {error}");
        }
        let options = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(Bounds::centered(None, size(px(1200.), px(800.)), cx))),
            titlebar: Some(TitlebarOptions { title: Some("Paperboard".into()), ..Default::default() }),
            window_min_size: Some(size(px(360.), px(360.))),
            app_id: Some("dev.paperboard.app".into()),
            ..Default::default()
        };
        let opened = cx.open_window(options, |window, cx| cx.new(|cx| shell::Shell::new(home, window, cx)));
        cx.spawn(async move |cx| {
            if let Err(error) = opened.await {
                eprintln!("paperboard: no window opened: {error:#}");
                cx.update(|cx| cx.quit());
            }
        })
        .detach();
        cx.activate(true);
    });
}
