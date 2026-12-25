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
    pub last_seen: u64,
    #[serde(flatten)]
    rest: Map<String, Value>,
}

pub fn read(path: &Path) -> Result<Vec<Seen>> {
    Ok(store::load(path)?.unwrap_or_default())
}

/// This one is on, or was just now.
pub fn note(path: &Path, name: &str) -> Result<()> {
    let mut all = read(path)?;
    let rest = all.iter().position(|own| own.name.eq_ignore_ascii_case(name)).map(|place| all.remove(place).rest).unwrap_or_default();
    let last_seen = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
    all.push(Seen { name: name.into(), last_seen, rest });
    Ok(store::save(path, &all)?)
}
