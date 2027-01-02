//! Paperboard's own blocks: what this computer is and how busy, the others, its panels, and what went
//! wrong in them.
use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    sync::LazyLock,
    time::{SystemTime, UNIX_EPOCH},
};

use paper::{
    ComputerInfo, PanelInfo, Report, SETTINGS, Words,
    blocks::{Blocks, Choice, Inputs, Offer, Reply, Said, command, event, field, flag, kind, number, own, text, value},
    is_own, is_under,
    lang::{Strings, in_words},
    strings,
};
use serde_json::{Value, json};
use sysinfo::System;

use crate::{keep, library, meter::Meter, own_panels, packages};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// How many problems of one panel are kept.
const MOST: usize = 20;

/// What went wrong with having a panel here is one problem of it.
const LIBRARY: &str = "library";

#[derive(Default)]
pub struct OwnBlocks {
    blocks: Blocks,
    /// What went wrong, by panel, the oldest first. A panel that starts again says what's still so.
    problems: BTreeMap<String, Vec<Problem>>,
    meter: Meter,
}

struct Problem {
    key: String,
    report: Report,
    /// In milliseconds since 1970.
    at: u64,
}

impl OwnBlocks {
    pub fn ended(&mut self, said: Said) {
        self.blocks.hear(said, |_| Offer::default());
    }

    /// A panel says that something went wrong, or isn't wrong anymore.
    pub fn report(&mut self, panel: &str, key: &str, report: Option<Report>) {
        let own = self.problems.entry(panel.into()).or_default();
        let before = own.len();
        let is_new = report.is_some();
        match report {
            Some(report) => {
                own.retain(|own| own.key != key);
                own.drain(..(own.len() + 1).saturating_sub(MOST));
                own.push(Problem { key: key.into(), report, at: SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64 });
            }
            None => own.retain(|own| !is_under(&own.key, key)),
        }
        if is_new || own.len() != before {
            self.blocks.changed("problems");
        }
    }

    /// A panel can't be had here, or can again. One that isn't here has no tile, so that's a problem of Settings.
    pub fn trouble(&mut self, panel: &str, is_here: bool, report: Option<Report>) {
        let missing = format!("{LIBRARY}/{panel}");
        match report {
            Some(report) if is_here => self.report(panel, LIBRARY, Some(report)),
            Some(report) => self.report(SETTINGS, &missing, Some(report)),
            None => {
                self.report(panel, LIBRARY, None);
                self.report(SETTINGS, &missing, None);
            }
        }
    }

    /// A panel is gone, and what was wrong in it.
    pub fn forget(&mut self, panel: &str) {
        self.trouble(panel, false, None);
        if self.problems.remove(panel).is_some_and(|own| !own.is_empty()) {
            self.blocks.changed("problems");
        }
    }

    /// The latest first.
    fn problems(&self, lang: &str) -> Value {
        let mut all: Vec<_> = self.problems.iter().flat_map(|(panel, own)| own.iter().rev().map(move |own| (panel, own))).collect();
        all.sort_by_key(|(_, own)| u64::MAX - own.at);
        let say = |words: &Words| in_words(words, lang);
        all.into_iter()
            .map(|(panel, own)| {
                let mut told = json!({ "panel": panel, "key": own.key, "title": say(&own.report.title), "message": say(&own.report.why), "at": own.at });
                if let Some((id, name)) = retired(&own.key) {
                    told["left-by"] = json!({ "id": id, "name": name });
                }
                told
            })
            .collect()
    }

    /// What's here changed. Settings is among them, as it has blocks too.
    pub fn panels_changed(&mut self, before: &[PanelInfo], panels: &[PanelInfo]) {
        let old = |id: &str| before.iter().find(|own| own.id == id);
        for own in panels.iter().filter(|own| !is_own(&own.id)) {
            match old(&own.id) {
                None => self.blocks.happened("panel-added", &json!({ "panel": own.id })),
                Some(was) if was.version != own.version => self.blocks.happened("panel-updated", &json!({ "panel": own.id, "from": was.version })),
                Some(_) => {}
            }
        }
        for own in before.iter().filter(|own| panels.iter().all(|new| new.id != own.id)) {
            self.blocks.happened("panel-removed", &json!({ "id": own.id, "name": own.name_in("en") }));
        }
        let panels: Vec<_> = panels.iter().map(|own| (own.clone(), false)).collect();
        self.blocks.changed_offer(|lang| offer(lang, &[], &panels));
    }

    /// `computers` begins with this one. The panels are with whether they run, and Settings is among them. Returns what's to be done to one of
    /// them, by its ID, and who's told once it is.
    pub fn hear(
        &mut self,
        said: Said,
        computers: &[ComputerInfo],
        panels: &[(PanelInfo, bool)],
        home: &Path,
        programs: impl FnOnce() -> HashMap<PathBuf, String>,
    ) -> Option<(Wish, String, Reply)> {
        let call = self.blocks.hear(said, |lang| offer(lang, computers, panels))?;
        let panels: &Vec<_> = &panels.iter().filter(|(own, _)| !is_own(&own.id)).cloned().collect();
        let answer = match call.id.as_str() {
            "system-usage" => {
                let (meter, home) = (self.meter.clone(), home.to_path_buf());
                call.reply.with(async move { meter.computer(home).await });
                return None;
            }
            "usage-by-panel" => {
                let (meter, home, programs) = (self.meter.clone(), home.to_path_buf(), programs());
                call.reply.with(async move { meter.panels(&home, programs).await });
                return None;
            }
            "problems" => Ok(self.problems(&call.lang)),
            "dismiss-problem" => {
                let problem = call.inputs.get("problem").cloned().unwrap_or_default();
                let of = |key: &str| problem[key].as_str().unwrap_or_default();
                if let Some((gone, _)) = retired(of("key")) {
                    return Some((Wish::Remove { data: false }, gone.into(), call.reply));
                }
                self.report(of("panel"), of("key"), None);
                Ok(Value::Null)
            }
            "add-panel" => {
                let panel = call.inputs.text("panel");
                match panels.iter().find(|(own, _)| own.id == panel) {
                    Some((own, _)) => Err(gone(&call.lang, "alreadyInstalled", own.name_in(&call.lang))),
                    None => return Some((Wish::Add, panel.into(), call.reply)),
                }
            }
            "import-panel" => return Some((Wish::Import, call.inputs.text("path").into(), call.reply)),
            "panel-at" => {
                let (from, folder, lang) = (PathBuf::from(call.inputs.text("path")), home.join(own_panels::FOLDER), call.lang.clone());
                let here = panels.iter().map(|(own, _)| (own.id.clone(), own.clone())).collect();
                call.reply.with(async move { own_panels::look(from, folder, here, lang.clone()).await.map_err(|error| packages::problem(&error).say(&lang)) });
                return None;
            }
            "update-all" => return Some((Wish::UpdateAll, String::new(), call.reply)),
            does if let Some(wish) = Wish::of(does, &call.inputs) => match call.inputs.text("panel") {
                panel if wish != (Wish::Remove { data: false }) || panels.iter().any(|(own, _)| own.id == panel) => {
                    return Some((wish, panel.into(), call.reply));
                }
                panel => Err(gone(&call.lang, "panel", panel)),
            },
            "available-updates" => {
                let (home, panels, lang) = (home.to_path_buf(), panels.iter().map(|(own, _)| own.clone()).collect::<Vec<_>>(), call.lang.clone());
                call.reply.with(async move {
                    let mut all = Vec::new();
                    for own in panels.into_iter().filter(|own| !own.uploaded) {
                        if let Some(newer) = library::newer(&home, &own).await.map_err(|error| packages::problem(&error).say(&lang))? {
                            all.push(json!({ "panel": own.id, "name": own.name_in(&lang), "from": own.version, "to": newer.to_string() }));
                        }
                    }
                    Ok(json!(all))
                });
                return None;
            }
            "store-panels" => {
                let (home, lang) = (home.to_path_buf(), call.lang.clone());
                let here: Vec<String> = panels.iter().map(|(own, _)| own.id.clone()).collect();
                call.reply.with(async move {
                    let all = library::store(&home).await.map_err(|error| packages::problem(&error).say(&lang))?.into_iter();
                    let one = |own: library::Listed| {
                        let installed = here.contains(&own.id);
                        json!({ "id": own.id, "name": own.name, "description": own.description, "version": own.version, "installed": installed })
                    };
                    Ok(all.map(one).collect())
                });
                return None;
            }
            "computers" => {
                let one = |(place, own): (usize, &ComputerInfo)| {
                    let mut all = json!({ "id": own.id, "name": own.name, "this": place == 0, "online": place == 0 || own.online });
                    if place == 0 {
                        (all["system"], all["paperboard"]) = (system().into(), env!("CARGO_PKG_VERSION").into());
                    }
                    all
                };
                Ok(computers.iter().enumerate().map(one).collect())
            }
            // The last one is "panels"
            _ => {
                let (kept, lang, panels) = (home.join("keep"), call.lang.clone(), panels.clone());
                call.reply.with(async move {
                    let mut all = Vec::new();
                    for (own, runs) in &panels {
                        let programs = keep::running_in(&kept.join(&own.id)).await.map_err(|error| format!("{error:#}"))?;
                        let (name, on) = (own.name_in(&lang), !own.disabled);
                        all.push(json!({
                            "id": own.id, "name": name, "version": own.version, "enabled": on, "running": runs, "uploaded": own.uploaded, "programs": programs,
                        }));
                    }
                    Ok(json!(all))
                });
                return None;
            }
        };
        call.reply.answer(answer);
        None
    }
}

/// The panel that this problem says is gone for good, with its name.
fn retired(key: &str) -> Option<(&str, &'static str)> {
    let id = key.strip_prefix(LIBRARY)?.strip_prefix('/')?;
    Some((id, library::retired(id)?))
}

/// What a block has done to a panel.
#[derive(Clone, Copy, PartialEq)]
pub enum Wish {
    Add,
    /// The ID is where it is.
    Import,
    /// With all that it keeps here, if that's true.
    Remove {
        data: bool,
    },
    Update,
    UpdateAll,
    Enable,
    Disable,
    Restart,
}

impl Wish {
    fn of(command: &str, inputs: &Inputs) -> Option<Self> {
        Some(match command {
            "remove-panel" => Self::Remove { data: inputs.flag("data") },
            "update-panel" => Self::Update,
            "enable-panel" => Self::Enable,
            "disable-panel" => Self::Disable,
            "restart-panel" => Self::Restart,
            _ => return None,
        })
    }
}

/// `computers` begins with this one.
fn offer(lang: &str, computers: &[ComputerInfo], panels: &[(PanelInfo, bool)]) -> Offer {
    let computer = [
        text("id"),
        text("name"),
        flag("this"),
        flag("online").about("It answered when it was last asked"),
        text("system").about("With its version. Only of this computer").maybe(),
        text("paperboard").about("Its version. Only of this computer").maybe(),
    ];
    let usage = [
        number("cpu").about("In percent").maybe(),
        number("cores"),
        number("memory-used"),
        number("memory-total"),
        number("disk-used").about("Where Paperboard keeps its data").maybe(),
        number("disk-total").maybe(),
        number("received").about("Each second"),
        number("sent").about("Each second"),
        field("uptime", "duration"),
    ];
    let panel = [
        text("id"),
        text("name"),
        text("version"),
        flag("enabled"),
        flag("running"),
        flag("uploaded").about("From a file or folder, not the store"),
        number("programs").about("How many programs it keeps going. They stop when it's disabled"),
    ];
    let found = [text("id"), text("name"), text("description"), text("publisher"), text("version"), text("replaces").maybe(), text("icon").maybe()];
    let update = [own("panel"), text("name"), text("from"), text("to")];
    let of_panel = || [own("panel")];
    // Settings is always there
    let added = panels.iter().filter(|(own, _)| !is_own(&own.id)).map(|(own, _)| Choice::new(own.name_in(lang), own.id.clone()));
    let blocks = [
        kind("computer", "text").with(computer).among(computers.iter().map(|own| Choice::new(&own.name, own.id.clone()))),
        value("computers", "list<computer>").about("This computer first, then those paired with it. Ask another one for what's only known there"),
        kind("usage", "object").about("Memory, disk and network are in bytes").with(usage),
        value("system-usage", "usage").about("How busy this computer is"),
        kind("panel-usage", "object").with([
            text("panel").about("Its ID. Empty for Paperboard itself"),
            number("cpu").about("In percent"),
            number("memory").about("In bytes"),
        ]),
        value("usage-by-panel", "list<panel-usage>").about("How much of this computer each panel uses"),
        kind("gone-panel", "object").with([text("id"), text("name")]),
        kind("problem", "object").with([
            own("panel"),
            text("key"),
            text("title"),
            text("message"),
            field("at", "timestamp"),
            field("left-by", "gone-panel").about("Whose files are still here. remove-panel with data deletes them").maybe(),
        ]),
        value("problems", "list<problem>").about("What went wrong in this computer's panels and isn't fixed, the latest first").changes(),
        command("dismiss-problem").about("It comes back if it happens again").with([own("problem")]),
        kind("panel", "text").with(panel).among(added),
        value("panels", "list<panel>").about("Those on this computer"),
        kind("store-panel", "text").with([text("id"), text("name"), text("description"), text("version"), flag("installed")]),
        value("store-panels", "list<store-panel>").about("All that there are to add"),
        command("add-panel").about("Installs a panel from the store on every paired computer").with([field("panel", "store-panel")]).gives("panel"),
        kind("found-panel", "object").with(found),
        value("panel-at", "found-panel").about("The panel in a folder or .zip on this computer, which may not be added yet").with([text("path")]),
        // It has a program of anyone's run, with all that this account may do
        command("import-panel")
            .about("Adds the panel in a folder or .zip on this computer, by its full path, to every paired computer, or replaces the one added before. It can do all that the user's account can")
            .with([text("path")])
            .gives("panel")
            .dangerous(),
        // Another computer may have had it go from all of them just now, and what it kept is still here
        command("remove-panel")
            .about("Uninstalls a panel from every paired computer. Its settings and files stay, unless data is true: then they go from this computer, and only its backups stay")
            .with([own("panel").any_value(), flag("data").maybe()])
            .dangerous(),
        kind("panel-update", "object").with(update),
        value("available-updates", "list<panel-update>"),
        command("update-panel")
            .about("Updates a panel to its newest version on every paired computer. Fails while a window has it open")
            .with(of_panel())
            .gives("panel"),
        kind("updates", "object")
            .about("How many were updated, how many wait because a window has them open or they run from their source folder, and how many failed")
            .with([number("updated"), number("held"), number("linked"), number("failed"), text("why").maybe()]),
        command("update-all").about("Updates every panel on this computer").gives("updates"),
        command("enable-panel").about("Lets this computer run a panel again").with(of_panel()),
        command("disable-panel").about("Stops a panel and all it runs on this computer, and keeps it from starting. Its settings and files stay").with(of_panel()),
        command("restart-panel").with(of_panel()),
        event("panel-added").tells(of_panel()),
        event("panel-removed").tells([text("id"), text("name")]),
        event("panel-updated").tells(of_panel()).tells([text("from")]),
    ];
    Offer { blocks: blocks.into(), panels: panels.iter().map(|(own, _)| own.clone()).collect(), ..Default::default() }
}

/// What this computer runs, such as `Fedora Linux 45`.
fn system() -> String {
    [System::name(), System::os_version()].into_iter().flatten().collect::<Vec<_>>().join(" ")
}

fn gone(lang: &str, key: &str, panel: &str) -> String {
    WORDS.get(lang, &format!("blocks.gone.{key}"), &[("panel", &panel)])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn they_are_whole() {
        assert_eq!(offer("en", &[], &[]).mistakes(), Vec::<String>::new());
    }
}
