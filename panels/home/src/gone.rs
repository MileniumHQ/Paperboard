//! TODO(remove after v0.6): Home as v0.4 kept it, before all computers had the same one.
use std::{env, fs, path::Path};

use paper::panel::Panel;
use serde_json::Value;

use crate::layout;

/// Theirs when they have none yet.
pub fn bring_old_home(panel: &mut Panel) {
    let Some(home) = env::var_os("PAPERBOARD_DIR").filter(|_| panel.shared().is_empty()) else { return };
    for (kind, file) in [("window", "shell-home-layout.json"), ("phone", "shell-home-phone-layout.json")] {
        let Ok(old) = fs::read(Path::new(&home).join("local").join(file)) else { continue };
        let read = serde_json::from_slice::<Value>(&old).ok().and_then(|old| layout::read(&old, kind == "phone").ok());
        let Some(mut items) = read else {
            eprintln!("{file} can't be read, so it's left as it is");
            continue;
        };
        for item in items.iter_mut().filter(|item| item.computer_id == "local") {
            item.computer_id.clone_from(&panel.own().id);
        }
        panel.share(kind, layout::written(&items));
    }
}
