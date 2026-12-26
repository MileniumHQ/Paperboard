//! Paperboard's window: Home, and the panel that's open. What a panel shows comes from its own
//! program, through the daemon.
// Without this, Windows opens a console beside the window
#![cfg_attr(windows, windows_subsystem = "windows")]

mod daemon;
mod files;
mod frame;
mod home;
#[cfg(target_os = "macos")]
mod menu;
mod problems;
mod shell;
mod startup;
mod tray;
mod update;

use std::{env, time::Duration};

use gpui::*;
use shell::Shell;
use tray::Tray;

/// When the icon beside the clock comes. The window is there by then.
const TRAY: Duration = Duration::from_millis(500);

fn main() {
    // An update is asked for it before it takes the place of this. An AppImage may say something of its own before that
    if env::args().any(|said| said == "--version") {
        println!("{}", env!("CARGO_PKG_VERSION"));
        return;
    }
    #[cfg(target_os = "linux")]
    leave_image();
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
        // It takes a moment, which the window would wait for
        let own = shell.clone();
        cx.spawn(async move |cx| {
            cx.background_executor().timer(TRAY).await;
            cx.update(|cx| match Tray::new(&own, cx) {
                Ok(tray) => own.update(cx, |shell, _| shell.has_tray(tray)),
                Err(error) => eprintln!("paperboard: no icon beside the clock: {error:#}"),
            });
        })
        .detach();
        #[cfg(target_os = "macos")]
        menu::init(&shell, cx);
        cx.set_global(Own(shell));
    });
}

/// An AppImage puts folders of its own in front of these, which are for no program that's started from here, such as a
/// shell, and are gone once this ends.
#[cfg(target_os = "linux")]
fn leave_image() {
    let Some(image) = env::var_os("APPDIR") else { return };
    for name in ["PATH", "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "GSETTINGS_SCHEMA_DIR"] {
        let Some(all) = env::var_os(name) else { continue };
        let others = env::join_paths(env::split_paths(&all).filter(|own| !own.as_os_str().is_empty() && !own.starts_with(&image)));
        // SAFETY: no other thread runs yet
        match others {
            Ok(others) if !others.is_empty() => unsafe { env::set_var(name, others) },
            _ => unsafe { env::remove_var(name) },
        }
    }
}

struct Own(Entity<Shell>);

impl Global for Own {}
