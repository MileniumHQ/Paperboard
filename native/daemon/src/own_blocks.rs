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
    blocks::{self, Blocks, Call, Choice, Does, Offer, Reply, Said, field, flag, number, own, text},
    is_under,
    lang::{Strings, in_words},
    strings,
};
use serde_json::{Value, json};
use sysinfo::System;

use crate::meter::Meter;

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

    /// The latest first.
    fn problems(&self, lang: &str) -> Value {
        let mut all: Vec<_> = self.problems.iter().flat_map(|(panel, own)| own.iter().rev().map(move |own| (panel, own))).collect();
        all.sort_by_key(|(_, own)| u64::MAX - own.at);
        let say = |words: &Words| in_words(words, lang);
        all.into_iter()
            .map(|(panel, own)| json!({ "panel": panel, "key": own.key, "title": say(&own.report.title), "message": say(&own.report.why), "at": own.at }))
            .collect()
    }

    /// `computers` begins with this one. The panels are with whether they run. Returns the ID of one that's
    /// to start again, and who's told when it does.
    pub fn hear(
        &mut self,
        said: Said,
        computers: &[ComputerInfo],
        panels: &[(PanelInfo, bool)],
        home: &Path,
        programs: impl FnOnce() -> HashMap<PathBuf, String>,
    ) -> Option<(String, Reply)> {
        let offer = |lang: &str| Offer { panels: panels.iter().map(|(info, _)| info.clone()).collect(), ..offer().say(lang, &WORDS) };
        let call = self.blocks.hear(said, offer)?;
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
            (Does::Run, "restart-panel") => match call.inputs.text("panel") {
                panel if panels.iter().any(|(own, _)| own.id == panel) => return Some((panel.into(), call.reply)),
                panel => Err(gone(&call.lang, "panel", panel)),
            },
            _ => answer(&call, computers, panels),
        };
        call.reply.answer(answer);
        None
    }
}

fn offer() -> Offer {
    let mut all = Offer::default();
    all.add(
        "system",
        "computer",
        "",
        [
            blocks::kind("computer", "text").icon("computer").listed().with([text("name").asked(), flag("online").asked(), flag("this").asked()]),
            blocks::kind("usage", "object").icon("monitoring").with([
                number("cpu").maybe(),
                number("cores"),
                number("memory-used"),
                number("memory-total"),
                number("disk-used").maybe(),
                number("disk-total").maybe(),
                number("received"),
                number("sent"),
                field("uptime", "duration"),
            ]),
            // Without a panel it's what Paperboard itself uses
            blocks::kind("panel-usage", "object").icon("monitoring").with([text("panel"), number("cpu"), number("memory")]),
            blocks::kind("problem", "object").icon("error").with([
                field("panel", "panel"),
                text("key"),
                text("title"),
                text("message"),
                field("at", "timestamp"),
            ]),
            blocks::value("this-computer", "computer").icon("computer"),
            blocks::value("computers", "list<computer>").icon("devices"),
            blocks::value("operating-system", "text").icon("computer"),
            blocks::value("paperboard-version", "text").icon("info"),
            blocks::value("system-usage", "usage").icon("monitoring"),
            blocks::value("usage-by-panel", "list<panel-usage>").icon("monitoring"),
            blocks::value("problems", "list<problem>").icon("error").changes(),
            blocks::command("dismiss-problem").icon("close").with([own("problem")]),
        ],
    );
    let fields = [text("name").asked(), text("version").asked(), flag("running").asked()];
    let panels = [
        blocks::kind("panel", "text").icon("widgets").listed().with(fields),
        blocks::value("installed-panels", "list<panel>").icon("widgets"),
        blocks::command("restart-panel").icon("restart_alt").with([own("panel")]),
    ];
    all.add("panels", "widgets", "", panels);
    all
}

fn gone(lang: &str, key: &str, panel: &str) -> String {
    WORDS.get(lang, &format!("blocks.gone.{key}"), &[("panel", &panel)])
}

fn answer(call: &Call, computers: &[ComputerInfo], panels: &[(PanelInfo, bool)]) -> Result<Value, String> {
    let gone = |key: &str, id: &str| gone(&call.lang, key, id);
    let choices =
        |all: Vec<(&String, &String)>| json!(all.into_iter().map(|(label, id)| Choice { label: label.clone(), value: json!(id) }).collect::<Vec<_>>());
    Ok(match (&call.does, call.id.as_str()) {
        (Does::Read, "this-computer") => json!(computers[0].id),
        (Does::Read, "computers") => computers.iter().map(|own| own.id.clone()).collect(),
        (Does::Read, "operating-system") => {
            let words = [System::name(), System::os_version()].into_iter().flatten().collect::<Vec<_>>();
            json!(words.join(" "))
        }
        (Does::Read, "paperboard-version") => json!(env!("CARGO_PKG_VERSION")),
        (Does::Read, "installed-panels") => panels.iter().map(|(own, _)| own.id.clone()).collect(),
        (Does::Values, "computer") => choices(computers.iter().map(|own| (&own.name, &own.id)).collect()),
        (Does::Values, "panel") => choices(panels.iter().map(|(own, _)| (&own.name, &own.id)).collect()),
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
                "name" => json!(own.name),
                "version" => json!(own.version),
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
    fn they_are_whole_and_have_words() {
        for lang in ["en", "es", "fr"] {
            assert_eq!(offer().say(lang, &WORDS).mistakes(), Vec::<String>::new());
        }
    }
}
