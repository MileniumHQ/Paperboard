//! Paperboard's own blocks: what this computer is and how busy, the others, and its panels.
use std::{
    path::{Path, PathBuf},
    sync::LazyLock,
    time::Duration,
};

use paper::{
    ComputerInfo, PanelInfo,
    blocks::{self, Blocks, Call, Choice, Does, Offer, Said, field, flag, number, text},
    lang::Strings,
    strings,
};
use serde_json::{Value, json};
use sysinfo::{Disks, System};
use tokio::time::sleep;

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

/// How long the processor is looked at to say how busy it is.
const LOOK: Duration = Duration::from_millis(250);

#[derive(Default)]
pub struct OwnBlocks(Blocks);

impl OwnBlocks {
    pub fn ended(&mut self, said: Said) {
        self.0.hear(said, |_| Offer::default());
    }

    /// `computers` begins with this one. The panels are with whether they run.
    pub fn hear(&mut self, said: Said, computers: &[ComputerInfo], panels: &[(PanelInfo, bool)], home: &Path) {
        let offer = |lang: &str| Offer { panels: panels.iter().map(|(info, _)| info.clone()).collect(), ..offer().say(lang, &WORDS) };
        let Some(call) = self.0.hear(said, offer) else { return };
        if (&call.does, call.id.as_str()) == (&Does::Read, "system-usage") {
            return call.reply.with(usage(home.into()));
        }
        let answer = answer(&call, computers, panels);
        call.reply.answer(answer);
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
                number("memory-used"),
                number("memory-total"),
                number("disk-used").maybe(),
                number("disk-total").maybe(),
                field("uptime", "duration"),
            ]),
            blocks::value("this-computer", "computer").icon("computer"),
            blocks::value("computers", "list<computer>").icon("devices"),
            blocks::value("operating-system", "text").icon("computer"),
            blocks::value("paperboard-version", "text").icon("info"),
            blocks::value("system-usage", "usage").icon("monitoring"),
        ],
    );
    let fields = [text("name").asked(), text("version").asked(), flag("running").asked()];
    let panels = [blocks::kind("panel", "text").icon("widgets").listed().with(fields), blocks::value("installed-panels", "list<panel>").icon("widgets")];
    all.add("panels", "widgets", "", panels);
    all
}

fn answer(call: &Call, computers: &[ComputerInfo], panels: &[(PanelInfo, bool)]) -> Result<Value, String> {
    let gone = |key: &str, id: &str| WORDS.get(&call.lang, &format!("blocks.gone.{key}"), &[("panel", &id)]);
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

async fn usage(home: PathBuf) -> Result<Value, String> {
    let mut system = System::new();
    system.refresh_cpu_usage();
    sleep(LOOK).await;
    system.refresh_cpu_usage();
    system.refresh_memory();
    let disks = Disks::new_with_refreshed_list();
    let disk = disks.iter().filter(|disk| home.starts_with(disk.mount_point())).max_by_key(|disk| disk.mount_point().as_os_str().len());
    Ok(json!({
        "cpu": (system.global_cpu_usage() * 10.).round() / 10.,
        "memory-used": system.total_memory() - system.available_memory(),
        "memory-total": system.total_memory(),
        "disk-used": disk.map(|disk| disk.total_space() - disk.available_space()),
        "disk-total": disk.map(|disk| disk.total_space()),
        "uptime": System::uptime() * 1000,
    }))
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
