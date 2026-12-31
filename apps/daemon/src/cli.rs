//! What `papercrane` is told to do.
use std::{io, net::IpAddr, path::PathBuf};

use clap::{Args, Parser, Subcommand};
use serde_json::{Map, Value};

use crate::app_update::Kind;

/// What it exits with, beside 0 and 1. A wrong command line gives 2.
pub const NOT_RUNNING: u8 = 3;
pub const CANCELLED: u8 = 130;
const SERVICE: &str = "papercrane";

const EXAMPLES: &str = "Examples:
  papercrane install-service    run it in the background, starting with the computer
  papercrane pair               pair Paperboard on another computer
  papercrane status             see whether it's running

Exit codes:
  0  it worked
  1  it didn't, and said why
  2  the command line was wrong
  3  status: Paperboard isn't running";

/// Paperboard without its window. It runs panels, what they start and everything else Paperboard does on
/// this computer, and lets Paperboard on another computer use it once they're paired.
#[derive(Parser)]
#[command(name = "papercrane", disable_version_flag = true, after_help = EXAMPLES, args_conflicts_with_subcommands = true, disable_help_subcommand = true)]
pub struct Cli {
    #[command(subcommand)]
    pub command: Option<Command>,
    #[command(flatten)]
    pub serve: Serve,
    /// Prints its version
    #[arg(short = 'V', long)]
    pub version: bool,
    /// Where Paperboard's files are [default: ~/.paperboard, or where Settings moved them]
    #[arg(long, global = true, env = "PAPERBOARD_DIR", value_name = "PATH", value_parser = folder)]
    pub data_dir: Option<PathBuf>,
}

#[derive(Args)]
pub struct Serve {
    #[command(flatten)]
    pub listen: Listen,
    /// Ends once the app that started it is gone
    #[arg(long, hide = true)]
    pub with_app: bool,
    /// Says what happens in `logs/papercrane.log`: a service may have no other place for it
    #[arg(long, hide = true)]
    pub log: bool,
    /// Ends when what started it does, as a task on Windows needs
    #[arg(long, hide = true)]
    pub exit_with_parent: bool,
    /// Services from before v0.6 are started with this, and it was never told otherwise
    #[arg(long, hide = true)]
    pub headless: bool,
}

#[derive(Args, Clone, Copy)]
pub struct Listen {
    /// Where other computers reach this one [default: 45464, or the one it had]
    #[arg(long, env = "PAPERCRANE_PORT")]
    pub port: Option<u16>,
    /// The only address they reach it at: 127.0.0.1 keeps it to this computer [default: all]
    #[arg(long, env = "PAPERCRANE_HOST", value_name = "ADDRESS", value_parser = host)]
    pub host: Option<IpAddr>,
}

#[derive(Subcommand)]
pub enum Command {
    /// Runs Paperboard here, as `papercrane` alone does
    #[command(hide = true)]
    Serve(Serve),
    /// Shows a code that another computer can be paired with, until one is
    Pair {
        /// For programs: the code, and then the computer, each as a line of JSON. Pairing ends when the input does, so keep it open
        #[arg(long)]
        json: bool,
    },
    /// Shows whether Paperboard is running, and the computers it's paired with
    Status,
    /// Shows what this computer is, as Paperboard names it
    Identify {
        /// For programs
        #[arg(long)]
        json: bool,
    },
    /// Prints an address that opens Paperboard in a browser on this computer
    Web,
    /// Ends Paperboard on this computer, with everything that its panels started
    Closeall,
    /// Moves Paperboard's folder to where someone chose in Settings
    #[command(hide = true)]
    Move,
    /// Gets a newer version of the app. Without what it was installed from, it only looks for one
    #[command(hide = true)]
    UpdateApp { kind: Option<Kind> },
    /// Gives an AI app the blocks of this computer and those it's paired with, over MCP
    Mcp,
    /// Lists the panels that have blocks, or one panel's blocks
    Blocks {
        /// Its name or ID
        panel: Option<String>,
        #[command(flatten)]
        at: At,
        /// Prints all there is to know, as JSON
        #[arg(long)]
        json: bool,
    },
    /// Runs a command of a panel, and prints its answer as JSON
    Run {
        #[command(flatten)]
        what: BlockUse,
        /// Runs it also when it can't be undone
        #[arg(long)]
        dangerous: bool,
    },
    /// Reads a value of a panel, and prints it as JSON
    Read(BlockUse),
    /// Prints a line of JSON each time that an event happens or a value changes
    Listen(BlockUse),
    /// Reaches this computer from anywhere, through a Paperboard Cloud account
    #[command(subcommand)]
    Cloud(CloudCommand),
    /// Runs Paperboard in the background from now on, starting with the computer
    InstallService(Install),
    /// Stops and removes that service. Your files stay, and what panels started goes on running
    UninstallService(Service),
}

#[derive(Args)]
pub struct At {
    /// Another of your computers, by its name or ID
    #[arg(short, long, default_value = "", hide_default_value = true)]
    pub computer: String,
}

#[derive(Args)]
pub struct BlockUse {
    /// Such as dev.paperboard.terminal:new-tab
    pub block: String,
    /// One JSON object, such as '{"name": "Logs"}'
    #[arg(default_value = "{}", hide_default_value = true, value_parser = inputs)]
    pub inputs: Map<String, Value>,
    #[command(flatten)]
    pub at: At,
}

#[derive(Subcommand)]
pub enum CloudCommand {
    /// Links this computer, and those paired with it, once you approve that in a browser
    Link {
        /// Where Paperboard Cloud is
        #[arg(long, env = "PAPERBOARD_CLOUD_URL", value_name = "ADDRESS")]
        cloud: Option<String>,
        /// Where its pages are [default: the same]
        #[arg(long, env = "PAPERBOARD_CLOUD_APP_URL", value_name = "ADDRESS", requires = "cloud")]
        app: Option<String>,
    },
    /// Unlinks this computer and those paired with it
    Unlink,
}

#[derive(Args, Clone)]
pub struct Service {
    /// Starts it before anyone signs in, which needs an administrator, instead of when you do
    #[arg(long)]
    pub system: bool,
    /// The service's name, to have more than one
    #[arg(long, default_value = SERVICE, value_parser = name)]
    pub name: String,
    /// Only shows what would be written and run
    #[arg(long)]
    pub dry_run: bool,
}

#[derive(Args)]
pub struct Install {
    #[command(flatten)]
    pub service: Service,
    /// With --system, whose Paperboard it is [default: yours, also with sudo]
    #[arg(long, value_name = "USER", requires = "system", value_parser = user)]
    pub run_as: Option<String>,
    #[command(flatten)]
    pub listen: Listen,
}

impl Service {
    /// The flags that name this one.
    pub fn flags(&self) -> String {
        let system = if self.system { " --system" } else { "" };
        if self.name == SERVICE { system.into() } else { format!("{system} --name {}", self.name) }
    }
}

fn inputs(text: &str) -> serde_json::Result<Map<String, Value>> {
    serde_json::from_str(text)
}

fn folder(text: &str) -> io::Result<PathBuf> {
    std::path::absolute(text)
}

fn host(text: &str) -> Result<IpAddr, &'static str> {
    if text == "localhost" { Ok(IpAddr::from([127, 0, 0, 1])) } else { text.parse().map_err(|_| "it isn't an address, such as 127.0.0.1") }
}

/// It becomes part of file names and of commands.
fn name(text: &str) -> Result<String, &'static str> {
    let fits =
        text.len() <= 64 && text.starts_with(|c: char| c.is_ascii_alphanumeric()) && text.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
    if fits { Ok(text.into()) } else { Err("it can have letters, digits, \".\", \"_\" and \"-\", and up to 64") }
}

fn user(text: &str) -> Result<String, &'static str> {
    // Accounts on Windows may have spaces, and come as DOMAIN\user or user@domain
    let fits = |c: char| c.is_alphanumeric() || "._-$".contains(c) || cfg!(windows) && " \\@".contains(c);
    if !text.is_empty() && text.trim() == text && !text.starts_with('-') && text.chars().all(fits) { Ok(text.into()) } else { Err("it isn't a user name") }
}

#[cfg(test)]
mod tests {
    use clap::CommandFactory;

    use super::*;

    #[test]
    fn it_understands_what_it_did_before() {
        Cli::command().debug_assert();
        let old = Cli::try_parse_from(["papercrane", "--headless", "--port", "45465", "--host", "localhost", "--data-dir", "/a b"]).unwrap();
        assert!(old.command.is_none());
        assert_eq!((old.serve.listen.port, old.serve.listen.host), (Some(45465), Some([127, 0, 0, 1].into())));
        assert!(
            matches!(Cli::try_parse_from(["papercrane", "serve", "--port", "1"]).unwrap().command, Some(Command::Serve(serve)) if serve.listen.port == Some(1))
        );
        assert!(Cli::try_parse_from(["papercrane", "pair", "--data-dir", "/a"]).unwrap().data_dir.is_some());
        for wrong in [&["--name", "../a"][..], &["--name", "-a"], &["--run-as", "me"], &["--system", "--run-as", "a;b"], &["--port", "70000"]] {
            assert!(Cli::try_parse_from(["papercrane", "install-service"].iter().chain(wrong)).is_err(), "{wrong:?}");
        }
    }
}
