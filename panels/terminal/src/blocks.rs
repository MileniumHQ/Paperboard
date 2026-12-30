//! What flows and agents can do with this computer's tabs.
use std::{process::Stdio, time::Duration};

use paper::{
    blocks::{Call, Choice, Does, Offer, command, event, field, flag, kind, number, own, text, value, widget},
    everywhere::key,
    problem::Problem,
};
use serde_json::{Value, json};
use tokio::{process::Command, time::timeout};

use crate::{
    ORDER, Terminal, WORDS,
    own::new_id,
    saved::{
        self, How, LONGEST as LONGEST_COMMAND, LONGEST_NAME, Saved,
        widget::{COMMAND, PINNED},
    },
    shell,
    tabs::{Beside, Tab},
    tail,
    words::{Change, Part, State},
};

/// How long a command of its own may take.
const LONGEST: Duration = Duration::from_secs(30);

/// The type of a saved command, whose values are IDs.
const SAVED: &str = "saved-command";

fn choice(saved: &Saved) -> Choice {
    Choice { label: saved.label.clone(), value: json!(saved.id) }
}

pub fn offer(lang: &str, saved: &[Saved]) -> Offer {
    let mut all = Offer::default();
    let about = [text("name").asked(), text("program").asked(), text("folder").asked(), flag("split").asked()];
    all.add("", [kind("tab", "text").about("A terminal tab, and the shell running in it").with(about).listed()]);
    let ended = || [own("tab"), flag("succeeded"), number("exit-code"), text("result")];
    all.add(
        "",
        [
            command("new-tab")
                .about("Opens a terminal tab with a shell of its own, in the folder given or the home folder")
                .with([text("name").maybe(), text("folder").maybe()])
                .gives("tab"),
            command("split-tab")
                .about("Opens a second shell beside the tab's, in the folder the first is in")
                .with([own("tab"), text("direction").one_of(["right", "down"])]),
            command("unsplit-tab").about("Ends the second shell of a split tab").with([own("tab")]),
            command("rename-tab").with([own("tab"), text("name")]),
            command("show-tab").about("Switches the open Terminal windows to the tab, and makes it the Active Tab").with([own("tab")]),
            command("move-tab").about("Moves the tab to a place in the tab bar; 1 is the first").with([own("tab"), number("position").whole().least(1.)]),
            command("close-tab").about("Ends the tab's shell and deletes what it printed").with([own("tab")]),
            command("run-in-tab").about("Types a command into the tab's shell and presses Enter").with([text("command"), own("tab")]).dangerous(),
            command("type-in-tab").about("Sends keystrokes to the tab's shell, without pressing Enter").with([text("text"), own("tab")]).dangerous(),
            value("tabs", "list<tab>").about("The open terminal tabs, in tab-bar order").changes(),
            value("active-tab", "tab").about("This computer's tab last shown in the Terminal panel").changes(),
            value("output", "text").about("The last lines a tab's shell printed").with([number("lines").whole().within(1., 1000.), own("tab")]),
            event("tab-opened").about("Fires when a terminal tab is opened, from the panel or a block").tells([own("tab"), text("name")]),
            event("tab-closed")
                .about("Fires when a terminal tab is closed; the tab is gone, so its Name is given here")
                .with([own("tab").narrows("tab")])
                .tells([own("tab"), text("name")]),
            event("terminal-exit").about("Fires when the shell in a tab exits").with([own("tab").narrows("tab")]).tells(ended()),
            event("command-finished")
                .about("Fires when a command typed into a tab ends; bash, zsh, fish and PowerShell say so, sh and cmd don't")
                .with([own("tab").narrows("tab")])
                .tells(ended())
                .tells([text("command").about("The command line as typed; empty when the shell didn't keep it")]),
        ],
    );
    all.add(
        "",
        [command("run-shell-command")
            .about("Runs a command in a shell of its own, waits for it, and gives back its standard output; fails if it exits with an error")
            .with([text("command")])
            .gives("text")
            .dangerous()],
    );
    let about = [text("name").asked(), text("command").asked(), flag("running").asked(), text("last-result").asked(), number("last-exit-code").asked().maybe()];
    all.add("", [kind(SAVED, "text").about("A command saved in the Terminal panel").with(about).listed()]);
    let which = || field("command", SAVED);
    all.add(
        "",
        [
            command("save-command")
                .about("Saves a command to run later from the panel or Home")
                .with([text("command").longest(LONGEST_COMMAND), text("name").maybe().longest(LONGEST_NAME)])
                .gives(SAVED),
            command("remove-saved-command").with([which()]),
            command("run-saved-command")
                .about("Starts a saved command without waiting for it; When a Saved Command Finishes says how it ended")
                .with([which()])
                .dangerous(),
            command("stop-saved-command").about("Stops a saved command that is running, and waits for it to end").with([which()]),
            value("saved-commands", "list<saved-command>").about("The commands saved in the Terminal panel").changes(),
            event("saved-command-finished")
                .about("Fires when a run of a saved command ends: it exited, timed out or failed")
                .with([which().narrows("command")])
                .tells([
                    which(),
                    flag("succeeded").about("It exited with code 0"),
                    number("exit-code").about("None when it was stopped, timed out or failed to start").maybe(),
                    text("result").about("How it ended: Exit 0, Stopped, Timed out, or why it failed"),
                ]),
        ],
    );
    all.widgets.push(widget(PINNED, &[(2, 1)]).asks(COMMAND, saved.iter().map(choice)));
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
        if call.id == "stop-saved-command" {
            return match self.saved(call.inputs.text("command")) {
                Ok(saved) => self.own.runs.stop(&saved, &call.lang, call.reply),
                Err(why) => call.reply.fail(why.say(&call.lang)),
            };
        }
        let is_saved = call.id == "save-command" || call.id.contains(SAVED);
        let answer = if is_saved { self.answered_saved(&call).map_err(|why| why.say(&call.lang)) } else { self.answered(&call) };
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

    fn saved(&self, id: &str) -> Result<Saved, Problem> {
        saved::list(&self.panel).into_iter().find(|own| own.id == id).ok_or_else(|| Problem::new(&WORDS, "notFound").with("id", id))
    }

    fn answered_saved(&mut self, call: &Call) -> Result<Value, Problem> {
        let id = call.inputs.text("command");
        match (&call.does, call.id.as_str()) {
            (Does::Values, _) => Ok(saved::list(&self.panel).iter().map(|own| json!(choice(own))).collect()),
            (Does::Field(field, id), _) => {
                let saved = self.saved(id.as_str().unwrap_or_default())?;
                let run = self.own.runs.of(&saved.id);
                Ok(match field.as_str() {
                    "name" => json!(saved.label),
                    "command" => json!(saved.command),
                    "running" => json!(run.is_some_and(|run| run.state == How::Running)),
                    "last-result" => json!(run.map_or_else(|| "Not run yet".into(), |run| run.result())),
                    _ => json!(run.and_then(|run| run.exit_code)),
                })
            }
            (_, "saved-commands") => Ok(saved::list(&self.panel).iter().map(|own| json!(own.id)).collect()),
            (_, "save-command") => saved::keep(&mut self.panel, call.inputs.text("name"), id, &call.lang).map(Value::from),
            (_, "remove-saved-command") => {
                self.saved(id)?;
                saved::forget(&mut self.panel, id);
                Ok(Value::Null)
            }
            _ => self.saved(id).and_then(|saved| self.own.runs.start(&saved)).map(|()| Value::Null),
        }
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
    let mut command = Command::from(shell::one_shot(&line));
    command.stdin(Stdio::null()).kill_on_drop(true);
    let late = || WORDS.get(&lang, "blocks.errors.timedOut", &[("seconds", &LONGEST.as_secs())]);
    let done = timeout(LONGEST, command.output()).await.map_err(|_| late())?.map_err(|error| error.to_string())?;
    if done.status.success() {
        return Ok(json!(String::from_utf8_lossy(&done.stdout)));
    }
    let said = if done.stderr.is_empty() { &done.stdout } else { &done.stderr };
    let tail = tail(&String::from_utf8_lossy(said));
    let code = done.status.code().map_or("?".into(), |code| code.to_string());
    Err(WORDS.get(&lang, "blocks.errors.failed", &[("code", &code), ("output", &tail)]).trim_end().into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn they_are_whole() {
        assert_eq!(offer("en", &[]).mistakes(), Vec::<String>::new());
    }
}
