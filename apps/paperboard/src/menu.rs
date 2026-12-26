//! What stands in the bar at the top of a Mac's screen.

use crate::shell::Shell;
use gpui::*;
use objc2::MainThreadMarker;
use objc2_app_kit::NSApplication;

actions!(menu, [About, Hide, HideOthers, ShowAll, Quit, Minimize, FullScreen, Close]);

pub fn init(shell: &Entity<Shell>, cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("cmd-h", Hide, None),
        KeyBinding::new("alt-cmd-h", HideOthers, None),
        KeyBinding::new("cmd-q", Quit, None),
        KeyBinding::new("cmd-m", Minimize, None),
        KeyBinding::new("ctrl-cmd-f", FullScreen, None),
        KeyBinding::new("cmd-w", Close, None),
    ]);
    // What it says there comes from Paperboard's Info.plist
    cx.on_action(|_: &About, _| {
        if let Some(main) = MainThreadMarker::new() {
            NSApplication::sharedApplication(main).orderFrontStandardAboutPanel(None);
        }
    });
    cx.on_action(|_: &Hide, cx| cx.hide());
    cx.on_action(|_: &HideOthers, cx| cx.hide_other_apps());
    cx.on_action(|_: &ShowAll, cx| cx.unhide_other_apps());
    let own = shell.clone();
    cx.on_action(move |_: &Quit, cx| Shell::quit(&own, cx));
    let own = shell.clone();
    cx.on_action(move |_: &Minimize, cx| own.update(cx, |shell, cx| shell.in_window(cx, |window, _| window.minimize_window())));
    let own = shell.clone();
    cx.on_action(move |_: &FullScreen, cx| own.update(cx, |shell, cx| shell.in_window(cx, |window, _| window.toggle_fullscreen())));
    let own = shell.clone();
    cx.on_action(move |_: &Close, cx| {
        let shell = own.clone();
        own.update(cx, |own, cx| own.in_window(cx, move |window, cx| shell.update(cx, |shell, cx| shell.close(window, cx))));
    });
    say(shell.read(cx), cx);
}

/// Again whenever the language is another.
pub fn say(shell: &Shell, cx: &App) {
    let edit = paperui::edit_menu(&shell.lang);
    cx.set_menus([
        Menu::new("Paperboard").items([
            MenuItem::action(shell.say("menu.about"), About),
            MenuItem::separator(),
            MenuItem::action(shell.say("menu.hide"), Hide),
            MenuItem::action(shell.say("menu.hideOthers"), HideOthers),
            MenuItem::action(shell.say("menu.showAll"), ShowAll),
            MenuItem::separator(),
            MenuItem::action(shell.say("tray.quit"), Quit),
        ]),
        Menu::new(shell.say("menu.edit")).items(edit),
        Menu::new(shell.say("menu.window")).items([
            MenuItem::action(shell.say("window.minimize"), Minimize),
            MenuItem::action(shell.say("menu.fullScreen"), FullScreen),
            MenuItem::separator(),
            MenuItem::action(shell.say("window.close"), Close),
        ]),
    ]);
}
