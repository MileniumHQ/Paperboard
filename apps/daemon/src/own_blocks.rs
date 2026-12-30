//! Paperboard's own blocks: what this computer is and how busy, the others, its panels, and what went
//! wrong in them.
use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    sync::LazyLock,
    time::{SystemTime, UNIX_EPOCH},
};

use paper::{
    ComputerInfo, PanelInfo, Report, Words,
    blocks::{self, Blocks, Call, Choice, Does, Inputs, Offer, Reply, Said, field, flag, number, own, text},
    is_own, is_under,
    lang::{Strings, in_words},
    strings,
};
use serde_json::{Value, json};
use sysinfo::System;

use crate::{
    keep,
    library::{self, Listed},
    meter::Meter,
    own_panels, packages,
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// How many problems of one panel are kept.
const MOST: usize = 20;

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
            self.blocks.changed("", "problems");
        }
    }

    /// A panel is gone, and what was wrong in it.
    pub fn forget(&mut self, panel: &str) {
        if self.problems.remove(panel).is_some_and(|own| !own.is_empty()) {
            self.blocks.changed("", "problems");
        }
    }

    /// The latest first.
    fn problems(&self, lang: &str) -> Value {
        let mut all: Vec<_> = self.problems.iter().flat_map(|(panel, own)| own.iter().rev().map(move |own| (panel, own))).collect();
        all.sort_by_key(|(_, own)| u64::MAX - own.at);
        let say = |words: &Words| in_words(words, lang);
        all.into_iter()
            .map(|(panel, own)| json!({ "panel": panel, "key": own.key, "title": say(&own.report.title), "message": say(&own.report.why), "at": own.at }))
            .collect()
    }

    /// What's here changed. Settings is among them, as it has blocks too.
    pub fn panels_changed(&mut self, before: &[PanelInfo], panels: &[PanelInfo]) {
        let old = |id: &str| before.iter().find(|own| own.id == id);
        for own in panels.iter().filter(|own| !is_own(&own.id)) {
            match old(&own.id) {
                None => self.blocks.happened("", "panel-added", &json!({ "panel": own.id })),
                Some(was) if was.version != own.version => self.blocks.happened("", "panel-updated", &json!({ "panel": own.id, "from": was.version })),
                Some(_) => {}
            }
        }
        for own in before.iter().filter(|own| panels.iter().all(|new| new.id != own.id)) {
            self.blocks.happened("", "panel-removed", &json!({ "id": own.id, "name": own.name_in("en") }));
        }
        self.blocks.changed_offer(|_| Offer { panels: panels.to_vec(), ..offer() });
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
        let offer = |_: &str| Offer { panels: panels.iter().map(|(info, _)| info.clone()).collect(), ..offer() };
        let call = self.blocks.hear(said, offer)?;
        let panels: &Vec<_> = &panels.iter().filter(|(own, _)| !is_own(&own.id)).cloned().collect();
        let answer = match (&call.does, call.id.as_str()) {
            (Does::Read, "system-usage") => {
                let (meter, home) = (self.meter.clone(), home.to_path_buf());
                call.reply.with(async move { meter.computer(home).await });
                return None;
            }
            (Does::Read, "usage-by-panel") => {
                let (meter, home, programs) = (self.meter.clone(), home.to_path_buf(), programs());
                call.reply.with(async move { meter.panels(&home, programs).await });
                return None;
            }
            (Does::Read, "problems") => Ok(self.problems(&call.lang)),
            (Does::Run, "dismiss-problem") => {
                let problem = call.inputs.get("problem").cloned().unwrap_or_default();
                let of = |key: &str| problem[key].as_str().unwrap_or_default();
                self.report(of("panel"), of("key"), None);
                Ok(Value::Null)
            }
            (Does::Run, "add-panel") => {
                let panel = call.inputs.text("panel");
                match panels.iter().find(|(own, _)| own.id == panel) {
                    Some((own, _)) => Err(gone(&call.lang, "alreadyInstalled", own.name_in(&call.lang))),
                    None => return Some((Wish::Add, panel.into(), call.reply)),
                }
            }
            (Does::Run, "import-panel") => return Some((Wish::Import, call.inputs.text("path").into(), call.reply)),
            (Does::Read, "panel-at") => {
                let (from, folder, lang) = (PathBuf::from(call.inputs.text("path")), home.join(own_panels::FOLDER), call.lang.clone());
                let here = panels.iter().map(|(own, _)| (own.id.clone(), own.clone())).collect();
                call.reply.with(async move { own_panels::look(from, folder, here, lang.clone()).await.map_err(|error| packages::problem(&error).say(&lang)) });
                return None;
            }
            (Does::Run, "update-all") => return Some((Wish::UpdateAll, String::new(), call.reply)),
            (Does::Run, does) if let Some(wish) = Wish::of(does, &call.inputs) => match call.inputs.text("panel") {
                // Another computer may have had it go from all of them just now, and what it kept is still here
                panel if wish == (Wish::Remove { data: true }) => return Some((wish, panel.into(), call.reply)),
                panel if panels.iter().any(|(own, _)| own.id == panel) => return Some((wish, panel.into(), call.reply)),
                panel => Err(gone(&call.lang, "panel", panel)),
            },
            (Does::Field(field, id), "panel") if field == "update" => {
                let (home, own, lang) = (home.to_path_buf(), panels.iter().find(|(own, _)| *id == *own.id).map(|(own, _)| own.clone()), call.lang.clone());
                call.reply.with(async move {
                    let own = own.ok_or_else(|| gone(&lang, "panel", ""))?;
                    if own.uploaded {
                        return Ok(Value::Null);
                    }
                    let newer = library::newer(&home, &own).await.map_err(|error| packages::problem(&error).say(&lang))?;
                    Ok(json!(newer.map(|version| version.to_string())))
                });
                return None;
            }
            (Does::Field(field, id), "panel") if field == "programs" => {
                let kept = home.join("keep").join(id.as_str().filter(|id| panels.iter().any(|(own, _)| own.id == *id)).unwrap_or("none"));
                call.reply.with(async move { Ok(json!(keep::running_in(&kept).await.map_err(|error| format!("{error:#}"))?)) });
                return None;
            }
            (Does::Read, "available-updates") => {
                let (home, panels, lang) = (home.to_path_buf(), panels.iter().map(|(own, _)| own.clone()).collect::<Vec<_>>(), call.lang.clone());
                call.reply.with(async move {
                    let mut all = Vec::new();
                    for own in panels.into_iter().filter(|own| !own.uploaded) {
                        if library::newer(&home, &own).await.map_err(|error| packages::problem(&error).say(&lang))?.is_some() {
                            all.push(own.id);
                        }
                    }
                    Ok(json!(all))
                });
                return None;
            }
            (_, "store-panel" | "store-panels") => {
                let (home, lang, does) = (home.to_path_buf(), call.lang.clone(), call.does.clone());
                let here: Vec<String> = panels.iter().map(|(own, _)| own.id.clone()).collect();
                call.reply.with(async move {
                    let all = library::store(&home).await.map_err(|error| packages::problem(&error).say(&lang))?;
                    of_store(&does, &all, &here, &lang)
                });
                return None;
            }
            _ => answer(&call, computers, panels),
        };
        call.reply.answer(answer);
        None
    }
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

fn of_store(does: &Does, all: &[Listed], here: &[String], lang: &str) -> Result<Value, String> {
    Ok(match does {
        Does::Values => all.iter().map(|own| json!(Choice { label: own.name.clone(), value: json!(own.id) })).collect(),
        Does::Field(field, id) => {
            let own = all.iter().find(|own| *id == *own.id).ok_or_else(|| gone(lang, "store", id.as_str().unwrap_or_default()))?;
            match field.as_str() {
                "name" => json!(own.name),
                "description" => json!(own.description),
                "version" => json!(own.version),
                _ => json!(here.contains(&own.id)),
            }
        }
        _ => all.iter().map(|own| own.id.clone()).collect(),
    })
}

fn offer() -> Offer {
    let mut all = Offer::default();
    all.add(
        "",
        [
            blocks::kind("computer", "text").about("This computer, or one paired with it").listed().with([
                text("name").asked(),
                flag("online").about("Whether it answered when it was last asked").asked(),
                flag("this").asked(),
            ]),
            blocks::kind("usage", "object").about("How busy a computer is").with([
                number("cpu").maybe(),
                number("cores"),
                number("memory-used"),
                number("memory-total"),
                number("disk-used").about("On the drive Paperboard keeps its data on; nothing when it can't be read").maybe(),
                number("disk-total").about("Nothing when it can't be read").maybe(),
                number("received"),
                number("sent"),
                field("uptime", "duration").about("How long the computer has been on"),
            ]),
            // Without a panel it's what Paperboard itself uses
            blocks::kind("panel-usage", "object").about("How busy a panel keeps a computer").with([
                text("panel").about("Its ID; empty for Paperboard itself"),
                number("cpu"),
                number("memory"),
            ]),
            blocks::kind("problem", "object").about("Something that went wrong in a panel, kept until it's fixed or dismissed").with([
                field("panel", "panel"),
                text("key"),
                text("title").about("What failed"),
                text("message").about("Why, in the failure's own words"),
                field("at", "timestamp"),
            ]),
            blocks::value("this-computer", "computer").about("The computer these blocks run on"),
            blocks::value("computers", "list<computer>").about("This computer and every one paired with it, this one first"),
            blocks::value("operating-system", "text").about("The operating system this computer runs, and its version"),
            blocks::value("paperboard-version", "text").about("The version of Paperboard this computer runs"),
            blocks::value("system-usage", "usage").about("How much of this computer's processor, memory and disk is in use"),
            blocks::value("usage-by-panel", "list<panel-usage>").about("How much of this computer's processor and memory each panel uses"),
            blocks::value("problems", "list<problem>").about("What went wrong in this computer's panels, the latest first").changes(),
            blocks::command("dismiss-problem").about("Takes a problem away from its panel; it comes back if it happens again").with([own("problem")]),
        ],
    );
    let fields = [
        text("name").asked(),
        text("version").asked(),
        flag("enabled").asked(),
        flag("running").asked(),
        number("programs").asked(),
        text("update").maybe().asked(),
        flag("uploaded").asked(),
    ];
    let found = [text("id"), text("name"), text("description"), text("publisher"), text("version"), text("replaces").maybe(), text("icon").maybe()];
    let listed = [text("name").asked(), text("description").asked(), text("version").asked(), flag("installed").asked()];
    let panels = [
        blocks::kind("panel", "text").about("A panel installed on this computer").listed().with(fields),
        blocks::kind("updates", "object")
            .about("What an update of everything came to")
            .with([number("updated"), number("held").about("Panels that are open in a window update once it's closed"), number("linked").about("Panels that run from their source folder aren't updated"), number("failed"), text("why").maybe()]),
        blocks::value("installed-panels", "list<panel>").about("The panels installed on this computer, by name"),
        blocks::kind("store-panel", "text").about("A panel in the store, installed or not").listed().with(listed),
        blocks::value("available-updates", "list<panel>").about("The installed panels the store has a newer version of"),
        blocks::value("store-panels", "list<store-panel>").about("Every panel in the store, by name"),
        blocks::command("add-panel")
            .about("Installs a panel from the store on every paired computer")
            .with([field("panel", "store-panel")])
            .gives("panel"),
        blocks::kind("found-panel", "object").about("A panel in a file or folder that isn't added yet").with(found),
        blocks::value("panel-at", "found-panel")
            .about("The panel in a file or folder on this computer, without adding it")
            .with([text("path").about("A full path")]),
        // It has a program of anyone's run, with all that this account may do
        blocks::command("import-panel")
            .about("Adds a panel that isn't from the store, from its folder or a .zip on this computer, or replaces the one added before. It can do anything your account can")
            .with([text("path").about("A full path")])
            .gives("panel")
            .dangerous(),
        blocks::command("remove-panel")
            .about("Uninstalls a panel from every paired computer; its settings and files are kept")
            .with([own("panel"), flag("data").about("Also its settings, files and saved keys on this computer; its backups stay").maybe()])
            .dangerous(),
        blocks::command("update-panel")
            .about("Updates a panel to the store's newest version on every paired computer; does nothing when it's up to date, and fails while a window has it open")
            .with([own("panel")])
            .gives("panel"),
        blocks::command("update-all").about("Updates every panel on this computer to its newest version now").gives("updates"),
        blocks::command("enable-panel").about("Lets this computer run a panel again").with([own("panel")]),
        blocks::command("disable-panel")
            .about("Stops a panel and everything it runs on this computer, and keeps it from starting; its settings and files are kept")
            .with([own("panel")]),
        blocks::command("restart-panel").about("Restarts a panel on this computer").with([own("panel")]),
        blocks::event("panel-added").about("Fires when a panel is installed on this computer").tells([own("panel")]),
        blocks::event("panel-removed").about("Fires when a panel is uninstalled from this computer").tells([text("id"), text("name")]),
        blocks::event("panel-updated").about("Fires when a panel on this computer changes to another version").tells([own("panel"), text("from")]),
    ];
    all.add("", panels);
    all
}

fn gone(lang: &str, key: &str, panel: &str) -> String {
    WORDS.get(lang, &format!("blocks.gone.{key}"), &[("panel", &panel)])
}

fn answer(call: &Call, computers: &[ComputerInfo], panels: &[(PanelInfo, bool)]) -> Result<Value, String> {
    let gone = |key: &str, id: &str| gone(&call.lang, key, id);
    let choices = |all: Vec<(&str, &str)>| json!(all.into_iter().map(|(label, id)| Choice { label: label.into(), value: json!(id) }).collect::<Vec<_>>());
    Ok(match (&call.does, call.id.as_str()) {
        (Does::Read, "this-computer") => json!(computers[0].id),
        (Does::Read, "computers") => computers.iter().map(|own| own.id.clone()).collect(),
        (Does::Read, "operating-system") => {
            let words = [System::name(), System::os_version()].into_iter().flatten().collect::<Vec<_>>();
            json!(words.join(" "))
        }
        (Does::Read, "paperboard-version") => json!(env!("CARGO_PKG_VERSION")),
        (Does::Read, "installed-panels") => panels.iter().map(|(own, _)| own.id.clone()).collect(),
        (Does::Values, "computer") => choices(computers.iter().map(|own| (own.name.as_str(), own.id.as_str())).collect()),
        (Does::Values, "panel") => choices(panels.iter().map(|(own, _)| (own.name_in(&call.lang), own.id.as_str())).collect()),
        (Does::Field(field, id), "computer") => {
            let place = computers.iter().position(|own| *id == *own.id).ok_or_else(|| gone("computer", ""))?;
            match field.as_str() {
                "name" => json!(computers[place].name),
                "online" => json!(place == 0 || computers[place].online),
                _ => json!(place == 0),
            }
        }
        (Does::Field(field, id), "panel") => {
            let (own, runs) = panels.iter().find(|(own, _)| *id == *own.id).ok_or_else(|| gone("panel", id.as_str().unwrap_or_default()))?;
            match field.as_str() {
                "name" => json!(own.name_in(&call.lang)),
                "version" => json!(own.version),
                "enabled" => json!(!own.disabled),
                "uploaded" => json!(own.uploaded),
                _ => json!(runs),
            }
        }
        _ => Value::Null,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn they_are_whole() {
        assert_eq!(offer().mistakes(), Vec::<String>::new());
    }
}
