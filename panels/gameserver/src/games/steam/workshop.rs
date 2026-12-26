//! What players made for a game, which Steam calls its Workshop. A service of Paperboard's looks things up there.
use std::collections::{BTreeMap, HashSet};

use anyhow::{Result, ensure};
use fetch::Trouble;
use paper::problem::Problem;
use serde::Deserialize;

use crate::{
    WORDS,
    games::{Endpoints, release::service},
    words::{Offer, Offers, Terms, Used},
};

/// How many it says something about at once.
const AT_ONCE: usize = 20;
/// Something that needs more than this, or something that needs something this many times over, isn't right.
const MOST: usize = 100;
const DEEPEST: usize = 8;

/// The Workshop of one game.
pub struct Workshop {
    service: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub title: String,
    pub description: String,
    pub preview_image_url: Option<String>,
    pub tags: Vec<String>,
    pub subscriptions: Option<u64>,
    pub favorites: Option<u64>,
    /// In seconds since 1970.
    pub time_updated: u64,
    pub file_size: u64,
    /// What it needs.
    pub children: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct Page {
    items: Vec<Item>,
    meta: Meta,
}

/// What Valve wants said wherever something of Steam's is.
#[derive(Deserialize)]
struct Meta {
    attribution: String,
    source: String,
    legal: String,
    disclaimer: String,
}

impl Item {
    /// Its picture, and what it's called. Many begin with the addresses of other pictures.
    pub fn offer(&self) -> Offer {
        let words = self.description.split_whitespace().filter(|own| !own.starts_with("https://") && !own.starts_with("http://"));
        Offer {
            project: self.id.clone(),
            name: self.title.clone(),
            about: words.collect::<Vec<_>>().join(" "),
            icon: self.preview_image_url.clone().unwrap_or_default(),
            used: self.subscriptions.map_or(Used::Updated(self.time_updated * 1000), Used::Subscribers),
        }
    }
}

fn problem(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

pub fn is_id(id: &str) -> bool {
    (1..=20).contains(&id.len()) && id.bytes().all(|own| own.is_ascii_digit()) && !id.starts_with('0')
}

/// The one that a link or a number is.
pub fn pasted(typed: &str) -> Option<&str> {
    let typed = typed.trim();
    let own = match typed.split_once("://") {
        Some(("http" | "https", address)) => {
            let (page, asked) = address.split_once('#').map_or(address, |(own, _)| own).split_once('?')?;
            let page = page.strip_suffix('/').unwrap_or(page);
            if !matches!(page, "steamcommunity.com/sharedfiles/filedetails" | "steamcommunity.com/workshop/filedetails") {
                return None;
            }
            asked.split('&').find_map(|own| own.strip_prefix("id="))?
        }
        _ => typed,
    };
    is_id(own).then_some(own)
}

/// Where Steam shows it.
pub fn page(id: &str) -> String {
    format!("https://steamcommunity.com/sharedfiles/filedetails/?id={id}")
}

impl Workshop {
    /// `game` is what the service calls it.
    pub fn of(game: &str, endpoints: &Endpoints) -> Result<Self> {
        Ok(Self { service: format!("{}/{game}", service(endpoints, "modscan")?) })
    }

    /// Those that go by these words, or are used most.
    pub async fn find(&self, typed: &str) -> Result<(Offers, Terms)> {
        let typed: String = typed.chars().filter(|own| !own.is_control()).take(200).collect();
        let (items, terms) = self.asked(&typed).await?;
        // The service only has one page of them
        Ok((Offers { all: items.iter().map(Item::offer).collect(), more: false }, terms))
    }

    /// The same with all there is to know of them. A link to one is as good.
    pub async fn search(&self, typed: &str) -> Result<(Vec<Item>, Terms)> {
        let typed: String = typed.trim().chars().filter(|own| !own.is_control()).take(200).collect();
        Ok(match pasted(&typed) {
            Some(id) => self.page("items", &[("ids", id)]).await?,
            None => self.asked(&typed).await?,
        })
    }

    async fn asked(&self, typed: &str) -> Result<(Vec<Item>, Terms), Trouble> {
        self.page("search", &[("q", typed), ("sort", if typed.is_empty() { "subscriptions" } else { "relevance" })]).await
    }

    async fn page(&self, what: &str, asks: &[(&str, &str)]) -> Result<(Vec<Item>, Terms), Trouble> {
        let Page { items, meta } = fetch::json(&fetch::with(&format!("{}/{what}", self.service), asks)?).await?;
        Ok((items, Terms { name: meta.attribution, link: meta.source, said: vec![meta.disclaimer, meta.legal] }))
    }

    /// Those of these that are there for everyone.
    pub async fn items(&self, ids: &[String]) -> Result<BTreeMap<String, Item>> {
        for id in ids {
            ensure!(is_id(id), problem("workshop.notAnId").with("id", id));
        }
        let ids: Vec<&str> = ids.iter().map(String::as_str).collect::<HashSet<_>>().into_iter().collect();
        let mut found = BTreeMap::new();
        let mut rest: Vec<&[&str]> = ids.chunks(AT_ONCE).collect();
        while let Some(some) = rest.pop() {
            match fetch::json::<Page>(&fetch::with(&format!("{}/items", self.service), &[("ids", &some.join(","))])?).await {
                Ok(page) => found.extend(page.items.into_iter().map(|own| (own.id.clone(), own))),
                // It says nothing about any of them when one is gone
                Err(Trouble::Refused { status: 404, .. }) if some.len() > 1 => rest.extend(some.chunks(some.len().div_ceil(2))),
                Err(Trouble::Refused { status: 404, .. }) => {}
                Err(error) => return Err(error.into()),
            }
        }
        Ok(found)
    }

    /// These, and then all they need that isn't among what the server `has`, each once.
    pub async fn whole(&self, wanted: &[String], has: &HashSet<String>) -> Result<Vec<Item>> {
        let (mut all, mut next): (Vec<Item>, Vec<String>) = (Vec::new(), wanted.to_vec());
        let mut taken: HashSet<String> = has.iter().chain(wanted).cloned().collect();
        for _ in 0..DEEPEST {
            if next.is_empty() {
                return Ok(all);
            }
            ensure!(all.len() + next.len() <= MOST, problem("workshop.needsTooMuch"));
            let mut found = self.items(&next).await?;
            let gone: Vec<&str> = next.iter().filter(|id| !found.contains_key(*id)).map(String::as_str).collect();
            let key = if all.is_empty() { "workshop.gone" } else { "workshop.neededGone" };
            ensure!(gone.is_empty(), problem(key).with("ids", gone.join(", ")));
            let found: Vec<Item> = next.iter().filter_map(|id| found.remove(id)).collect();
            next = found.iter().flat_map(|own| own.children.iter().flatten()).filter(|id| taken.insert(id.to_string())).cloned().collect();
            all.extend(found);
        }
        ensure!(next.is_empty(), problem("workshop.needsTooMuch"));
        Ok(all)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_goes_by_a_link_or_its_number() {
        for own in [
            "2852434201",
            "https://steamcommunity.com/sharedfiles/filedetails/?id=2852434201",
            "http://steamcommunity.com/workshop/filedetails/?l=en&id=2852434201&x=1#x",
        ] {
            assert_eq!(pasted(own), Some("2852434201"), "{own}");
        }
        for own in ["", "0", "abc", "https://example.com/?id=5", "https://steamcommunity.com/id/someone", "5; quit"] {
            assert_eq!(pasted(own), None, "{own}");
        }
    }
}
