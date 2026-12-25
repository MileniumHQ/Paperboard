//! What a server prints. Most that there is to know of it, it's asked.
use paper::ConsoleLineType;

use crate::games::Said;

pub fn hear(line: &str) -> Said {
    if line.trim() == "Server startup complete" { Said::Ready } else { Said::Nothing }
}

pub fn kind(line: &str) -> ConsoleLineType {
    let first = line.split(|own: char| !own.is_alphanumeric() && own != '_').next().unwrap_or_default();
    let starts = line.starts_with("Error") || first.ends_with("Exception") && line[first.len()..].starts_with(':') || line.starts_with("Exception");
    let fails = line.split(|own: char| !own.is_alphanumeric() && own != '_').any(|own| own.eq_ignore_ascii_case("failed"));
    if starts || fails { ConsoleLineType::Error } else { ConsoleLineType::Info }
}
