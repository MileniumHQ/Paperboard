//! The icon beside the system's clock, which brings the window back.
use std::sync::Arc;

use anyhow::{Context as _, Result};
use gpui::*;
use tray_icon::{
    Icon, MouseButton as Button, TrayIcon, TrayIconBuilder, TrayIconEvent,
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem},
};

use crate::shell::Shell;

pub struct Tray {
    icon: TrayIcon,
    /// Open, Open in Browser, how much runs, and Quit.
    items: [MenuItem; 4],
}

impl Tray {
    pub fn new(shell: &Entity<Shell>, cx: &mut App) -> Result<Self> {
        let items = [true, true, false, true].map(|on| MenuItem::new("", on, None));
        let [open, browse, running, quit] = &items;
        let menu = Menu::new();
        menu.append_items(&[open, browse, &PredefinedMenuItem::separator(), running, &PredefinedMenuItem::separator(), quit]).context("its menu")?;
        let picture = if cfg!(target_os = "macos") { include_bytes!("../assets/tray.png").as_slice() } else { include_bytes!("../assets/icon.png") };
        let picture = image::load_from_memory(picture)?;
        let picture = if cfg!(target_os = "macos") { picture } else { picture.resize(64, 64, image::imageops::FilterType::Lanczos3) }.into_rgba8();
        let (width, height) = picture.dimensions();
        let picture = Icon::from_rgba(picture.into_raw(), width, height)?;
        let own = TrayIconBuilder::new();
        // A Mac draws it in the color of its bar
        #[cfg(target_os = "macos")]
        let own = own.with_icon_templated(picture);
        #[cfg(not(target_os = "macos"))]
        let own = own.with_icon(picture);
        let icon = own
            .with_id("dev.paperboard.app")
            // A Mac would write it beside the picture
            .with_title(if cfg!(target_os = "macos") { "" } else { "Paperboard" })
            .with_menu(Box::new(menu))
            // Elsewhere a press opens the window
            .with_menu_on_left_click(cfg!(target_os = "macos"))
            .build()?;
        let (tell, mut told) = tokio::sync::mpsc::unbounded_channel();
        let ids = items.each_ref().map(|item| item.id().clone());
        let pressed = tell.clone();
        TrayIconEvent::set_event_handler(Some(move |event| {
            if matches!(event, TrayIconEvent::Click { button: Button::Left, button_state: tray_icon::MouseButtonState::Up, .. }) && !cfg!(target_os = "macos") {
                // quiet: it's quitting
                let _ = pressed.send(0);
            }
        }));
        MenuEvent::set_event_handler(Some(Arc::new(move |event: MenuEvent| {
            if let Some(at) = ids.iter().position(|id| *id == event.id) {
                // quiet: it's quitting
                let _ = tell.send(at);
            }
        })));
        let shell = shell.clone();
        cx.spawn(async move |cx| {
            while let Some(at) = told.recv().await {
                cx.update(|cx| match at {
                    0 => Shell::show(&shell, cx),
                    1 => shell.read(cx).browse(),
                    _ => Shell::quit(&shell, cx),
                });
            }
        })
        .detach();
        Ok(Self { icon, items })
    }

    /// Its words, in the order of its items. The third is also what's read when the pointer rests on it.
    pub fn say(&self, words: [String; 4]) {
        // quiet: where it can't be read there, the menu says it
        let _ = self.icon.set_tooltip(Some(&words[2]));
        for (item, words) in self.items.iter().zip(words) {
            item.set_text(words);
        }
    }
}
