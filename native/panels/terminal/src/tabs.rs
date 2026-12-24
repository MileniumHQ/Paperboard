//! The tabs, as `tabs.json` keeps them.
use std::{io, path::Path};

use paper::store;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Session {
    pub id: String,
    /// The shell it starts with, when it isn't the computer's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<String>,
    /// The folder it was last in, where its next shell starts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Beside {
    Right,
    Down,
}

/// A second shell in the same tab.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Split {
    pub direction: Beside,
    pub session: Session,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Tab {
    #[serde(flatten)]
    pub first: Session,
    pub label: String,
    /// Its label was chosen. One that wasn't named goes by the program in it. Versions before
    /// v0.5 didn't say.
    #[serde(default)]
    pub named: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub split: Option<Split>,
}

impl Tab {
    pub fn id(&self) -> &str {
        &self.first.id
    }

    pub fn sessions(&self) -> impl Iterator<Item = &Session> {
        [Some(&self.first), self.split.as_ref().map(|split| &split.session)].into_iter().flatten()
    }

    fn session_mut(&mut self, id: &str) -> Option<&mut Session> {
        [Some(&mut self.first), self.split.as_mut().map(|split| &mut split.session)].into_iter().flatten().find(|session| session.id == id)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Layout {
    #[default]
    Horizontal,
    Vertical,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tabs {
    #[serde(rename = "tabs")]
    pub list: Vec<Tab>,
    /// The one last looked at, which a new window opens on.
    pub active_tab_id: String,
    pub layout: Layout,
}

impl Tabs {
    /// A tab that can't be read is left out. A file that can't be is an error.
    pub fn load(file: &Path) -> io::Result<Self> {
        let Some(saved) = store::load::<Value>(file)? else { return Ok(Self::default()) };
        let field = |name| saved.get(name).cloned().unwrap_or_default();
        let read = |tab| {
            let mut tab: Tab = serde_json::from_value(tab).ok().filter(|tab: &Tab| !tab.id().is_empty())?;
            tab.named.get_or_insert(!tab.label.strip_prefix("Tab ").is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit())));
            Some(tab)
        };
        Ok(Self {
            list: field("tabs").as_array().into_iter().flatten().cloned().filter_map(read).collect(),
            active_tab_id: field("activeTabId").as_str().unwrap_or_default().into(),
            layout: serde_json::from_value(field("layout")).unwrap_or_default(),
        })
    }

    pub fn get(&self, id: &str) -> Option<&Tab> {
        self.list.iter().find(|tab| tab.id() == id)
    }

    pub fn get_mut(&mut self, id: &str) -> Option<&mut Tab> {
        self.list.iter_mut().find(|tab| tab.id() == id)
    }

    /// The tab a session is in.
    pub fn of(&self, session: &str) -> Option<&Tab> {
        self.list.iter().find(|tab| tab.sessions().any(|own| own.id == session))
    }

    pub fn session_mut(&mut self, id: &str) -> Option<&mut Session> {
        self.list.iter_mut().find_map(|tab| tab.session_mut(id))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn tabs_from_v0_5_are_read_and_an_unreadable_file_is_not_an_empty_one() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("tabs.json");
        assert_eq!(Tabs::load(&file).unwrap(), Tabs::default());
        fs::write(
            &file,
            r#"{"tabs":[{"id":"tab1","label":"Tab 1","cwd":"/home/me"}, {"label":"no id"},
                {"id":"tab_2","label":"Server","shell":"/bin/zsh","split":{"direction":"down","session":{"id":"pane_1"}}}],
                "activeTabId":"tab_2","layout":"sideways"}"#,
        )
        .unwrap();
        let tabs = Tabs::load(&file).unwrap();
        assert_eq!(tabs.list.iter().map(|tab| (tab.id(), tab.named)).collect::<Vec<_>>(), [("tab1", Some(false)), ("tab_2", Some(true))]);
        assert_eq!(tabs.of("pane_1").map(Tab::id), Some("tab_2"));
        store::save(&file, &tabs).unwrap();
        assert_eq!(Tabs::load(&file).unwrap(), tabs);
        fs::write(&file, "{").unwrap();
        assert!(Tabs::load(&file).is_err());
    }
}
