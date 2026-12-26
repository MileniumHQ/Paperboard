//! When players were last on a server, for games that don't write that down. The file is v0.5's.
use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::Result;
use paper::store;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seen {
    pub name: String,
    /// In milliseconds since 1970.
    pub last_seen: f64,
    /// What else is known of them, which each game has its own of.
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

pub fn read(path: &Path) -> Result<Vec<Seen>> {
    Ok(store::load(path)?.unwrap_or_default())
}

/// In milliseconds since 1970.
pub fn now() -> Result<f64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as f64)
}

/// This one is on, or was just now, and this is so of them.
pub fn note(path: &Path, name: &str, more: Map<String, Value>) -> Result<()> {
    let mut all = read(path)?;
    let mut rest = all.iter().position(|own| own.name.eq_ignore_ascii_case(name)).map(|place| all.remove(place).rest).unwrap_or_default();
    rest.extend(more);
    all.push(Seen { name: name.into(), last_seen: now()?, rest });
    Ok(store::save(path, &all)?)
}
