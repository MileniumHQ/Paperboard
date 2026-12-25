//! Paperboard's window: Home, and the panel that's open. What a panel shows comes from its own
//! program, through the daemon.
// Without this, Windows opens a console beside the window
#![cfg_attr(windows, windows_subsystem = "windows")]

mod daemon;
mod files;
mod frame;
mod home;
mod problems;
mod shell;
mod startup;
mod tray;
mod update;

use std::env;

use gpui::*;
use shell::Shell;
use tray::Tray;

fn main() {
    // An update is asked for it before it takes the place of this
    if env::args().nth(1).is_some_and(|said| said == "--version") {
        println!("{}", env!("CARGO_PKG_VERSION"));
        return;
    }
    paper::end_on_mistakes();
    match daemon::has_window() {
        Ok(true) => return,
        Ok(false) => {}
        // What's wrong with the daemon is said in the window
        Err(error) => eprintln!("paperboard: whether there's a window isn't known: {error:#}"),
    }
    let app = gpui_platform::application();
    app.on_reopen(|cx| {
        if let Some(shell) = cx.try_global::<Own>().map(|own| own.0.clone()) {
            Shell::show(&shell, cx);
        }
    });
    app.run(move |cx| {
        if let Err(error) = paperui::init(cx) {
            eprintln!("paperboard: its fonts can't be read: {error:#}");
            return cx.quit();
        }
        // The panels go on when the window closes, and so does the icon beside the clock
        cx.set_quit_mode(QuitMode::Explicit);
        shell::init(cx);
        if let Err(error) = files::forget_opened() {
            eprintln!("paperboard: files that were opened before can't be taken away: {error}");
        }
        let shell = cx.new(Shell::new);
        Shell::show(&shell, cx);
        match Tray::new(&shell, cx) {
            Ok(tray) => shell.update(cx, |shell, _| shell.has_tray(tray)),
            Err(error) => eprintln!("paperboard: no icon beside the clock: {error:#}"),
        }
        cx.set_global(Own(shell));
    });
}

struct Own(Entity<Shell>);

impl Global for Own {}
