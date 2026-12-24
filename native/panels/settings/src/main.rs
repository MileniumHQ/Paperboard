//! Paperboard's settings. Its first page is the computers that act as one.
mod computers;

use std::{collections::HashMap, process::ExitCode, sync::LazyLock};

use paper::{
    ViewMessage,
    lang::Strings,
    panel::{Event, Panel},
    strings,
};

use crate::computers::{Computers, Window};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let mut panel = match Panel::connect().await {
        Ok(panel) => panel,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::FAILURE;
        }
    };
    let mut computers = Computers::default();
    let mut windows: HashMap<u64, Window> = HashMap::new();
    while let Some(event) = panel.next().await {
        match event {
            Event::Opened { view, lang } => windows.entry(view).or_default().lang = lang,
            Event::Closed { view } => drop(windows.remove(&view)),
            Event::Said { view, message } => {
                if let ViewMessage::Act { on, value } = *message
                    && let Some(window) = windows.get_mut(&view)
                {
                    match on.read() {
                        Ok(act) => computers.act(&panel, view, window, act, &value),
                        Err(error) => eprintln!("not something to do here: {error}"),
                    }
                }
            }
            Event::Group(news) => computers.on_news(&panel, &mut windows, news),
            _ => {}
        }
        computers.settle(&panel, &windows);
        for (view, window) in &windows {
            let root = computers.draw(&panel, window);
            panel.show(*view, root);
        }
    }
    ExitCode::SUCCESS
}
