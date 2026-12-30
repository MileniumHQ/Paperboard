//! What agents and scripts can do with scripts.
use std::time::{Duration, Instant};

use paper::{
    blocks::{self, Call, Choice, Does, Offer, Reply, flag, number, own, text},
    panel::Panel,
};
use serde_json::{Value, json};

use super::{
    Scripts,
    life::Life,
    problem,
    saved::{self, Script},
    words::{Change, Status},
};

/// How long one has to run before whoever started it hears that it does.
const RUNS: Duration = Duration::from_secs(3);
/// And how long that may take, with all that comes before.
const LATEST: Duration = Duration::from_secs(30);
/// How many of its last lines are told when it doesn't.
const LINES: usize = 20;

/// Someone waits to hear whether a script runs.
pub struct Wait {
    id: String,
    until: Instant,
    reply: Reply,
}

pub fn offer(lives: &[Life]) -> Offer {
    let mut all = Offer::default();
    let named = [text("id"), text("name").about("Its title"), text("description"), text("made-by")];
    let now = [
        flag("on"),
        text("status").about("off, starting, running, stopping, failed or ended"),
        text("trouble").maybe().about("Why it failed or ended"),
        text("folder").about("With the script's files, on its computer"),
        text("file"),
    ];
    let words = || {
        [
            text("title").longest(saved::TITLE),
            text("icon").about("An emoji, or a Material Symbol's name such as waving_hand"),
            text("description").longest(saved::WORDS),
            text("made-by").longest(saved::WORDS).about("Who or what wrote it. An agent gives its model and its app"),
        ]
    };
    let all_of_it = [
        blocks::kind("script", "text")
            .about("A script that Paperboard keeps running")
            .with(named)
            .with(now)
            .among(lives.iter().map(|own| Choice::new(&own.about.title, own.about.id.clone()))),
        blocks::value("scripts", "list<script>").about("Every script on this computer").changes(),
        blocks::value("log", "text")
            .about("The last lines that a script printed")
            .with([own("script"), number("lines").default(100).within(1., 1000.).whole()]),
        // Whatever is in it runs with all that this account may do, once it's started
        blocks::command("add-script")
            .about("Keeps a new script on this computer, turned off until it's started")
            .with(words())
            .with([text("file").about("What its file is called, such as greet.ts. What it ends in says the language"), text("code").about("The whole file")])
            .gives("script")
            .dangerous(),
        blocks::command("describe-script")
            .about("Changes what's written about it. What's left out stays")
            .with([own("script")])
            .with(words().map(|field| field.maybe())),
        blocks::command("start-script")
            .about("Turns it on, and says how that went once it has run for a moment. It starts with Paperboard from then on")
            .with([own("script")]),
        blocks::command("stop-script").about("Turns it off, until it's started again").with([own("script")]),
        blocks::command("restart-script").about("Starts it again with what's in its folder now").with([own("script")]),
        blocks::command("delete-script").about("Stops it, and deletes its folder").with([own("script")]).dangerous(),
    ];
    all.add("", all_of_it);
    all
}

fn status(life: &Life) -> &'static str {
    match life.status {
        Status::Off => "off",
        Status::Starting => "starting",
        Status::Running => "running",
        Status::Stopping => "stopping",
        Status::Waiting => "failed, starts again soon",
        Status::Done => "ended by itself",
    }
}

/// All that's told of one.
pub fn told(life: &Life, lang: &str) -> Value {
    let mut own = json!({
        "id": life.about.id,
        "name": life.about.title,
        "description": life.about.description,
        "made-by": life.about.made_by,
        "on": life.about.on,
        "status": status(life),
        "folder": life.own_folder(),
        "file": life.about.file,
    });
    if let Some(trouble) = &life.trouble {
        own["trouble"] = trouble.problem().say(lang).into();
    }
    own
}

impl Scripts {
    pub fn answer(&mut self, panel: &mut Panel, call: Call) {
        let Call { does, id, inputs, lang, reply, .. } = call;
        let find = |id: &str| self.lives.iter().find(|own| own.about.id == id).ok_or_else(|| problem("gone").say(&lang));
        let answer = match (&does, id.as_str()) {
            (Does::Read, "scripts") => Ok(self.lives.iter().map(|own| told(own, &lang)).collect()),
            (Does::Read, _) => find(inputs.text("script")).map(|own| own.console.last_words(inputs.number("lines").unwrap_or_default() as usize).into()),
            (Does::Run, command) => {
                let words = |key: &str| inputs.text(key).to_string();
                let id = words("script");
                let change = match command {
                    "add-script" => {
                        let about = Script {
                            title: words("title"),
                            icon: words("icon"),
                            description: words("description"),
                            made_by: words("made-by"),
                            file: words("file"),
                            ..Default::default()
                        };
                        Change::Add { about, code: words("code") }
                    }
                    "describe-script" => {
                        let known = match find(&id) {
                            Ok(own) => &own.about,
                            Err(why) => return reply.fail(why),
                        };
                        let or = |key: &str, known: &str| inputs.get(key).and_then(Value::as_str).unwrap_or(known).to_string();
                        let (title, icon) = (or("title", &known.title), or("icon", &known.icon));
                        let (description, made_by) = (or("description", &known.description), or("made-by", &known.made_by));
                        Change::Describe { id, title, icon, description, made_by }
                    }
                    "start-script" => Change::Turn { id, on: true },
                    "stop-script" => Change::Turn { id, on: false },
                    "restart-script" => Change::Restart { id },
                    _ => Change::Delete { id },
                };
                let starts = match &change {
                    Change::Turn { id, on: true } | Change::Restart { id } => Some(id.clone()),
                    _ => None,
                };
                match (self.change(panel, change).map_err(|why| why.say(&lang)), starts) {
                    (Ok(_), Some(id)) => return self.waits.push(Wait { id, until: Instant::now() + LATEST, reply }),
                    (went, _) => went,
                }
            }
            _ => Ok(Value::Null),
        };
        reply.answer(answer);
    }

    /// Tells whoever started a script how that went, once it's known. Returns when to look again.
    pub fn tell_waiting(&mut self) -> Option<Instant> {
        let mut next: Option<Instant> = None;
        for wait in std::mem::take(&mut self.waits) {
            let lang = wait.reply.lang().to_string();
            let Some(life) = self.lives.iter().find(|own| own.about.id == wait.id) else {
                wait.reply.fail(problem("gone").say(&lang));
                continue;
            };
            let is_late = wait.until <= Instant::now();
            let why = match (life.status, life.runs_for()) {
                (_, Some(time)) if time >= RUNS => {
                    wait.reply.done(Value::Null);
                    continue;
                }
                (Status::Off, _) => problem("stopped"),
                (Status::Done, _) => problem("done"),
                (Status::Waiting, _) if let Some(trouble) = &life.trouble => trouble.problem(),
                _ if is_late => problem("late"),
                (_, time) => {
                    let look = time.map_or(wait.until, |time| Instant::now() + RUNS.saturating_sub(time)).min(wait.until);
                    next = Some(next.map_or(look, |own| own.min(look)));
                    self.waits.push(wait);
                    continue;
                }
            };
            let said = life.console.last_words(LINES);
            wait.reply.fail(format!("{}\n\n{said}", why.say(&lang)).trim_end());
        }
        next
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn they_are_whole() {
        assert_eq!(offer(&[]).mistakes(), Vec::<String>::new());
    }
}
