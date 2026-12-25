//! What stands in the bar at the top of a Mac's screen.

use crate::shell::Shell;
use gpui::*;
use objc2::MainThreadMarker;
use objc2_app_kit::NSApplication;

actions!(menu, [About, Quit]);

pub fn init(shell: &Entity<Shell>, cx: &mut App) {
    cx.bind_keys([KeyBinding::new("cmd-q", Quit, None)]);
    // What it says there comes from Paperboard's Info.plist
    cx.on_action(|_: &About, _| {
        if let Some(main) = MainThreadMarker::new() {
            NSApplication::sharedApplication(main).orderFrontStandardAboutPanel(None);
        }
    });
    let own = shell.clone();
    cx.on_action(move |_: &Quit, cx| Shell::quit(&own, cx));
    say(shell.read(cx), cx);
}

/// Again whenever the language is another.
pub fn say(shell: &Shell, cx: &App) {
    let edit = paperui::copy_and_paste(&shell.lang);
    cx.set_menus([
        Menu::new("Paperboard").items([
            MenuItem::action(shell.say("menu.about"), About),
            MenuItem::separator(),
            MenuItem::action(shell.say("tray.quit"), Quit),
        ]),
        Menu::new(shell.say("menu.edit")).items(edit),
    ]);
}
