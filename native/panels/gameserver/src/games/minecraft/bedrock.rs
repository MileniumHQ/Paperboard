//! Players of Bedrock on a server for Java. Floodgate lets them in without a Java account: their ID there is that of
//! their Xbox account, and their name is made of its gamertag. That's read from Floodgate 2.2.5.
//!
//! Who has which gamertag, and what they look like, is from GeyserMC, which only knows those that joined any server
//! with Geyser once.
use anyhow::{Context, Result, ensure};
use fetch::Trouble;
use serde::de::DeserializeOwned;
use serde_json::Value;

use super::at;
use crate::{
    WORDS,
    games::Endpoints,
    words::{Naming, Who},
};

const NOWHERE: &str = "00000000-0000-0000-";

fn id_of(xuid: u64) -> String {
    let hex = format!("{xuid:016x}");
    format!("{NOWHERE}{}-{}", &hex[..4], &hex[4..])
}

/// The Xbox account of whoever has this ID. `None` for one of Java.
pub fn xuid(id: &str) -> Option<u64> {
    let (first, last) = id.strip_prefix(NOWHERE)?.split_once('-')?;
    let own = (first.len() == 4 && last.len() == 12).then(|| u64::from_str_radix(&format!("{first}{last}"), 16).ok())??;
    (own > 0).then_some(own)
}

/// `None` when they have nobody like that.
async fn ask<T: DeserializeOwned>(endpoints: &Endpoints, path: &str) -> Result<Option<T>> {
    match fetch::json(&format!("{}/{path}", at(endpoints, "geysermc-api")?)).await {
        // With the last, it says that it hasn't seen them
        Err(Trouble::Refused { status: 400 | 404 | 503, .. }) => Ok(None),
        own => Ok(Some(own?)),
    }
}

pub async fn find(gamertag: &str, naming: &Naming, endpoints: &Endpoints, lang: &str) -> Result<Who> {
    // A player's name has nothing else that an address can't
    let own: Option<Value> = ask(endpoints, &format!("xbox/xuid/{}", gamertag.replace(' ', "%20"))).await?;
    let own = own.with_context(|| WORDS.get(lang, "players.noXboxAccount", &[("gamertag", &gamertag)]))?;
    let xuid = own["xuid"].as_u64().or_else(|| own["xuid"].as_str()?.parse().ok()).filter(|own| (1..=i64::MAX as u64).contains(own));
    Ok(Who { id: id_of(xuid.context("an Xbox account without its number")?), name: naming.name_of(gamertag) })
}

/// The name that they'd join with now.
pub async fn name(xuid: u64, naming: Naming, endpoints: Endpoints) -> Result<Option<String>> {
    let Some(own) = ask::<Value>(&endpoints, &format!("xbox/gamertag/{xuid}")).await? else { return Ok(None) };
    let gamertag = own["gamertag"].as_str().filter(|own| !own.is_empty()).context("an Xbox account without its gamertag")?;
    Ok(Some(naming.name_of(gamertag)))
}

/// The name of their skin among those of Java, where Floodgate puts it.
pub async fn skin(xuid: u64, endpoints: &Endpoints) -> Result<Option<String>> {
    let Some(own) = ask::<Value>(endpoints, &format!("skin/{xuid}")).await? else { return Ok(None) };
    let Some(name) = own["texture_id"].as_str() else { return Ok(None) };
    ensure!(!name.is_empty() && name.bytes().all(|byte| byte.is_ascii_hexdigit()), "{name} isn't a skin's name");
    Ok(Some(name.into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_player_of_bedrock_is_named_and_found_as_floodgate_does() {
        let id = "00000000-0000-0000-0009-01f74363c7c3";
        assert_eq!((id_of(2535436289558467), xuid(id)), (id.into(), Some(2535436289558467)));
        assert_eq!(["00000000-0000-0000-0000-000000000000", "00000000-0000-4000-8000-000000000003", ""].map(xuid), [None; 3]);
        let usual = Naming { prefix: ".".into(), replaces_spaces: true };
        assert_eq!((usual.name_of("Oak Leaf"), usual.gamertag(".Oak_Leaf")), (".Oak_Leaf".into(), Some("Oak Leaf".into())));
        assert_eq!(usual.name_of("A Rather Long Name"), ".A_Rather_Long_N");
        assert_eq!([usual.gamertag("Oak_Leaf"), usual.gamertag(".")], [None, None]);
        // Without one, they can't be told apart
        assert_eq!(Naming { prefix: String::new(), replaces_spaces: false }.gamertag("Oak"), None);
    }
}
