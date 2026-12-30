//! `papercrane blocks`, `run`, `read` and `listen`: what panels offer, for a terminal and for scripts in any language.
//! Blocks are named as they are for agents, so an ID from there works here.
use std::{io::Write as _, process::ExitCode, time::Duration};

use anyhow::{Result, anyhow, bail, ensure};
use paper::{
    PanelInfo,
    blocks::{Block, BlockWant, Kind},
};
use serde_json::{Map, Value, json};
use tokio::time::sleep;

use crate::{
    cli::{At, BlockUse},
    mcp::{Ended, Offered, Paperboard, line, mask, named, open_files, split},
};

/// How long it waits before it looks for Paperboard again, such as while that's updated.
const AGAIN: Duration = Duration::from_secs(2);

async fn connect(at: &At) -> Result<Paperboard> {
    Paperboard::connect(&at.computer, "script").await
}

fn print(mut given: Value, pretty: bool) -> Result<()> {
    mask(&mut given);
    // Whoever listens is to have each line as it comes
    let mut out = std::io::stdout().lock();
    if pretty {
        writeln!(out, "{given:#}")?
    } else {
        writeln!(out, "{given}")?
    }
    Ok(out.flush()?)
}

pub async fn blocks(panel: Option<&str>, at: &At, json: bool) -> Result<ExitCode> {
    let mut paperboard = connect(at).await?;
    let panels = paperboard.panels().await?;
    let Some(panel) = panel else {
        if json {
            print(json!(panels), true)?;
        } else {
            panels.iter().for_each(|own| println!("{}  {}", own.id, own.name_in("en")));
        }
        return Ok(ExitCode::SUCCESS);
    };
    let own: Offered = paperboard.offers(&[named(&panels, panel)?.clone()]).await.remove(0);
    let offer = own.offer.as_ref().map_err(|why| anyhow!("{why}"))?;
    if json {
        print(json!(offer), true)?;
    } else {
        offer.projects.iter().for_each(|own| println!("project {}  {}", own.id, own.name));
        offer.blocks.iter().for_each(|block| println!("{}", line(block)));
        let of_projects = if offer.projects.is_empty() { String::new() } else { format!(", or {}:project/block", own.info.id) };
        eprintln!("A block's ID is {}:block{of_projects}.", own.info.id);
    }
    Ok(ExitCode::SUCCESS)
}

/// The panel that a block is of, and the block's whole name there, once it's known to be of this kind.
async fn find(paperboard: &mut Paperboard, id: &str, fits: impl Fn(Kind) -> bool, dangerous: bool) -> Result<(PanelInfo, Block, String)> {
    let panels = paperboard.panels().await?;
    let (panel, entry) = split(&panels, id)?;
    let own = paperboard.offers(std::slice::from_ref(panel)).await.remove(0);
    let (block, name) = own.find(entry)?;
    let does = match block.kind {
        Kind::Command => "`run` runs it",
        Kind::Value if block.changes => "`read` reads it, and `listen` tells when it changes",
        Kind::Value => "`read` reads it",
        Kind::Event => "`listen` tells when it happens",
        Kind::Type => "it only says what others take and give",
    };
    ensure!(fits(block.kind), "{id} is for something else: {does}");
    ensure!(dangerous || !block.dangerous, "{id} is dangerous: it can't be undone. Run it with --dangerous if that's what you want");
    Ok((panel.clone(), block.clone(), name))
}

async fn ask(what: BlockUse, kind: Kind, dangerous: bool, want: impl FnOnce(String, Map<String, Value>) -> BlockWant) -> Result<ExitCode> {
    let mut paperboard = connect(&what.at).await?;
    let (panel, block, name) = find(&mut paperboard, &what.block, |own| own == kind, dangerous).await?;
    let mut inputs = what.inputs;
    open_files(&mut inputs, &block.inputs, paperboard.here())?;
    let given = paperboard.ask_one(panel, want(name, inputs), |_| {}).await?;
    print(given, true)?;
    Ok(ExitCode::SUCCESS)
}

pub async fn run(what: BlockUse, dangerous: bool) -> Result<ExitCode> {
    ask(what, Kind::Command, dangerous, |block, inputs| BlockWant::Run { block, inputs }).await
}

pub async fn read(what: BlockUse) -> Result<ExitCode> {
    ask(what, Kind::Value, true, |block, inputs| BlockWant::Read { block, inputs }).await
}

/// Until someone stops it, also after Paperboard was updated.
pub async fn listen(what: BlockUse) -> Result<ExitCode> {
    let mut paperboard = connect(&what.at).await?;
    let (panel, _, block) = find(&mut paperboard, &what.block, |own| matches!(own, Kind::Event | Kind::Value), true).await?;
    let want = BlockWant::Listen { block, inputs: what.inputs };
    loop {
        match paperboard.listen(panel.clone(), want.clone(), |value| print(value, false)).await? {
            Ended::Failed(why) => bail!(why),
            Ended::Stopped => {}
        }
        paperboard = loop {
            sleep(AGAIN).await;
            // quiet: it isn't back yet
            if let Ok(own) = connect(&what.at).await {
                break own;
            }
        };
    }
}
