//! What agents and scripts can do with this computer's tabs.
use std::{process::Stdio, time::Duration};

use paper::{
    blocks::{Call, Choice, Offer, command, event, field, flag, kind, number, own, text, value, widget},
    problem::Problem,
};
use serde_json::{Value, json};
use tokio::{process::Command, time::timeout};

use crate::{
    Terminal, WORDS,
    own::new_id,
    saved::{
        self, How, LONGEST as LONGEST_COMMAND, LONGEST_NAME, Saved,
        widget::{COMMAND, PINNED},
    },
    shell,
    tabs::Tab,
    tail,
    words::{Change, Part, State},
};

/// How long a command of its own may take.
const LONGEST: Duration = Duration::from_secs(30);

/// The type of a saved command.
const SAVED: &str = "saved-command";

pub fn offer(lang: &str, tabs: &[Tab], saved: &[Saved]) -> Offer {
    let tab = [
        text("id"),
        text("name"),
        text("program").about("What runs in front of its shell, such as vim, or the shell itself. Empty while no shell runs"),
        text("folder").about("Where its shell is. Empty until that has said"),
        flag("active").about("The one last looked at in the panel"),
    ];
    let ended = || {
        [
            own("tab"),
            flag("succeeded").about("It ended with code 0"),
            number("exit-code").about("Nothing when it ended without one, as when it crashed").maybe(),
            text("result").about("How it ended, such as Exit 1"),
        ]
    };
    let command_of = || field("command", SAVED);
    let about = [
        text("id"),
        text("name"),
        text("command"),
        flag("running"),
        text("last-result").about("Running, Exit 0, Stopped, Timed out, why it failed, or Not run yet"),
        number("last-exit-code").maybe(),
    ];
    let choice = |own: &Saved| Choice::new(&own.label, own.id.clone());
    let blocks = [
        kind("tab", "text").with(tab).among(tabs.iter().map(|own| Choice::new(&own.label, own.id()))),
        command("new-tab")
            .about("Opens a tab with a shell of its own, in this folder or the home folder")
            .with([text("name").maybe(), text("folder").maybe()])
            .gives("tab"),
        command("rename-tab").with([own("tab"), text("name")]),
        command("close-tab").about("Ends its shell and deletes what it printed").with([own("tab")]),
        command("run-in-tab")
            .about("Types a command into its shell and presses Enter. Read output for what it prints")
            .with([own("tab"), text("command")])
            .dangerous(),
        command("type-in-tab").about("Sends keystrokes to its shell, without pressing Enter").with([own("tab"), text("text")]).dangerous(),
        value("tabs", "list<tab>").about("The open terminal tabs, in the order of the tab bar").changes(),
        value("output", "text").about("The last lines a tab printed").with([own("tab"), number("lines").whole().within(1., 1000.).default(100)]),
        event("tab-opened").tells([own("tab"), text("name")]),
        event("tab-closed").tells([own("tab"), text("name")]),
        event("terminal-exit").about("The shell in a tab ended").tells(ended()),
        event("command-finished")
            .about("A command typed into a tab ended. bash, zsh, fish and PowerShell say so, sh and cmd don't")
            .tells(ended())
            .tells([text("command").about("As it was typed. Empty when the shell didn't keep it")]),
        command("run-shell-command")
            .about("Runs a command in a shell of its own, waits up to 30 seconds for it, and gives what it printed. Fails if it ends with an error")
            .with([text("command")])
            .gives("text")
            .dangerous(),
        kind(SAVED, "text").about("A command saved in the panel").with(about).among(saved.iter().map(choice)),
        command("save-command")
            .about("Saves a command to run later from the panel or Home")
            .with([text("command").longest(LONGEST_COMMAND), text("name").maybe().longest(LONGEST_NAME)])
            .gives(SAVED),
        command("remove-saved-command").with([command_of()]),
        command("run-saved-command").about("Starts it without waiting for its end, which saved-command-finished tells").with([command_of()]).dangerous(),
        command("stop-saved-command").about("Waits until it has ended").with([command_of()]),
        value("saved-commands", "list<saved-command>").changes(),
        event("saved-command-finished").tells([
            command_of(),
            flag("succeeded").about("It ended with code 0"),
            number("exit-code").maybe(),
            text("result").about("Exit 0, Stopped, Timed out, or why it failed"),
        ]),
    ];
    let widgets = vec![widget(PINNED, &[(2, 1)]).asks(COMMAND, saved.iter().map(choice))];
    Offer { blocks: blocks.into(), widgets, ..Default::default() }.say(lang, &WORDS)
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

    fn tab_value(&self, tab: &Tab) -> Value {
        json!({
            "id": tab.id(),
            "name": tab.label,
            "program": self.own.session(tab.id()).map_or("", |live| &live.live.program),
            "folder": tab.first.cwd.as_deref().unwrap_or_default(),
            "active": tab.id() == self.own.tabs.active_tab_id,
        })
    }

    fn saved_value(&self, saved: &Saved) -> Value {
        let run = self.own.runs.of(&saved.id);
        json!({
            "id": saved.id,
            "name": saved.label,
            "command": saved.command,
            "running": run.as_ref().is_some_and(|run| run.state == How::Running),
            "last-result": run.as_ref().map_or_else(|| "Not run yet".into(), |run| run.result()),
            "last-exit-code": run.and_then(|run| run.exit_code),
        })
    }

    fn saved(&self, id: &str) -> Result<Saved, Problem> {
        saved::list(&self.panel).into_iter().find(|own| own.id == id).ok_or_else(|| Problem::new(&WORDS, "notFound").with("id", id))
    }

    fn answered_saved(&mut self, call: &Call) -> Result<Value, Problem> {
        let id = call.inputs.text("command");
        match call.id.as_str() {
            "saved-commands" => Ok(saved::list(&self.panel).iter().map(|own| self.saved_value(own)).collect()),
            "save-command" => saved::keep(&mut self.panel, call.inputs.text("name"), id, &call.lang).map(Value::from),
            "remove-saved-command" => {
                saved::forget(&mut self.panel, id);
                Ok(Value::Null)
            }
            _ => self.saved(id).and_then(|saved| self.own.runs.start(&saved)).map(|()| Value::Null),
        }
    }

    fn answered(&mut self, call: &Call) -> Result<Value, String> {
        let tab = call.inputs.text("tab").to_string();
        let change = match call.id.as_str() {
            "tabs" => return Ok(self.own_tabs().into_iter().map(|tab| self.tab_value(tab)).collect()),
            "output" => {
                let lines = call.inputs.number("lines").unwrap_or_default() as usize;
                return Ok(json!(self.own.session(&tab).map(|live| live.printed_last(lines)).unwrap_or_default()));
            }
            "new-tab" => {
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
            typed @ ("run-in-tab" | "type-in-tab") => {
                let text = if typed == "run-in-tab" { format!("{}\r", call.inputs.text("command")) } else { call.inputs.text("text").into() };
                self.own.write(&self.panel, &tab, &text);
                return Ok(Value::Null);
            }
            "rename-tab" => Change::Rename { tab, name: call.inputs.text("name").trim().into() },
            _ => Change::Close { tab, part: Part::Tab },
        };
        self.apply(change).map(|()| Value::Null).map_err(|error| format!("{error:#}"))
    }

    /// This computer's tabs were like this.
    pub fn note_tabs(&self, was: &State) {
        let now = &self.own.tabs.list;
        let new = now.iter().filter(|tab| was.tabs.iter().all(|other| other.id() != tab.id())).map(|tab| ("tab-opened", tab));
        let gone = was.tabs.iter().filter(|tab| now.iter().all(|other| other.id() != tab.id())).map(|tab| ("tab-closed", tab));
        for (event, tab) in new.chain(gone) {
            self.blocks.happened("", event, &json!({ "tab": tab.id(), "name": tab.label }));
        }
        let names = |tabs: &[Tab]| tabs.iter().map(|tab| (tab.id().to_string(), tab.label.clone())).collect::<Vec<_>>();
        if names(&was.tabs) != names(now) {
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
        assert_eq!(offer("en", &[], &[]).mistakes(), Vec::<String>::new());
    }
}
