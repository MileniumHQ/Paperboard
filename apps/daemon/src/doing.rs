//! What an agent does with blocks: one, or several in order, each of which can use what those before it gave.
//! What takes long goes on by itself, and the agent asks for it again: many apps give up on a call after a minute.
use std::{
    cell::{Cell, RefCell},
    collections::{BTreeMap, HashSet},
    fmt::Write as _,
    rc::Rc,
    time::Duration,
};

use anyhow::{Context, Result, anyhow, bail, ensure};
use paper::blocks::{Block, BlockFile, BlockWant, Field, Kind};
use serde::{Deserialize, Deserializer, de::DeserializeOwned};
use serde_json::{Map, Value};
use tokio::{
    sync::watch,
    task::{AbortHandle, spawn_local},
    time::timeout,
};

use crate::mcp::{BY, LONGEST, Paperboard, by_path, capped, open_files, present, runs, split};

/// How long a call takes at most. What it began goes on.
const PATIENCE: Duration = Duration::from_secs(45);
/// How many of those one agent can have.
const RUNS: usize = 16;
const STEPS: usize = 50;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Step {
    pub block: String,
    #[serde(default, deserialize_with = "or_in_text")]
    pub inputs: Map<String, Value>,
}

/// Some apps give a whole object as a text that has its JSON.
pub fn or_in_text<'a, D: Deserializer<'a>, T: DeserializeOwned>(from: D) -> Result<T, D::Error> {
    let own = Value::deserialize(from)?;
    let read = if let Value::String(text) = &own { serde_json::from_str(text) } else { serde_json::from_value(own) };
    read.map_err(serde::de::Error::custom)
}

/// An agent, for as long as it's there.
pub struct Agent {
    /// For one that isn't on this computer. One that is could do all of it anyway.
    limits: Option<Limits>,
    patience: Duration,
    runs: RefCell<BTreeMap<u32, Run>>,
    last: Cell<u32>,
}

struct Limits {
    tools: Vec<&'static str>,
    /// The computers and paths of files that blocks gave it.
    files: RefCell<HashSet<(String, String)>>,
}

/// Something that goes on, until nobody has it anymore.
struct Run {
    task: AbortHandle,
    at: watch::Receiver<At>,
}

#[derive(Default)]
struct At {
    /// How far it is, in words.
    now: String,
    ended: Option<Result<String, String>>,
}

impl Drop for Run {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Agent {
    pub fn here() -> Rc<Self> {
        Self::with(None)
    }

    /// One that reaches this computer from somewhere else, with only these tools.
    pub fn elsewhere(tools: Vec<&'static str>) -> Rc<Self> {
        Self::with(Some(Limits { tools, files: RefCell::default() }))
    }

    fn with(limits: Option<Limits>) -> Rc<Self> {
        Rc::new(Self { limits, patience: PATIENCE, runs: RefCell::default(), last: Cell::new(0) })
    }

    /// Does all of this in order, until something fails.
    pub async fn does(self: &Rc<Self>, tool: &str, steps: Vec<Step>, computer: String) -> Result<String> {
        ensure!((1..=STEPS).contains(&steps.len()), "Say which `block`, or give 1 to {STEPS} `steps`.");
        let (own, tool) = (self.clone(), tool.to_string());
        let (tell, at) = watch::channel(At::default());
        if tool == "read_block" {
            return own.go_through(&tool, &steps, &computer, &tell).await;
        }
        self.go_on(at, async move {
            let ended = own.go_through(&tool, &steps, &computer, &tell).await.map_err(|error| format!("{error:#}"));
            tell.send_modify(|at| at.ended = Some(ended));
        })
        .await
    }

    /// Waits for something for as long as a call can take. It goes on after that, and stops when the call is given up before.
    async fn go_on(&self, at: watch::Receiver<At>, work: impl Future<Output = ()> + 'static) -> Result<String> {
        if self.runs.borrow().len() >= RUNS {
            self.runs.borrow_mut().retain(|_, run| run.at.borrow().ended.is_none());
        }
        ensure!(self.runs.borrow().len() < RUNS, "Too much goes on at once. Wait for some of it, or stop it, with wait_for_run.");
        let run = Run { task: spawn_local(work).abort_handle(), at };
        if let Some(ended) = self.end_of(run.at.clone()).await {
            return ended;
        }
        let id = self.last.get() + 1;
        self.last.set(id);
        let still = still(id, &run.at);
        self.runs.borrow_mut().insert(id, run);
        Ok(still)
    }

    /// The end of what took longer than a call, or how far it is.
    pub async fn wait(&self, run: &str, stop: bool) -> Result<String> {
        let gone = || format!("Nothing goes on as {run}. It was stopped, or its end was told.");
        let id = run.strip_prefix("run-").and_then(|id| id.parse().ok()).with_context(gone)?;
        if stop {
            self.runs.borrow_mut().remove(&id).with_context(gone)?;
            return Ok("Stopped. What was done until then stays.".into());
        }
        let at = self.runs.borrow().get(&id).with_context(gone)?.at.clone();
        let Some(ended) = self.end_of(at.clone()).await else { return Ok(still(id, &at)) };
        self.runs.borrow_mut().remove(&id);
        ended
    }

    async fn end_of(&self, mut at: watch::Receiver<At>) -> Option<Result<String>> {
        let ended = timeout(self.patience, at.wait_for(|at| at.ended.is_some())).await.ok()?;
        Some(match ended.as_deref() {
            Ok(At { ended: Some(ended), .. }) => ended.clone().map_err(|why| anyhow!(why)),
            _ => Err(anyhow!("It was stopped.")),
        })
    }

    async fn go_through(&self, tool: &str, steps: &[Step], computer: &str, tell: &watch::Sender<At>) -> Result<String> {
        let mut paperboard = Paperboard::connect(computer, BY).await?;
        let panels = paperboard.panels().await?;
        let is_one = steps.len() == 1;
        // What can be known to be wrong is said before anything is done
        let of = steps.iter().map(|step| Ok(split(&panels, &step.block)?.0.clone())).collect::<Result<Vec<_>>>()?;
        let mut asked = of.clone();
        asked.sort_by(|one, other| one.id.cmp(&other.id));
        asked.dedup_by(|one, other| one.id == other.id);
        let offers = paperboard.offers(&asked).await;
        let mut ready = Vec::new();
        for (place, (step, panel)) in steps.iter().zip(of).enumerate() {
            let check = || -> Result<_> {
                let offered = offers.iter().find(|own| own.info.id == panel.id).context("no answer")?;
                let (block, name) = offered.find(split(&panels, &step.block)?.1)?;
                self.may_run(&step.block, block, tool, is_one)?;
                self.may_give(&step.inputs, &block.inputs)?;
                if !is_one {
                    step.inputs.values().try_for_each(|value| check_steps(value, place))?;
                }
                Ok((block, name))
            };
            let found = check();
            let (block, name) = if is_one { found? } else { found.with_context(|| format!("Nothing was run, as step {} can't be", place + 1))? };
            ready.push((panel, block, name));
        }
        if tool == "run_dangerous_block" && !ready.iter().any(|(_, block, _)| block.dangerous) {
            bail!("{} dangerous. Use run_block.", if is_one { format!("{} isn't", steps[0].block) } else { "None of these is".into() });
        }

        let mut gave = Vec::new();
        for (place, (step, (panel, block, name))) in steps.iter().zip(ready).enumerate() {
            let now = if is_one { step.block.clone() } else { format!("step {} of {}, {}", place + 1, steps.len(), step.block) };
            tell.send_modify(|at| at.now.clone_from(&now));
            let far = |done: f64| tell.send_modify(|at| at.now = format!("{now}, {:.0}%", done * 100.));
            let went = async {
                let mut inputs = if is_one { step.inputs.clone() } else { fill(&step.inputs, &gave)? };
                self.may_give(&inputs, &block.inputs)?;
                open_files(&mut inputs, &block.inputs, paperboard.here())?;
                paperboard.ask_one(panel, want(&step.block, block, name, inputs)?, far).await
            };
            match went.await {
                Ok(given) => {
                    self.keep_files(&given);
                    gave.push(given);
                }
                Err(why) if is_one => return Err(why),
                Err(why) => {
                    let mut out = format!("Step {} ({}) failed: {why:#}", place + 1, step.block);
                    if place + 1 < steps.len() {
                        out += "\nWhat's after it wasn't run.";
                    }
                    if place > 0 {
                        _ = write!(out, "\nThis was done before it, and stays:\n{}", tell_all(steps, gave));
                    }
                    bail!(capped(out, LONGEST));
                }
            }
        }
        Ok(match gave.pop() {
            Some(given) if is_one => present(given, if tool == "read_block" { "There's nothing." } else { "Done." }, LONGEST),
            last => tell_all(steps, gave.into_iter().chain(last).collect()),
        })
    }

    /// Whether a tool may run a block, by itself or as one of several steps.
    fn may_run(&self, id: &str, block: &Block, tool: &str, is_one: bool) -> Result<()> {
        let needs = if block.kind == Kind::Command { runs(block) } else { "read_block" };
        match block.kind {
            Kind::Event => bail!("{id} is an event, which can't be run. A script listens to it: see script_guide."),
            Kind::Command if tool == "read_block" => bail!("{id} is a command. Run it with {needs}."),
            Kind::Command if block.dangerous && tool != needs => {
                bail!("{id} is dangerous: it can't be undone. Run it with run_dangerous_block, and only when the user asked for exactly this.")
            }
            Kind::Value | Kind::Type if is_one && tool != needs => bail!("{id} doesn't do anything. Read it with read_block."),
            _ => {}
        }
        // One tool is no way around what the user didn't allow of another
        let is_allowed = self.limits.as_ref().is_none_or(|own| own.tools.contains(&needs));
        ensure!(is_allowed, "The user didn't allow this app to use {needs}, which {id} needs.");
        Ok(())
    }

    /// One that's elsewhere passes on only files that blocks gave it. Any on the disk could be read by its path otherwise.
    pub fn may_give(&self, inputs: &Map<String, Value>, fields: &[Field]) -> Result<()> {
        let Some(Limits { files, .. }) = &self.limits else { return Ok(()) };
        let given = inputs.values().flat_map(files_in).find(|file| !files.borrow().contains(&(file.computer.clone(), file.path.clone())));
        let path = by_path(fields).filter_map(|key| inputs.get(key)?.as_str()).find(|text| step_in(text).is_none()).map(String::from);
        let name = given.map(|file| file.name).or(path);
        name.map_or(Ok(()), |name| bail!("No block gave you the file {name}. Read one that does, and pass on what it gives."))
    }

    fn keep_files(&self, given: &Value) {
        if let Some(Limits { files, .. }) = &self.limits {
            files.borrow_mut().extend(files_in(given).into_iter().map(|file| (file.computer, file.path)));
        }
    }
}

fn still(id: u32, at: &watch::Receiver<At>) -> String {
    format!("It still goes on: {}. Call wait_for_run with run-{id} for how it ends.", at.borrow().now)
}

fn want(id: &str, block: &Block, name: String, mut inputs: Map<String, Value>) -> Result<BlockWant> {
    Ok(match block.kind {
        Kind::Command => BlockWant::Run { block: name, inputs },
        Kind::Type => {
            let field = inputs.get("field").and_then(Value::as_str).unwrap_or_default().to_string();
            if !block.fields.iter().any(|own| own.key == field && own.asked) {
                let all: Vec<_> = block.fields.iter().filter(|own| own.asked).map(|own| own.key.as_str()).collect();
                ensure!(!all.is_empty(), "{id} is a type: what others give and take. search_blocks with it finds those.");
                bail!("Say which `field` of {id} to read, and of which `value`. Its fields are: {}.", all.join(", "));
            }
            BlockWant::Field { block: name, field, value: inputs.remove("value").unwrap_or_default() }
        }
        _ => BlockWant::Read { block: name, inputs },
    })
}

/// The step that `$1` is the answer of. With two signs it's only text.
fn step_in(text: &str) -> Option<usize> {
    let number = text.strip_prefix('$')?;
    number.bytes().all(|own| own.is_ascii_digit()).then(|| number.parse().ok())?
}

fn check_steps(value: &Value, place: usize) -> Result<()> {
    match value {
        Value::String(text) => match step_in(text) {
            Some(step) if !(1..=place).contains(&step) => {
                bail!("{text} is what an earlier step gave, and there's no such step. For the text itself, write ${text}")
            }
            _ => Ok(()),
        },
        Value::Array(all) => all.iter().try_for_each(|own| check_steps(own, place)),
        Value::Object(all) => all.values().try_for_each(|own| check_steps(own, place)),
        _ => Ok(()),
    }
}

fn fill(inputs: &Map<String, Value>, gave: &[Value]) -> Result<Map<String, Value>> {
    inputs.iter().map(|(key, value)| Ok((key.clone(), filled(value, gave)?))).collect()
}

fn filled(value: &Value, gave: &[Value]) -> Result<Value> {
    Ok(match value {
        Value::String(text) => match step_in(text) {
            Some(step) => {
                let given = gave.get(step - 1).filter(|given| !given.is_null());
                given.with_context(|| format!("step {step} gave nothing to use"))?.clone()
            }
            None => text.strip_prefix('$').filter(|own| step_in(own).is_some()).unwrap_or(text).into(),
        },
        Value::Array(all) => all.iter().map(|own| filled(own, gave)).collect::<Result<_>>()?,
        Value::Object(all) => fill(all, gave)?.into(),
        other => other.clone(),
    })
}

/// What each step gave, none so long that the others don't fit.
fn tell_all(steps: &[Step], gave: Vec<Value>) -> String {
    let most = LONGEST / gave.len().max(1);
    let lines =
        gave.into_iter().zip(steps).enumerate().map(|(place, (given, step))| format!("{}. {}: {}", place + 1, step.block, present(given, "Done.", most)));
    lines.collect::<Vec<_>>().join("\n")
}

fn files_in(value: &Value) -> Vec<BlockFile> {
    match value {
        Value::Object(all) => match BlockFile::deserialize(value) {
            Ok(file) => vec![file],
            Err(_) => all.values().flat_map(files_in).collect(),
        },
        Value::Array(all) => all.iter().flat_map(files_in).collect(),
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tokio::{
        sync::oneshot,
        task::{LocalSet, yield_now},
    };

    use paper::blocks::field;

    use super::*;

    fn agent(limits: Option<Limits>, patience: u64) -> Agent {
        Agent { limits, patience: Duration::from_millis(patience), runs: RefCell::default(), last: Cell::new(0) }
    }

    #[test]
    fn a_step_uses_what_was_given_before_it() {
        let inputs = json!({ "server": "$1", "deep": [{ "own": "$2" }], "price": "$$5", "text": "costs $1" });
        let inputs = inputs.as_object().unwrap();
        assert!(inputs.values().all(|own| check_steps(own, 2).is_ok()) && !inputs.values().all(|own| check_steps(own, 1).is_ok()));
        assert!(check_steps(&json!("$0"), 3).is_err());
        let given = fill(inputs, &[json!("s-1"), json!({ "a": 1 })]).unwrap();
        assert_eq!(Value::from(given), json!({ "server": "s-1", "deep": [{ "own": { "a": 1 } }], "price": "$5", "text": "costs $1" }));
        assert!(fill(inputs, &[Value::Null, json!(2)]).is_err());
    }

    #[test]
    fn one_from_elsewhere_passes_on_only_files_that_it_was_given() {
        let file = |path: &str| json!({ "name": "a", "type": "text/plain", "size": 1, "path": path, "computer": "c" });
        let gives = |path: &str| json!({ "all": [{ "own": file(path) }] }).as_object().unwrap().clone();
        let own = agent(Some(Limits { tools: vec!["run_block"], files: RefCell::default() }), 0);
        own.keep_files(&json!([file("/drive/a")]));
        assert!(own.may_give(&gives("/drive/a"), &[]).is_ok() && own.may_give(&gives("/home/b"), &[]).is_err());
        assert!(agent(None, 0).may_give(&gives("/home/b"), &[]).is_ok());
        // Nor one by its path alone, which only whoever is here can give
        let (path, fields) = (json!({ "file": "/drive/a" }).as_object().unwrap().clone(), [field("file", "file"), field("icon", "image")]);
        assert!(own.may_give(&path, &fields).is_err() && agent(None, 0).may_give(&path, &fields).is_ok());
        assert!(own.may_give(json!({ "icon": "$1" }).as_object().unwrap(), &fields).is_ok(), "an earlier step gave it");
    }

    #[tokio::test]
    async fn what_takes_long_goes_on_after_its_call() {
        let on = async {
            let own = agent(None, 50);
            let begin = || {
                let ((tell, at), (go, going)) = (watch::channel(At { now: "it, 62%".into(), ended: None }), oneshot::channel::<()>());
                let work = async move {
                    going.await.unwrap();
                    tell.send_modify(|at| at.ended = Some(Ok("it's over".into())));
                };
                (at, work, go)
            };
            let (at, work, go) = begin();
            assert!(own.go_on(at, work).await.unwrap().starts_with("It still goes on: it, 62%. Call wait_for_run with run-1"));
            assert!(own.wait("run-1", false).await.unwrap().contains("run-1"));
            go.send(()).unwrap();
            assert_eq!(own.wait("run-1", false).await.unwrap(), "it's over");
            assert!(own.wait("run-1", false).await.is_err());

            let (at, work, go) = begin();
            assert!(own.go_on(at, work).await.unwrap().contains("run-2"));
            own.wait("run-2", true).await.unwrap();
            yield_now().await;
            assert!(go.is_closed());

            // A call that's given up while it's waited for takes its work along
            let (at, work, go) = begin();
            assert!(timeout(Duration::from_millis(5), own.go_on(at, work)).await.is_err());
            yield_now().await;
            assert!(go.is_closed());
        };
        LocalSet::new().run_until(on).await;
    }
}
