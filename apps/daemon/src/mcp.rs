//! `papercrane mcp`: every panel's blocks, for an AI app. The app starts it and speaks MCP with it, one
//! JSON message to a line.
//!
//! Its tools are made from what panels offer, so a new block is there at once. What a client can let an
//! agent do unasked is told apart by tool: looking, reading, running, and running what can't be undone.
//!
//! Each call connects to Papercrane anew. Papercrane stops what was asked over a connection when that
//! ends, so a call that's cancelled is just dropped, and nothing is left when Papercrane restarts. What
//! takes longer than a call can is kept by its `Agent`.
use std::{
    cell::RefCell,
    cmp::Reverse,
    collections::{BTreeSet, HashMap},
    fmt::Write as _,
    io::{self, Write as _},
    path::Path,
    rc::Rc,
    time::Duration,
};

use anyhow::{Context, Result, anyhow, bail, ensure};
use paper::{
    ComputerInfo, Control, Frame, FrameKind, Loss, Opening, PROTOCOL, PanelInfo, SETTINGS, as_is,
    blocks::{Block, BlockAnswer, BlockAsk, BlockFile, BlockNews, BlockWant, Choice, Field, Kind, Offer, PAPERBOARD, Project, item},
    link::{self, Sender},
    place,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::mpsc,
    task::{AbortHandle, spawn_local},
    time::{Instant, timeout_at},
};

use crate::{
    doing::{Agent, Step, or_in_text},
    making, own_panels,
};

/// The versions of MCP that this speaks, which are the same in what's used here. The newest is first.
const VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
/// How long panels have to say what they offer, which may start them.
const WAIT: Duration = Duration::from_secs(30);
/// How long a new panel has to show something, and then for what it gets first, such as from the web.
const SHOWS: Duration = Duration::from_secs(10);
const SETTLES: Duration = Duration::from_secs(2);
/// How long nothing has to change after something in a panel was used, and how long at most.
const QUIET: Duration = Duration::from_millis(500);
const LONG: Duration = Duration::from_secs(10);
/// How many blocks a search finds, and how many a list of one panel's has.
const HITS: usize = 10;
const LISTED: usize = 150;
/// How many projects of a panel, and how many choices, are named.
const NAMED: usize = 12;
const CHOICES: usize = 100;
/// The most characters of an answer.
pub const LONGEST: usize = 20_000;

/// What panels hear that it's asked by.
pub const BY: &str = "mcp";

/// Some apps read only the first 512 characters.
const INSTRUCTIONS: &str = "Paperboard runs panels (game servers, file sync, terminals and more) on the user's computers. \
    They and Paperboard itself offer blocks: find them with search_blocks, then use read_block, run_block and run_dangerous_block. \
    Ask here about Paperboard and its computers too, not in a shell. \
    What should happen later, repeatedly or whenever something else does takes a script: begin with script_guide. \
    To make the user a panel of their own, something to look at and press, begin with panel_guide.\n\
    Times and durations are in milliseconds.";

/// Until the app closes its end.
pub async fn run() -> Result<()> {
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let running: Rc<RefCell<HashMap<String, AbortHandle>>> = Rc::default();
    let agent = Agent::here();
    while let Some(line) = lines.next_line().await? {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            say(&failure(&Value::Null, -32700, "This line isn't JSON."))?;
            continue;
        };
        let (id, method) = (message["id"].clone(), message["method"].as_str().unwrap_or_default().to_string());
        if method == "notifications/cancelled" {
            if let Some(call) = running.borrow_mut().remove(&message["params"]["requestId"].to_string()) {
                call.abort();
            }
        } else if method.is_empty() || !(id.is_null() || id.is_string() || id.is_number()) {
            say(&failure(&Value::Null, -32600, "This isn't a request."))?;
        } else if !id.is_null() {
            let name = id.to_string();
            if running.borrow().contains_key(&name) {
                say(&failure(&id, -32600, "A request with this ID is still running."))?;
                continue;
            }
            let (ended, own, agent) = (running.clone(), name.clone(), agent.clone());
            let call = spawn_local(async move {
                let answer = answer(&agent, &method, &message["params"]).await;
                ended.borrow_mut().remove(&own);
                // quiet: when nobody reads anymore, the other end closes too
                let _ = say(&match answer {
                    Some(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
                    None => failure(&id, -32601, &format!("There's no method {method}.")),
                });
            });
            running.borrow_mut().insert(name, call.abort_handle());
        }
    }
    Ok(())
}

/// The one whose blocks are Paperboard's own.
fn itself() -> PanelInfo {
    PanelInfo { id: PAPERBOARD.into(), name: as_is("Paperboard"), ..Default::default() }
}

fn say(message: &Value) -> io::Result<()> {
    let mut out = io::stdout().lock();
    writeln!(out, "{message}")?;
    out.flush()
}

pub fn failure(id: &Value, code: i32, why: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": why } })
}

pub async fn answer(agent: &Rc<Agent>, method: &str, params: &Value) -> Option<Value> {
    Some(match method {
        "initialize" => {
            let version = VERSIONS.into_iter().find(|version| params["protocolVersion"] == *version).unwrap_or(VERSIONS[0]);
            json!({
                "protocolVersion": version,
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "paperboard", "title": "Paperboard", "version": env!("CARGO_PKG_VERSION") },
                "instructions": INSTRUCTIONS,
            })
        }
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tools() }),
        "tools/call" => {
            let answer = call(agent, params["name"].as_str().unwrap_or_default(), &params["arguments"]).await;
            let (text, failed) = answer.map_or_else(|error| (format!("{error:#}"), true), |text| (text, false));
            json!({ "content": [{ "type": "text", "text": text }], "isError": failed })
        }
        _ => return None,
    })
}

pub fn tools() -> Value {
    let block = json!({ "type": "string", "description": "Its ID, as search_blocks shows it." });
    let inputs = json!({ "type": "object", "description": "By input." });
    let computer = json!({ "type": "string", "description": "Its name or ID. This one by default." });
    let uses = |name: &str, description: &str, hints: Value| {
        let properties = json!({ "block": block, "inputs": inputs, "computer": computer });
        let mut schema = json!({ "type": "object", "properties": properties });
        if name == "read_block" {
            schema["required"] = json!(["block"]);
        } else {
            schema["properties"]["steps"] = json!({ "type": "array", "items": { "type": "object", "required": ["block"], "properties": { "block": { "type": "string" }, "inputs": { "type": "object" } } } });
        }
        json!({ "name": name, "description": description, "annotations": hints, "inputSchema": schema })
    };
    json!([
        {
            "name": "search_blocks",
            "description": "Find what Paperboard can do. Panels and Paperboard itself offer blocks: \
                commands do something, values are read, scripts listen to events, types say what these take and give. With nothing: the computers and panels. \
                With `query`: blocks that match. With `panel`: all of its. With `block`: what its inputs can be now, for those with a *.",
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
            "inputSchema": { "type": "object", "properties": {
                "query": { "type": "string", "description": "Words." },
                "panel": { "type": "string" },
                "block": { "type": "string", "description": "IDs, with commas between." },
                "inputs": { "type": "object", "description": "With `block`: known ones, for choices that depend on them." },
                "computer": computer,
            } },
        },
        uses(
            "read_block",
            "Read a value.",
            json!({ "readOnlyHint": true }),
        ),
        uses(
            "run_block",
            "Run a command that isn't dangerous. Or, with `steps` in place of `block`, several commands and values in order, until one fails. \
                `\"$1\"` as an input is what step 1 gave.",
            json!({ "readOnlyHint": false, "destructiveHint": false }),
        ),
        uses(
            "run_dangerous_block",
            "Run a command that's marked dangerous: it deletes for good, or runs whatever it's given. Only when the user asked for exactly this. Among `steps`, one dangerous is enough.",
            json!({ "readOnlyHint": false, "destructiveHint": true }),
        ),
        {
            "name": "wait_for_run",
            "description": "How a command that takes long ends, or how far it is.",
            "annotations": { "readOnlyHint": false, "destructiveHint": false },
            "inputSchema": { "type": "object", "required": ["run"], "properties": {
                "run": { "type": "string", "description": "Such as run-1." },
                "stop": { "type": "boolean", "description": "Stop it instead." },
            } },
        },
        {
            "name": "script_guide",
            "description": "How a script uses blocks. Read it before writing one.",
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
            "inputSchema": { "type": "object", "properties": {} },
        },
        {
            "name": "add_script",
            "description": "Have Paperboard keep a script that goes on. It's added turned off. Run short ones yourself.",
            "annotations": { "readOnlyHint": false, "destructiveHint": true, "openWorldHint": false },
            "inputSchema": { "type": "object", "required": ["title", "icon", "description", "file", "code", "model", "agent"], "properties": {
                "title": { "type": "string" },
                "icon": { "type": "string", "description": "An emoji or Material Symbol, such as waving_hand." },
                "description": { "type": "string", "description": "What it does." },
                "file": { "type": "string", "description": "Such as greet.ts" },
                "code": { "type": "string" },
                "model": { "type": "string", "description": "The one you are." },
                "agent": { "type": "string", "description": "The app you run in." },
                "computer": computer,
            } },
        },
        {
            "name": "panel_guide",
            "description": "Read it before start_panel.",
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
            "inputSchema": { "type": "object", "properties": {} },
        },
        {
            "name": "start_panel",
            "description": "Write a small working TypeScript panel into a new folder.",
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "openWorldHint": false },
            "inputSchema": { "type": "object", "required": ["folder", "id", "name"], "properties": {
                "folder": { "type": "string", "description": "A full path, new or empty." },
                "id": { "type": "string", "description": "Such as local.notes. Permanent." },
                "name": { "type": "string" },
                "description": { "type": "string" },
            } },
        },
        {
            "name": "import_panel",
            "description": "Add a built panel on this computer, or replace the one added before, and see what its page shows. \
                It can do all that the user's account can, so only import what the user asked for and whose code you know.",
            "annotations": { "readOnlyHint": false, "destructiveHint": true },
            "inputSchema": { "type": "object", "required": ["path"], "properties": {
                "path": { "type": "string", "description": "Its folder's or .zip's, in full." },
            } },
        },
        {
            "name": "use_panel",
            "description": "Try an uploaded panel as a person would, and see what it shows. Each call opens a new window. What's done is real.",
            "annotations": { "readOnlyHint": false, "destructiveHint": true },
            "inputSchema": { "type": "object", "required": ["panel", "steps"], "properties": {
                "panel": { "type": "string", "description": "Its ID." },
                "steps": { "type": "array", "items": { "type": "object", "properties": {
                    "on": { "type": "string", "description": "Words of what's pressed or filled." },
                    "in": { "type": "string", "description": "Words around it, if there are several." },
                    "value": { "description": "What's typed or chosen." },
                    "wait": { "type": "number", "description": "Seconds to wait." },
                } } },
            } },
        },
    ])
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Args {
    query: String,
    panel: String,
    block: String,
    #[serde(deserialize_with = "or_in_text")]
    inputs: Map<String, Value>,
    computer: String,
    path: String,
    folder: String,
    id: String,
    name: String,
    description: String,
    title: String,
    icon: String,
    file: String,
    code: String,
    model: String,
    agent: String,
    steps: Vec<Value>,
    run: String,
    stop: bool,
}

async fn call(agent: &Rc<Agent>, tool: &str, args: &Value) -> Result<String> {
    let args = if args.is_null() { Args::default() } else { Args::deserialize(args)? };
    match tool {
        "search_blocks" => search(agent, args).await,
        "read_block" | "run_block" | "run_dangerous_block" => {
            let mut steps = args.steps.iter().map(Step::deserialize).collect::<Result<Vec<_>, _>>().context("a step has a `block`, and its `inputs`")?;
            if !args.block.is_empty() {
                ensure!(steps.is_empty(), "Give either a `block` or `steps`.");
                steps.push(Step { block: args.block, inputs: args.inputs });
            }
            agent.does(tool, steps, args.computer).await
        }
        "wait_for_run" => agent.wait(&args.run, args.stop).await,
        "script_guide" => Ok(making::SCRIPTS.into()),
        "panel_guide" => Ok(making::GUIDE.into()),
        "start_panel" => making::start(Path::new(&args.folder), &args.id, &args.name, &args.description),
        "import_panel" => import(&args.path).await,
        "add_script" => add_script(args).await,
        "use_panel" => use_panel(&args.panel, args.steps).await,
        _ => bail!("There's no tool {tool}."),
    }
}

async fn search(agent: &Agent, args: Args) -> Result<String> {
    agent.may_give(&args.inputs, &[])?;
    let mut at = Paperboard::connect(&args.computer, BY).await?;
    let mut panels = at.panels().await?;
    if !args.block.is_empty() {
        return in_full(&mut at, &panels, &args).await;
    }
    if !args.panel.is_empty() {
        panels = vec![named(&panels, &args.panel)?.clone()];
    }
    let all = at.offers(&panels).await;
    Ok(match (args.query.is_empty(), args.panel.is_empty()) {
        (true, true) => overview(&at, &all),
        _ => list(&at, &all, &args.query),
    })
}

/// Adds a panel, and says what a window would show of it.
async fn import(path: &str) -> Result<String> {
    let mut at = Paperboard::connect("", BY).await?;
    let want = BlockWant::Run { block: "import-panel".into(), inputs: [("path".to_string(), json!(path))].into_iter().collect() };
    let id = at.ask_one(itself(), want, |_| {}).await?;
    let id = id.as_str().context("no ID")?;
    let (shown, printed) = at.look(id, Vec::new()).await?;
    match shown {
        Ok(page) => Ok(present(format!("{id} is in Paperboard. {page}{printed}").into(), "", LONGEST)),
        Err(why) => bail!("{id} is in Paperboard, but its page doesn't open: {why:#}{printed}"),
    }
}

/// Uses a panel that someone made, and says what a window shows then. Others have blocks, which say what's dangerous.
async fn use_panel(id: &str, steps: Vec<Value>) -> Result<String> {
    let mut at = Paperboard::connect("", BY).await?;
    let known = at.one_of(itself(), "panels", id).await?;
    ensure!(known["uploaded"] == true, "This is only for panels that were uploaded. Use the blocks of {id}.");
    let (shown, printed) = at.look(id, steps).await?;
    match shown {
        Ok(page) => Ok(present(format!("{page}{printed}").into(), "", LONGEST)),
        Err(why) => bail!("{why:#}{printed}"),
    }
}

/// Has Paperboard keep a script, which is for someone to start once what it needs is there.
async fn add_script(args: Args) -> Result<String> {
    let wants = [
        ("title", &args.title),
        ("icon", &args.icon),
        ("description", &args.description),
        ("file", &args.file),
        ("code", &args.code),
        ("model", &args.model),
        ("agent", &args.agent),
    ];
    for (name, value) in wants {
        ensure!(!value.trim().is_empty(), "Say its {name}.");
    }
    let mut at = Paperboard::connect(&args.computer, BY).await?;
    let panel = named(&at.panels().await?, SETTINGS)?.clone();
    let by = format!("{} · {}", args.model.trim(), args.agent.trim());
    let inputs = [("title", args.title), ("icon", args.icon), ("description", args.description), ("file", args.file), ("code", args.code), ("made-by", by)];
    let inputs = inputs.into_iter().map(|(key, value)| (key.to_string(), json!(value))).collect();
    let want = BlockWant::Run { block: "add-script".into(), inputs };
    let id = at.ask_one(panel.clone(), want, |_| {}).await?;
    let id = id.as_str().context("no ID")?;
    let known = at.one_of(panel, "scripts", id).await?;
    let folder = known["folder"].as_str().context("no folder")?;
    Ok(format!(
        "Added {id}, which is off. It's in {folder}: install what it needs there. \
        Then start it with run_block {SETTINGS}:start-script {{\"script\": \"{id}\"}}, which says whether it runs. \
        After you change its files, use {SETTINGS}:restart-script."
    ))
}

/// The tool that runs a command.
pub fn runs(block: &Block) -> &'static str {
    if block.dangerous { "run_dangerous_block" } else { "run_block" }
}

/// Papercrane, for as long as one call takes, and what's asked of panels on one computer.
pub struct Paperboard {
    /// What asks, for the panels that are asked.
    by: &'static str,
    sender: Sender,
    frames: mpsc::UnboundedReceiver<Frame>,
    /// This one first.
    computers: Vec<ComputerInfo>,
    /// Where in `computers` the one is that's asked.
    computer: usize,
    /// The next view's number.
    views: u64,
    asks: u32,
    lines: Vec<Line>,
}

struct Line {
    view: u64,
    panel: PanelInfo,
    /// What's said once it's there.
    waiting: Option<Vec<Frame>>,
}

/// A panel's page, as a window would have it.
struct Page {
    view: u64,
    root: Value,
    /// The passing ones that it gave.
    notes: Vec<String>,
}

/// What a panel offers, or why that isn't known.
pub struct Offered {
    pub info: PanelInfo,
    pub offer: Result<Offer, String>,
}

/// Why nothing more is heard.
pub enum Ended {
    /// It won't be heard again either.
    Failed(String),
    /// Papercrane is gone, such as for an update.
    Stopped,
}

impl Paperboard {
    pub async fn connect(computer: &str, by: &'static str) -> Result<Self> {
        let home = place::home()?;
        let (sender, mut reader) =
            link::connect(&place::socket(&home)).await.map_err(|_| anyhow!("Paperboard isn't running on this computer. Open it, then try again."))?;
        let (forward, frames) = mpsc::unbounded_channel();
        // Waiting for the next one can be given up halfway, which reading can't
        spawn_local(async move {
            while let Ok(Some(frame)) = reader.next().await {
                if forward.send(frame).is_err() {
                    break;
                }
            }
        });
        sender.send(Frame::json(FrameKind::Control, 0, &Control::HelloApp { protocol: PROTOCOL, pass: String::new(), again: String::new() }));
        let mut own = Self { by, sender, frames, computers: Vec::new(), computer: 0, views: 0, asks: 0, lines: Vec::new() };
        while own.computers.is_empty() {
            match own.frames.recv().await.context("Paperboard stopped.")?.read_json()? {
                Control::Welcome { views, .. } => own.views = views,
                Control::Computers { own: this, others } => own.computers = [this].into_iter().chain(others).collect(),
                Control::Refused { why, .. } => bail!("{why}"),
                _ => {}
            }
        }
        if !computer.is_empty() {
            let all = &own.computers;
            let is = |place: &usize| all[*place].id == computer || all[*place].name.to_lowercase() == computer.to_lowercase();
            let found: Vec<usize> = (0..all.len()).filter(is).collect();
            own.computer = match found[..] {
                [one] => one,
                [] => bail!("There's no computer {computer}. There are: {}.", all.iter().map(|own| own.name.as_str()).collect::<Vec<_>>().join(", ")),
                _ => {
                    bail!("Several computers are named {computer}. Use an ID: {}.", found.iter().map(|at| all[*at].id.as_str()).collect::<Vec<_>>().join(", "))
                }
            };
        }
        Ok(own)
    }

    /// Those with blocks on the computer that's asked. Paperboard itself is the last.
    pub async fn panels(&mut self) -> Result<Vec<PanelInfo>> {
        let own = self.offers(&[itself()]).await.pop().context("no answer")?;
        let mut panels: Vec<_> = own.offer.map_err(|why| anyhow!(why))?.panels.into_iter().filter(|panel| panel.blocks).collect();
        panels.push(own.info);
        Ok(panels)
    }

    /// This computer's ID, whichever is asked.
    pub fn here(&self) -> &str {
        &self.computers[0].id
    }

    pub async fn offers(&mut self, panels: &[PanelInfo]) -> Vec<Offered> {
        let answers = self.ask(panels.iter().map(|panel| (panel.clone(), BlockWant::List)).collect(), Some(WAIT)).await;
        let read = |answer: Result<Value, String>| answer.and_then(|offer| Offer::deserialize(offer).map_err(|error| error.to_string()));
        panels.iter().zip(answers).map(|(info, answer)| Offered { info: info.clone(), offer: read(answer) }).collect()
    }

    /// Asks panels all of this at once. The answers are in the same order.
    pub async fn ask(&mut self, wants: Vec<(PanelInfo, BlockWant)>, wait: Option<Duration>) -> Vec<Result<Value, String>> {
        self.ask_all(wants, wait, |_| {}).await
    }

    /// Asks for one thing, however long it takes. `far` hears how far that is, from 0 to 1.
    pub async fn ask_one(&mut self, panel: PanelInfo, want: BlockWant, far: impl Fn(f64)) -> Result<Value> {
        self.ask_all(vec![(panel, want)], None, far).await.pop().context("no answer")?.map_err(|why| anyhow!(why))
    }

    /// The one with this ID, of all that a value has. Nothing when it isn't there.
    async fn one_of(&mut self, panel: PanelInfo, value: &str, id: &str) -> Result<Value> {
        let mut all = self.ask_one(panel, BlockWant::Read { block: value.into(), inputs: Map::new() }, |_| {}).await?;
        Ok(all.as_array_mut().into_iter().flatten().find(|own| own["id"] == id).map(Value::take).unwrap_or_default())
    }

    async fn ask_all(&mut self, wants: Vec<(PanelInfo, BlockWant)>, wait: Option<Duration>, far: impl Fn(f64)) -> Vec<Result<Value, String>> {
        let first = self.asks;
        self.asks += wants.len() as u32;
        let mut answers: Vec<Option<Result<Value, String>>> = vec![None; wants.len()];
        let mut asked = Vec::new();
        for (ask, (panel, want)) in (first..).zip(wants) {
            let place = self.lines.iter().position(|line| line.panel.id == panel.id).unwrap_or_else(|| self.open(panel));
            let line = &mut self.lines[place];
            let frame = Frame::json(FrameKind::View, line.view, &BlockAsk { ask, lang: "en".into(), want });
            asked.push(line.view);
            match &mut line.waiting {
                Some(waiting) => waiting.push(frame),
                None => self.sender.send(frame),
            }
        }
        let until = wait.map(|wait| Instant::now() + wait);
        while answers.iter().any(Option::is_none) {
            let next = match until {
                Some(until) => timeout_at(until, self.frames.recv()).await,
                None => Ok(self.frames.recv().await),
            };
            let why = match next {
                Ok(Some(frame)) if frame.kind == FrameKind::View => {
                    if let Ok(BlockAnswer { ask, news }) = frame.read_json()
                        && let Some(answer @ None) = ask.checked_sub(first).and_then(|place| answers.get_mut(place as usize))
                    {
                        *answer = match news {
                            BlockNews::Progress { done } => {
                                far(done);
                                None
                            }
                            BlockNews::Happened { value } | BlockNews::Done { value } => Some(Ok(value)),
                            BlockNews::Failed { why } => Some(Err(why)),
                        };
                    }
                    continue;
                }
                Ok(Some(frame)) => {
                    if let Some((view, why)) = self.hear(&frame) {
                        answers
                            .iter_mut()
                            .zip(&asked)
                            .filter(|(answer, at)| answer.is_none() && **at == view)
                            .for_each(|(answer, _)| *answer = Some(Err(why.clone())));
                    }
                    continue;
                }
                Ok(None) => "Paperboard stopped.",
                Err(_) => "It didn't answer.",
            };
            answers.iter_mut().filter(|answer| answer.is_none()).for_each(|answer| *answer = Some(Err(why.into())));
        }
        answers.into_iter().flatten().collect()
    }

    /// Hands over what's told until that can't go on. A computer that's away for a while is waited for.
    pub async fn listen(&mut self, panel: PanelInfo, want: BlockWant, mut heard: impl FnMut(Value) -> Result<()>) -> Result<Ended> {
        let (name, view) = (panel.name_in("en").to_string(), self.views);
        self.views += 1;
        self.open_line(view, &panel.id);
        while let Some(frame) = self.frames.recv().await {
            if (frame.kind, frame.view) == (FrameKind::View, view) {
                match frame.read_json::<BlockAnswer>()?.news {
                    BlockNews::Happened { value } => heard(value)?,
                    BlockNews::Failed { why } => return Ok(Ended::Failed(why)),
                    _ => {}
                }
                continue;
            }
            match frame.read_json() {
                // Again each time that it's back
                Ok(Control::OpenView(own)) if own.view == view => {
                    self.sender.send(Frame::json(FrameKind::View, view, &BlockAsk { ask: 0, lang: "en".into(), want: want.clone() }));
                }
                Ok(Control::ViewLost { view: lost, why: why @ Loss::NoPanel }) if lost == view => {
                    return Ok(Ended::Failed(why.say("en", &name, &self.computers[self.computer].name).0));
                }
                _ => {}
            }
        }
        Ok(Ended::Stopped)
    }

    /// What a panel's page shows after these steps, and what its program printed meanwhile.
    async fn look(&mut self, panel: &str, steps: Vec<Value>) -> Result<(Result<String>, String)> {
        let log = place::home()?.join("logs").join(format!("{panel}.log"));
        let before = std::fs::metadata(&log).map_or(0, |own| own.len());
        let shown = self.go_through(panel, steps).await;
        let printed = own_panels::said_since(&log, before);
        Ok((shown, if printed.is_empty() { printed } else { format!("\n\nIt printed:\n{printed}") }))
    }

    async fn go_through(&mut self, panel: &str, steps: Vec<Value>) -> Result<String> {
        let view = self.views;
        self.views += 1;
        self.sender.send(Frame::json(
            FrameKind::Control,
            0,
            &Control::OpenView(Opening { view, panel: panel.into(), lang: "en".into(), ..Default::default() }),
        ));
        let mut page = Page { view, root: Value::Null, notes: Vec::new() };
        self.watch(&mut page, SHOWS, SHOWS).await?;
        ensure!(!page.root.is_null(), "it showed nothing for {} seconds.", SHOWS.as_secs());
        self.watch(&mut page, SETTLES, SETTLES).await?;
        for (place, step) in steps.iter().enumerate() {
            if let Some(wait) = step["wait"].as_f64() {
                let wait = Duration::from_secs_f64(wait.clamp(0., 120.));
                self.watch(&mut page, wait, wait).await?;
                continue;
            }
            let (on, value) =
                making::used(&page.root, &making::Step::deserialize(step)?).with_context(|| format!("Step {} wasn't done, nor what's after it", place + 1))?;
            self.sender.send(Frame::json(FrameKind::View, view, &json!({ "is": "act", "on": on, "value": value })));
            self.watch(&mut page, QUIET, LONG).await?;
        }
        self.sender.send(Frame::json(FrameKind::Control, 0, &Control::CloseView { view }));
        let notes = if page.notes.is_empty() { String::new() } else { format!("It gave {}.\n\n", page.notes.join(", and ")) };
        Ok(notes + &making::told(&page.root))
    }

    /// Takes in what a page shows, until nothing changed for so long, or it took too long. The first thing it shows ends it too.
    async fn watch(&mut self, page: &mut Page, quiet: Duration, most: Duration) -> Result<()> {
        let last = Instant::now() + most;
        let mut until = last.min(Instant::now() + quiet);
        while let Ok(frame) = timeout_at(until, self.frames.recv()).await {
            let frame = frame.context("Paperboard stopped.")?;
            if (frame.kind, frame.view) == (FrameKind::View, page.view) {
                let mut said: Value = frame.read_json()?;
                let is_first = page.root.is_null();
                match said["is"].as_str() {
                    Some("show") => page.root = said["root"].take(),
                    Some("change") => {
                        let part = said["at"].as_str().map(String::from).and_then(|at| page.root.pointer_mut(&at));
                        *part.context("it changed something that it doesn't show")? = said["to"].take();
                    }
                    Some("toast") => {
                        let text = |key: &str| said[key].as_str().unwrap_or_default().to_string();
                        let message = Some(text("message")).filter(|own| !own.is_empty()).map(|own| format!(" ({own})")).unwrap_or_default();
                        page.notes.push(format!("a {} note: {}{message}", said["variant"].as_str().unwrap_or("info"), text("title")));
                    }
                    _ => continue,
                }
                if is_first && !page.root.is_null() {
                    return Ok(());
                }
                until = last.min(Instant::now() + quiet);
            } else if let Ok(Control::ViewLost { view, why }) = frame.read_json()
                && view == page.view
            {
                bail!("{}", if let Loss::Failed { detail } = &why { detail } else { "its program ended." });
            }
        }
        Ok(())
    }

    /// Opens a line to a panel, and returns its place.
    fn open(&mut self, panel: PanelInfo) -> usize {
        self.open_line(self.views, &panel.id);
        self.lines.push(Line { view: self.views, panel, waiting: Some(Vec::new()) });
        self.views += 1;
        self.lines.len() - 1
    }

    fn open_line(&self, view: u64, panel: &str) {
        let computer = if self.computer == 0 { String::new() } else { self.computers[self.computer].id.clone() };
        let open = Opening { view, panel: panel.into(), computer, by: self.by.into(), ..Default::default() };
        self.sender.send(Frame::json(FrameKind::Control, 0, &Control::OpenView(open)));
    }

    /// What Papercrane itself says. Returns the view of a line that broke, and why.
    fn hear(&mut self, frame: &Frame) -> Option<(u64, String)> {
        match frame.read_json().ok()? {
            Control::OpenView(Opening { view, .. }) => {
                let line = self.lines.iter_mut().find(|line| line.view == view)?;
                line.waiting.take().into_iter().flatten().for_each(|frame| self.sender.send(frame));
                None
            }
            Control::ViewLost { view, why } => {
                let place = self.lines.iter().position(|line| line.view == view)?;
                let line = self.lines.remove(place);
                // It isn't tried again: whether to is for the agent to say
                self.sender.send(Frame::json(FrameKind::Control, 0, &Control::CloseView { view }));
                let (title, hint) = why.say("en", line.panel.name_in("en"), &self.computers[self.computer].name);
                let done = if line.waiting.is_some() { "Nothing was done there." } else { "What was under way there may have been done." };
                let words = [title.trim_end_matches('.'), ". ", &hint, if hint.is_empty() { "" } else { " " }, done];
                Some((view, words.concat()))
            }
            _ => None,
        }
    }
}

// Finding

/// The panel with this ID, the last part of one, or this name.
pub fn named<'a>(panels: &'a [PanelInfo], name: &str) -> Result<&'a PanelInfo> {
    let is = |panel: &&PanelInfo| {
        panel.id == name || panel.id.rsplit('.').next() == Some(name) || panel.name.values().any(|own| own.to_lowercase() == name.to_lowercase())
    };
    let all = || panels.iter().map(|panel| panel.id.as_str()).collect::<Vec<_>>().join(", ");
    panels.iter().find(is).with_context(|| format!("There's no panel {name} with blocks. There are: {}.", all()))
}

/// The panel in an ID, and the rest of it.
pub fn split<'a, 'b>(panels: &'a [PanelInfo], id: &'b str) -> Result<(&'a PanelInfo, &'b str)> {
    let (panel, entry) = id.split_once(':').with_context(|| format!("{id} isn't a block's ID. It's panel:entry, as search_blocks shows it."))?;
    Ok((named(panels, panel)?, entry))
}

impl Offered {
    /// A block and its whole name. A type is also found without its kind, as it's called in lists.
    pub fn find(&self, entry: &str) -> Result<(&Block, String)> {
        let offer = self.offer.as_ref().map_err(|why| anyhow!("{why}"))?;
        let (project, bare) = entry.split_once('/').map_or((String::new(), entry), |(project, bare)| (format!("{project}/"), bare));
        let found = [entry.to_string(), format!("{project}type.{bare}")].into_iter().find_map(|name| Some((offer.find(&name)?.0, name)));
        let hint = if project.is_empty() && !offer.projects.is_empty() { " One of a project is named panel:project/block." } else { "" };
        found.with_context(|| format!("{} has no block {entry}.{hint} Find it with search_blocks.", self.info.name_in("en")))
    }

    /// The projects that have a block, in Bot Creator.
    fn having(&self, block: &Block) -> Vec<&Project> {
        let has = |own: &&Project| !block.set.is_empty() && block.kind != Kind::Type && own.sets.contains(&block.set);
        self.offer.iter().flat_map(|offer| &offer.projects).filter(has).collect()
    }

    /// What a block can be used with, when that's not all there is.
    fn whose(&self, block: &Block) -> String {
        if block.group.is_empty() { projects(&self.having(block)) } else { format!("[only: {}]", block.group) }
    }

    /// The blocks that can be used now.
    fn blocks(&self) -> impl Iterator<Item = &Block> {
        let usable = |block: &&Block| block.set.is_empty() || block.kind == Kind::Type || !self.having(block).is_empty();
        self.offer.iter().flat_map(|offer| &offer.blocks).filter(usable)
    }

    /// How many of these words a block has, and then how well they fit.
    fn score(&self, block: &Block, words: &[&str]) -> (usize, usize) {
        let inputs: String = block.inputs.iter().map(|own| format!("{} {} ", own.key, joined(&own.choices, " "))).collect();
        let places = [
            (block.id.clone(), 4),
            (format!("{} {}", self.info.id, self.info.name_in("en")), 2),
            (self.whose(block), 2),
            (inputs, 2),
            (block.description.clone(), 1),
        ];
        let places = places.map(|(text, weight)| (text.to_lowercase(), weight));
        // Where a word begins: "server" is in "game-server", but "to" isn't in "stop"
        let has = |text: &str, word: &str| text.split(|own: char| !own.is_alphanumeric()).any(|own| own.starts_with(word.strip_suffix('s').unwrap_or(word)));
        let of = |word: &&str| places.iter().filter(|(text, _)| has(text, word)).map(|(_, weight)| weight).sum::<usize>();
        let fits: Vec<usize> = words.iter().map(of).filter(|weight| *weight > 0).collect();
        (fits.len(), fits.iter().sum())
    }
}

// Showing

fn overview(at: &Paperboard, all: &[Offered]) -> String {
    let mut out = String::new();
    if at.computers.len() > 1 {
        out += "Computers:\n";
        for (place, own) in at.computers.iter().enumerate() {
            let is = [(place == 0, ", this one"), (place == at.computer, ", which this is about"), (place > 0 && !own.online, ", away")];
            let is: String = is.into_iter().filter(|(is, _)| *is).map(|(_, words)| words).collect();
            _ = writeln!(out, "  {} (ID {}{is})", own.name, own.id);
        }
    }
    out += "Panels:\n";
    for own in all {
        let Offered { info, offer } = own;
        let (id, name, description) = (&info.id, info.name_in("en"), info.description_in("en"));
        let about = if description.is_empty() { String::new() } else { format!(": {description}") };
        _ = match offer {
            Ok(offer) => writeln!(out, "  {id} — {name}{about} ({} blocks) {}", own.blocks().count(), projects(&offer.projects.iter().collect::<Vec<_>>())),
            Err(why) => writeln!(out, "  {id} — {name}{about}. {why}"),
        };
    }
    out + "Search with `query`, or list the blocks of a `panel`."
}

fn projects(all: &[&Project]) -> String {
    let named: Vec<_> = all.iter().take(NAMED).map(|own| format!("{} \"{}\"", own.id, own.name)).collect();
    let more = if all.len() > NAMED { format!(" and {} more", all.len() - NAMED) } else { String::new() };
    if named.is_empty() { named.concat() } else { format!("[projects: {}{more}]", named.join(", ")) }
}

/// Blocks to a line each, under their panels. The best are first when they're searched.
fn list(at: &Paperboard, all: &[Offered], query: &str) -> String {
    let query = query.to_lowercase();
    let typed: Vec<&str> = query.split(|own: char| !own.is_alphanumeric()).filter(|word| !word.is_empty()).collect();
    // Short ones ("a", "to") are nearly everywhere, unless they're all there is ("ip")
    let long: Vec<&str> = typed.iter().filter(|word| word.chars().count() > 2).copied().collect();
    let sought = &if long.is_empty() { typed } else { long };
    let blocks = all.iter().flat_map(|own| own.blocks().map(move |block| (own.score(block, sought), own, block)));
    let mut found: Vec<_> = blocks.filter(|((has, _), ..)| sought.is_empty() || *has > 0).collect();
    // Those with every word, if there are any
    if found.iter().any(|((has, _), ..)| *has == sought.len()) {
        found.retain(|((has, _), ..)| *has == sought.len());
    }
    found.sort_by_key(|(score, ..)| Reverse(*score));
    let most = if sought.is_empty() { LISTED } else { HITS };
    let shown = &found[..found.len().min(most)];

    let mut out = if at.computer == 0 { String::new() } else { format!("On {}:\n", at.computers[at.computer].name) };
    let mut told = BTreeSet::new();
    for (_, own, _) in shown {
        if !told.insert(&own.info.id) {
            continue;
        }
        _ = writeln!(out, "{} — {}", own.info.id, own.info.name_in("en"));
        let here: Vec<&Block> = shown.iter().filter(|(_, by, _)| by.info.id == own.info.id).map(|(_, _, block)| *block).collect();
        let mut groups: Vec<String> = Vec::new();
        for block in &here {
            let whose = own.whose(block);
            groups.extend((block.kind != Kind::Type && !groups.contains(&whose)).then_some(whose));
        }
        for whose in groups {
            if !whose.is_empty() {
                _ = writeln!(out, "{whose}");
            }
            for (kind, title) in [(Kind::Command, "Run"), (Kind::Value, "Read"), (Kind::Event, "Events, for scripts")] {
                let of = here.iter().filter(|block| block.kind == kind && own.whose(block) == whose);
                let lines: String = of.map(|block| format!("  {}\n", line(block))).collect();
                if !lines.is_empty() {
                    _ = write!(out, " {title}:\n{lines}");
                }
            }
        }
        // Those that are used by others, or were looked for
        let types: Vec<&Block> = own.blocks().filter(|own| own.kind == Kind::Type).collect();
        let is_sought = |block: &&&Block| block.kind != Kind::Type || !sought.is_empty();
        let mut used: BTreeSet<&str> = here.iter().filter(is_sought).flat_map(|block| kinds_in(block).chain([block.id.as_str()])).collect();
        for _ in 0..2 {
            let inside: Vec<_> = types.iter().filter(|own| used.contains(own.id.as_str())).flat_map(|own| kinds_in(own)).collect();
            used.extend(inside);
        }
        let types = types.into_iter().filter(|own| used.contains(own.id.as_str()));
        let types: String = types.map(|block| format!("  {}\n", line(block))).collect();
        if !types.is_empty() {
            _ = write!(out, " Types:\n{types}");
        }
    }
    for own in all {
        if let Err(why) = &own.offer {
            _ = writeln!(out, "{}: {why}", own.info.name_in("en"));
        }
    }
    if shown.is_empty() {
        return out + "Nothing was found.";
    }
    if found.len() > most {
        _ = writeln!(out, "{} more weren't shown: say more words, or a `panel`.", found.len() - most);
    }
    let of_projects = out.contains("{project}/");
    let about = format!(
        "An ID is panel:block{}. What has a ? can be left out. What has a * is one of those that search_blocks shows with `block`.",
        if of_projects { ", with one of the projects named above it for {project}" } else { "" }
    );
    capped(out, LONGEST - about.len()) + &about
}

/// The types that a block takes and gives.
fn kinds_in(block: &Block) -> impl Iterator<Item = &str> {
    block.inputs.iter().chain(&block.fields).map(|field| item(&field.kind)).chain([item(&block.gives)])
}

/// How a block is used, and what it does.
pub fn line(block: &Block) -> String {
    let fields = |all: &[Field]| all.iter().filter(|own| !own.asked).map(field).collect::<Vec<_>>().join(", ");
    let mut out = format!("{}{}", if block.set.is_empty() || block.kind == Kind::Type { "" } else { "{project}/" }, block.entry());
    if !block.inputs.is_empty() {
        _ = write!(out, "({})", fields(&block.inputs));
    }
    if block.kind != Kind::Type && !block.gives.is_empty() {
        _ = write!(out, " → {}{}", block.gives, if block.maybe { " or nothing" } else { "" });
    }
    if block.fields.iter().any(|own| !own.asked) {
        _ = write!(out, " {{{}}}", fields(&block.fields));
    }
    if block.dangerous {
        out += " DANGEROUS";
    }
    if block.description.is_empty() { out } else { out + " — " + &block.description }
}

/// An input, or what's in a value: what it's called and what it can be.
fn field(own: &Field) -> String {
    let is_named_so = own.key == own.kind;
    let kind = match (own.min, own.max) {
        _ if !own.choices.is_empty() => joined(&own.choices, "|"),
        (Some(min), Some(max)) => format!("{min}..{max}"),
        _ => own.kind.clone(),
    };
    let usual = if own.default.is_null() { String::new() } else { format!(" = {}", own.default) };
    let (maybe, asks) = (if own.maybe || !own.default.is_null() { "?" } else { "" }, if own.asks { "*" } else { "" });
    let about = if own.description.is_empty() { String::new() } else { format!(" ({})", own.description) };
    if is_named_so { format!("{}{maybe}{asks}{about}", own.key) } else { format!("{}{maybe}{asks}: {kind}{usual}{about}", own.key) }
}

/// Each of the blocks that are named, with what its inputs can be now.
async fn in_full(at: &mut Paperboard, panels: &[PanelInfo], args: &Args) -> Result<String> {
    let mut out = Vec::new();
    for id in args.block.split(',').map(str::trim).filter(|id| !id.is_empty()) {
        // Others are still worth telling of
        out.push(describe(at, panels, id, &args.inputs).await.unwrap_or_else(|error| format!("{error:#}")));
    }
    Ok(out.join("\n\n"))
}

async fn describe(at: &mut Paperboard, panels: &[PanelInfo], id: &str, known: &Map<String, Value>) -> Result<String> {
    let (panel, entry) = split(panels, id)?;
    // The types it uses may be other panels'
    let own = at.offers(std::slice::from_ref(panel)).await.remove(0);
    let (block, name) = own.find(entry)?;
    let kinds = block.inputs.iter().map(|field| &field.kind).chain([&block.gives]);
    let others: BTreeSet<&str> = kinds.filter_map(|kind| Some(item(kind).split_once(':')?.0)).collect();
    let others: Vec<_> = panels.iter().filter(|panel| others.contains(panel.id.as_str())).cloned().collect();
    let others = at.offers(&others).await;
    let of_type = |kind: &str| {
        let (by, kind) = item(kind).split_once(':').map_or((Some(&own), item(kind)), |(by, kind)| (others.iter().find(|own| own.info.id == by), kind));
        Some((by?, by?.find(&format!("type.{kind}")).ok()?.0))
    };
    let project = name.split_once('/').map(|(project, _)| project);

    // What each input can be, or a type
    let values = |by: &Offered, kind: &Block| {
        let project = project.filter(|_| by.info.id == own.info.id).map(|project| format!("{project}/")).unwrap_or_default();
        kind.listed.then(|| (by.info.clone(), BlockWant::Values { block: format!("{project}{}", kind.entry()) }))
    };
    let mut wants = Vec::new();
    for (place, field) in block.inputs.iter().enumerate() {
        let want = if field.asks {
            let follows = field.follows.iter().all(|key| known.contains_key(key));
            let inputs =
                known.iter().filter(|(key, _)| block.inputs.iter().any(|own| own.key == **key)).map(|(key, value)| (key.clone(), value.clone())).collect();
            follows.then(|| (own.info.clone(), BlockWant::Choices { block: name.clone(), input: field.key.clone(), inputs }))
        } else {
            of_type(&field.kind).filter(|_| field.choices.is_empty()).and_then(|(by, kind)| values(by, kind))
        };
        wants.extend(want.map(|want| (place, want)));
    }
    if block.kind == Kind::Type {
        wants.extend(values(&own, block).map(|want| (usize::MAX, want)));
    }
    let (places, wants): (Vec<_>, Vec<_>) = wants.into_iter().unzip();
    let answers = at.ask(wants, Some(WAIT)).await;
    let now = |place: usize| {
        let answer = &answers[places.iter().position(|own| *own == place)?];
        Some(match answer.clone().and_then(|list| Vec::<Choice>::deserialize(list).map_err(|error| error.to_string())) {
            Ok(list) => format!("now one of: {}", choices(&list)),
            Err(why) => format!("what there is isn't known: {why}"),
        })
    };

    let kind = format!("{:?}", block.kind).to_lowercase();
    let mut out = format!("{}:{name} ({}{kind})\n", own.info.id, if block.dangerous { "dangerous " } else { "" });
    if !block.description.is_empty() {
        _ = writeln!(out, "{}", block.description);
    }
    if project.is_none() && !block.set.is_empty() && block.kind != Kind::Type {
        _ = writeln!(out, "It's of a project. {}", projects(&own.having(block)));
    }
    if !block.group.is_empty() {
        _ = writeln!(out, "Only for {}.", block.group);
    }
    if !block.inputs.is_empty() {
        out += "Inputs:\n";
    }
    for (place, field) in block.inputs.iter().enumerate() {
        let base = of_type(&field.kind).map(|(_, kind)| [kind.gives.as_str(), if kind.description.is_empty() { "" } else { ": " }, &kind.description].concat());
        let mut facts = vec![format!("{}{}", field.kind, base.map(|base| format!(" ({base})")).unwrap_or_default())];
        if !field.default.is_null() {
            facts.push(format!("{} when left out", field.default));
        }
        if !field.choices.is_empty() {
            facts.push(format!("one of: {}", joined(&field.choices, ", ")));
        }
        if field.asks && !field.follows.iter().all(|key| known.contains_key(key)) {
            facts.push(format!("what it can be depends on {}: give that in `inputs` to see it", field.follows.join(" and ")));
        }
        facts.extend(now(place));
        if field.any_value {
            facts.push("or anything else".into());
        }
        facts.extend(field.min.map(|min| format!("at least {min}")));
        facts.extend(field.max.map(|max| format!("at most {max}")));
        facts.extend(field.whole.then(|| "a whole number".into()));
        facts.extend(field.longest.map(|longest| format!("at most {longest} characters")));
        facts.extend(match field.kind.as_str() {
            "secret" => Some("as text".into()),
            "file" | "image" => Some("a file as a block gave it, or its full path on this computer".into()),
            _ => None,
        });
        _ = writeln!(out, "  {}{}: {}{}", field.key, if field.maybe { "?" } else { "" }, facts.join("; "), about(field));
    }
    let or_nothing = |maybe: bool| if maybe { " or nothing" } else { "" };
    match block.kind {
        Kind::Command if block.gives.is_empty() => _ = writeln!(out, "Run it with {}.", runs(block)),
        Kind::Command => _ = writeln!(out, "Run it with {}. It gives {}{}.", runs(block), block.gives, or_nothing(block.maybe)),
        Kind::Value => {
            _ = writeln!(
                out,
                "Read it with read_block. It's {}{}.{}",
                block.gives,
                or_nothing(block.maybe),
                if block.changes { " A script can listen to it." } else { "" }
            )
        }
        Kind::Event => out += "A script listens to it: see script_guide. Any of what it tells can be given, to hear only of that.\n",
        Kind::Type => _ = writeln!(out, "Its values are {}{}", block.gives, now(usize::MAX).map_or(".".into(), |now| format!(", {now}"))),
    }
    let given = if matches!(block.kind, Kind::Type | Kind::Event) { Some((&own, block)) } else { of_type(&block.gives) };
    if let Some((by, kind)) = given.filter(|(_, kind)| !kind.fields.is_empty()) {
        let (asked, inside): (Vec<_>, Vec<_>) = kind.fields.iter().partition(|field| field.asked);
        let has = if kind.kind == Kind::Event { "tells" } else { "has" };
        for (words, fields) in [(has, inside), ("has more, which read_block gives for this type with `field` and `value`", asked)] {
            if !fields.is_empty() {
                _ = writeln!(out, "{}:{} {words}:", by.info.id, kind.id);
            }
            for field in fields {
                _ = writeln!(out, "  {}: {}{}{}", field.key, field.kind, or_nothing(field.maybe), about(field));
            }
        }
    }
    Ok(out.trim_end().into())
}

fn about(field: &Field) -> String {
    if field.description.is_empty() { String::new() } else { format!(" — {}", field.description) }
}

fn joined(all: &[Value], between: &str) -> String {
    all.iter().map(|own| own.as_str().map_or_else(|| own.to_string(), Into::into)).collect::<Vec<_>>().join(between)
}

fn choices(all: &[Choice]) -> String {
    let one = |own: &Choice| if own.value == own.label.as_str() { own.value.to_string() } else { format!("{} ({})", own.value, own.label) };
    let mut out: Vec<_> = all.iter().take(CHOICES).map(one).collect();
    if all.len() > CHOICES {
        out.push(format!("and {} more", all.len() - CHOICES));
    }
    if out.is_empty() { "nothing, there are none".into() } else { out.join(", ") }
}

/// Takes out what's secret, which is never shown.
pub fn mask(value: &mut Value) {
    match value {
        Value::Object(fields) if fields.len() == 1 && fields.get("secret").is_some_and(Value::is_string) => *value = "(a secret, which isn't shown)".into(),
        Value::Object(fields) => fields.values_mut().for_each(mask),
        Value::Array(items) => items.iter_mut().for_each(mask),
        _ => {}
    }
}

/// The inputs that take a file.
pub fn by_path(fields: &[Field]) -> impl Iterator<Item = &str> {
    fields.iter().filter(|own| matches!(own.kind.as_str(), "file" | "image")).map(|own| own.key.as_str())
}

/// A file on this computer can be given by its full path.
pub fn open_files(inputs: &mut Map<String, Value>, fields: &[Field], here: &str) -> Result<()> {
    for key in by_path(fields) {
        let Some(Value::String(path)) = inputs.get(key) else { continue };
        let file = Path::new(path);
        ensure!(file.is_absolute(), "{key}: {path} isn't a full path.");
        let about = file.metadata().with_context(|| format!("{key}: {path} can't be read"))?;
        ensure!(about.is_file(), "{key}: {path} isn't a file.");
        inputs.insert(key.into(), json!(BlockFile::of(file, about.len(), here)));
    }
    Ok(())
}

/// What a block gave.
pub fn present(mut given: Value, nothing: &str, most: usize) -> String {
    mask(&mut given);
    let text = match given {
        Value::Null => return nothing.into(),
        Value::String(text) => text,
        other => other.to_string(),
    };
    capped(text, most)
}

pub fn capped(text: String, most: usize) -> String {
    let more = text.chars().count().saturating_sub(most);
    if more == 0 { text } else { text.chars().take(most).chain(format!("\n… and {more} more characters.").chars()).collect() }
}
