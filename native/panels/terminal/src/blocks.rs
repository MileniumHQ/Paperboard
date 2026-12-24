//! What flows and agents can do with this computer's tabs.
use std::{process::Stdio, time::Duration};

use paper::{
    blocks::{Call, Choice, Does, Offer, command, event, flag, kind, number, own, text, value},
    everywhere::key,
};
use serde_json::{Value, json};
use tokio::{process::Command, time::timeout};

use crate::{
    ORDER, Terminal, WORDS,
    own::new_id,
    tabs::{Beside, Tab},
    words::{Change, Part, State},
};

/// How long a command of its own may take, and how much of what it said when it failed is shown.
const LONGEST: Duration = Duration::from_secs(30);
const TAIL: usize = 1000;

pub fn offer(lang: &str) -> Offer {
    let mut all = Offer::default();
    let about = [text("name").asked(), text("program").asked(), text("folder").asked(), flag("split").asked()];
    all.add("", "", "", [kind("tab", "text").icon("terminal").with(about).listed()]);
    let ended = || [own("tab"), flag("succeeded"), number("exit-code"), text("result")];
    all.add(
        "tabs",
        "tab",
        "",
        [
            command("new-tab").icon("add").with([text("name").maybe(), text("folder").maybe()]).gives("tab"),
            command("split-tab").icon("vertical_split").with([own("tab"), text("direction").one_of(["right", "down"])]),
            command("unsplit-tab").icon("close_fullscreen").with([own("tab")]),
            command("rename-tab").icon("edit").with([own("tab"), text("name")]),
            command("show-tab").icon("visibility").with([own("tab")]),
            command("move-tab").icon("swap_horiz").with([own("tab"), number("position").whole().least(1.)]),
            command("close-tab").icon("close").with([own("tab")]),
            command("run-in-tab").icon("keyboard_return").with([text("command"), own("tab")]).dangerous(),
            command("type-in-tab").icon("keyboard").with([text("text"), own("tab")]),
            value("tabs", "list<tab>").icon("tab").changes(),
            value("active-tab", "tab").icon("tab").changes(),
            value("output", "text").icon("article").with([number("lines").whole().within(1., 1000.), own("tab")]),
            event("tab-opened").icon("add").tells([own("tab"), text("name")]),
            event("tab-closed").icon("close").with([own("tab").narrows("tab")]).tells([own("tab"), text("name")]),
            event("terminal-exit").icon("logout").with([own("tab").narrows("tab")]).tells(ended()),
            event("command-finished").icon("keyboard_return").with([own("tab").narrows("tab")]).tells(ended()).tells([text("command")]),
        ],
    );
    all.add("shell", "terminal", "", [command("run-shell-command").icon("terminal").with([text("command")]).gives("text").dangerous()]);
    all.say(lang, &WORDS)
}

fn say(lang: &str, key: &str, count: usize) -> String {
    WORDS.get(lang, &format!("blocks.errors.{key}"), &[("count", &count)])
}

impl Terminal {
    pub fn answer(&mut self, call: Call) {
        if call.id == "run-shell-command" {
            return call.reply.with(run_in_shell(call.inputs.text("command").into(), call.lang));
        }
        let answer = self.answered(&call);
        // How it is now is said first
        self.settle();
        call.reply.answer(answer);
    }

    /// This computer's tabs, in the order that all are in.
    fn own_tabs(&self) -> Vec<&Tab> {
        let order = self.order();
        let own = &self.all.computers()[0].info.id;
        let ids: Vec<String> = self.placed(&order).iter().filter(|tab| tab.computer.info.id == *own).map(|tab| tab.tab.id().into()).collect();
        ids.iter().filter_map(|id| self.own.tabs.get(id)).collect()
    }

    fn answered(&mut self, call: &Call) -> Result<Value, String> {
        let gone = || say(&call.lang, "noTab", 0);
        let id = match &call.does {
            Does::Field(_, id) => id.as_str().unwrap_or_default(),
            _ => call.inputs.text("tab"),
        };
        let tab = self.own.tabs.get(id).cloned().ok_or_else(gone);
        let mine = key(&self.all.computers()[0].info.id, id);
        let change = match (&call.does, call.id.as_str()) {
            (Does::Values, _) => return Ok(self.own_tabs().iter().map(|tab| json!(Choice { label: tab.label.clone(), value: json!(tab.id()) })).collect()),
            (Does::Field(field, _), _) => {
                let tab = tab?;
                let live = self.own.session(tab.id());
                return Ok(match field.as_str() {
                    "name" => json!(tab.label),
                    "program" => json!(live.map_or("", |live| &live.live.program)),
                    "folder" => json!(tab.first.cwd.unwrap_or_default()),
                    _ => json!(tab.split.is_some()),
                });
            }
            (_, "tabs") => return Ok(self.own_tabs().iter().map(|tab| tab.id()).collect()),
            (_, "active-tab") => {
                let last = self.own.tabs.get(&self.own.tabs.active_tab_id).or(self.own_tabs().first().copied());
                return last.map(|tab| json!(tab.id())).ok_or_else(gone);
            }
            (_, "output") => {
                let lines = call.inputs.number("lines").unwrap_or_default() as usize;
                return Ok(json!(self.own.session(tab?.id()).map(|live| live.printed_last(lines)).unwrap_or_default()));
            }
            (_, "new-tab") => {
                let folder = Some(call.inputs.text("folder").to_string()).filter(|folder| !folder.is_empty());
                let id = new_id("tab").map_err(|error| error.to_string())?;
                let label = WORDS.get(&call.lang, "tabs.defaultName", &[("number", &(self.own.tabs.list.len() + 1))]);
                self.apply(Change::Open { id: id.clone(), label, shell: None, beside: None, folder }).map_err(|error| format!("{error:#}"))?;
                self.own.write(&self.panel, &id, "");
                let name = call.inputs.text("name").trim();
                if !name.is_empty() {
                    self.apply(Change::Rename { tab: id.clone(), name: name.into() }).map_err(|error| format!("{error:#}"))?;
                }
                return Ok(json!(id));
            }
            (_, "show-tab") => {
                tab?;
                for view in self.windows.keys().copied().collect::<Vec<_>>() {
                    self.show_tab(view, &mine);
                }
                self.remember(mine);
                return Ok(Value::Null);
            }
            (_, "move-tab") => {
                tab?;
                let mut keys: Vec<String> = self.placed(&self.order()).into_iter().map(|tab| tab.key).collect();
                let place = call.inputs.number("position").unwrap_or_default() as usize;
                if place > keys.len() {
                    return Err(say(&call.lang, "position", keys.len()));
                }
                keys.retain(|key| *key != mine);
                keys.insert(place - 1, mine);
                self.panel.share(ORDER, json!(keys));
                return Ok(Value::Null);
            }
            (_, typed @ ("run-in-tab" | "type-in-tab")) => {
                let text = if typed == "run-in-tab" { format!("{}\r", call.inputs.text("command")) } else { call.inputs.text("text").into() };
                self.own.write(&self.panel, tab?.id(), &text);
                return Ok(Value::Null);
            }
            (_, "split-tab") => {
                let direction = if call.inputs.text("direction") == "down" { Beside::Down } else { Beside::Right };
                let id = new_id("pane").map_err(|error| error.to_string())?;
                Change::Split { tab: tab?.id().into(), id, direction }
            }
            (_, "unsplit-tab") if tab.as_ref().is_ok_and(|tab| tab.split.is_none()) => return Err(say(&call.lang, "notSplit", 0)),
            (_, "unsplit-tab") => Change::Close { tab: tab?.id().into(), part: Part::Second },
            (_, "rename-tab") => Change::Rename { tab: tab?.id().into(), name: call.inputs.text("name").trim().into() },
            _ => Change::Close { tab: tab?.id().into(), part: Part::Tab },
        };
        self.apply(change).map(|()| Value::Null).map_err(|error| format!("{error:#}"))
    }

    /// This computer's tabs were like this.
    pub fn note_tabs(&self, was: &State) {
        let now = &self.own.tabs.list;
        let new = now.iter().filter(|tab| was.tabs.iter().all(|other| other.id() != tab.id())).map(|tab| ("tab-opened", tab));
        let gone = was.tabs.iter().filter(|tab| now.iter().all(|other| other.id() != tab.id())).map(|tab| ("tab-closed", tab));
        let mut changed = false;
        for (event, tab) in new.chain(gone) {
            self.blocks.happened("", event, &json!({ "tab": tab.id(), "name": tab.label }));
            changed = true;
        }
        if changed {
            self.blocks.changed("", "tabs");
        }
    }
}

/// What a command prints, in a shell of its own.
async fn run_in_shell(line: String, lang: String) -> Result<Value, String> {
    let mut command = if cfg!(windows) { Command::new("cmd.exe") } else { Command::new("sh") };
    command.args(if cfg!(windows) { &["/d", "/s", "/c"][..] } else { &["-c"] }).arg(line).stdin(Stdio::null()).kill_on_drop(true);
    if let Some(home) = std::env::home_dir() {
        command.current_dir(home);
    }
    let late = || WORDS.get(&lang, "blocks.errors.timedOut", &[("seconds", &LONGEST.as_secs())]);
    let done = timeout(LONGEST, command.output()).await.map_err(|_| late())?.map_err(|error| error.to_string())?;
    if done.status.success() {
        return Ok(json!(String::from_utf8_lossy(&done.stdout)));
    }
    let said = if done.stderr.is_empty() { &done.stdout } else { &done.stderr };
    let said = String::from_utf8_lossy(said);
    let tail: String = said.trim_end().chars().rev().take(TAIL).collect::<Vec<_>>().into_iter().rev().collect();
    let code = done.status.code().map_or("?".into(), |code| code.to_string());
    Err(WORDS.get(&lang, "blocks.errors.failed", &[("code", &code), ("output", &tail)]).trim_end().into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn they_are_whole_and_have_words() {
        for lang in ["en", "es", "fr"] {
            assert_eq!(offer(lang).mistakes(), Vec::<String>::new());
        }
    }
}
