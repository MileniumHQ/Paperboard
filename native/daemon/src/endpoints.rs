//! Where the online services are that Paperboard and its panels use. A person can have chosen
//! another address for each, such as a mirror's.
use std::{collections::BTreeMap, path::Path};

use anyhow::{Context, Result};
use paper::store;

/// Their addresses, by name.
pub type Endpoints = BTreeMap<String, String>;

/// Whose Paperboard's own are, in the file.
pub const PAPERBOARD: &str = "paperboard";

/// Those of a panel, which has these unless a person chose others.
pub fn of(home: &Path, owner: &str, own: &Endpoints) -> Result<Endpoints> {
    let chosen: BTreeMap<String, Endpoints> = store::load(&home.join("local/endpoints.json")).context("local/endpoints.json is damaged")?.unwrap_or_default();
    let mut urls = own.clone();
    // One it doesn't use anymore may still be there
    let chosen = chosen.get(owner).into_iter().flatten().filter(|(name, _)| own.contains_key(*name));
    urls.extend(chosen.map(|(name, url)| (name.clone(), url.trim_end_matches('/').to_string())));
    Ok(urls)
}

/// Where packages come from.
pub fn registry(home: &Path) -> Result<String> {
    let own = ("registry".to_string(), "https://origami.ariapis.com".to_string());
    Ok(of(home, PAPERBOARD, &Endpoints::from([own]))?.into_values().collect())
}
