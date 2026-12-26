//! What Steam has for a server, while someone looks at that.
use super::*;
use crate::{games::steam::Steam, words::Seen};

#[derive(Default)]
pub struct Latest {
    asking: bool,
    /// Its answer isn't what's known by then.
    again: bool,
    newest: Option<Result<Newest, String>>,
}

impl Latest {
    pub fn stale(&mut self) {
        (self.again, self.newest) = (self.asking, None);
    }

    pub fn is_known(&self) -> bool {
        self.newest.is_some()
    }

    pub fn seen(&self) -> Seen {
        Seen::Steam { asking: self.asking, newest: self.newest.clone() }
    }
}

impl Server {
    /// Someone looks at it, in this language.
    pub fn watch_steam(&mut self, panel: &Panel, lang: Option<&str>) {
        let Some(app) = self.runs().and_then(|runs| runs.steam()) else { return };
        let Some(lang) = lang else {
            // Whoever looks next wants to know how it is then
            return self.steam.newest = None;
        };
        // Only one thing is asked of Steam at a time
        if self.steam.asking || self.steam.is_known() || self.is_busy() {
            return;
        }
        (self.steam.asking, self.known.news) = (true, true);
        let (packages, lang) = (panel.packages(), lang.to_string());
        self.hear_of(async move { What::Steam(async { Steam::get(&packages, &lang).await?.newest(app).await }.await) });
    }

    pub(super) fn newest_on_steam(&mut self, went: Result<Newest>) {
        let again = std::mem::take(&mut self.steam.again);
        let newest = went.map_err(|error| explain(&error, &self.lang));
        (self.steam.asking, self.steam.newest) = (false, (!again).then_some(newest));
        self.known.news = true;
    }
}
