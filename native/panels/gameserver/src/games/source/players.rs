//! Whom a server knows, and what's done about them. The game keeps no list of its own that lasts, so those who are
//! banned are in a file of the panel's, and the server is told at each start and when that changes.
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail, ensure};
use paper::{PaperBadgeVariant, PaperRole, store};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::task::spawn_blocking;

use super::{
    Source, files, mods, options,
    people::{self, Did, Game, On, Person},
};
use crate::{
    WORDS,
    games::{About, Endpoints, Fact, Gift, Its, Pending, Plain, Players, steam},
    words::{Facts, Live, Naming, Order, Player, Who},
};

/// In v0.5's own file.
const BANS: &str = "bans.json";
/// The longest name, in bytes, with what tells its owner from others.
const LONGEST: usize = 200;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Ban {
    pub steam_id: String,
    /// What they were called then.
    name: String,
    /// In milliseconds since 1970.
    at: f64,
    #[serde(flatten)]
    rest: Map<String, Value>,
}

pub fn bans(folder: &Path) -> Result<Vec<Ban>> {
    let path = folder.join(BANS);
    Ok(store::load(&path).with_context(|| path.display().to_string())?.unwrap_or_default())
}

/// The bot that has this number on the server.
fn bot_id(number: &str) -> String {
    format!("bot-{number}")
}

fn send_away(number: &str) -> String {
    format!("kickid {number} Banned from this server")
}

fn time(milliseconds: u64, lang: &str) -> String {
    let (hours, minutes) = (milliseconds / 3_600_000, milliseconds / 60_000 % 60);
    let words = if hours > 0 { "players.source.hoursMinutes" } else { "players.source.minutes" };
    WORDS.get(lang, words, &[("hours", &hours), ("minutes", &minutes)])
}

impl Source {
    fn may_be(&self, id: &str, lang: &str) -> Result<()> {
        ensure!(self.ids.is(id), WORDS.get(lang, "players.source.badId", &[]));
        Ok(())
    }
}

/// Who that is among those who are on, and the number they have there.
fn on<'a>(game: &'a Game, who: &Who) -> Option<(&'a String, &'a On)> {
    let mut all = game.on.iter().filter(|(_, own)| !own.gone);
    if who.id.is_empty() {
        return all.find(|(_, own)| who.is(&own.label));
    }
    all.find(|(number, own)| if own.is_bot() { bot_id(number) == who.id } else { own.id == who.id })
}

impl Players for Source {
    fn plain(&self) -> Option<Plain> {
        Some(Plain { gives: if self.sourcemod { &[Gift::Operator] } else { &[] } })
    }

    fn holds_back(&self, facts: &Facts) -> Option<&'static str> {
        (!mods::is_on(facts)).then_some("mods.source.turnOnFirst")
    }

    fn marks(&self) -> PaperBadgeVariant {
        PaperBadgeVariant::Primary
    }

    fn is_name(&self, name: &str) -> bool {
        (1..=LONGEST).contains(&name.len()) && !name.contains(char::is_control)
    }

    fn is_account(&self, name: &str, _naming: Option<&Naming>) -> bool {
        self.is_name(name)
    }

    fn read(&self, folder: &Path, _online: &[String], _naming: Option<&Naming>) -> Result<Vec<Player>> {
        let (known, banned, admins) = (people::everyone(folder)?, bans(folder)?, mods::admins(folder)?);
        let one = |own: &Person| {
            let of = json!({"did": own.did, "playtime": own.playtime});
            Player {
                who: Who { id: own.steam_id.clone(), name: people::label_of(&known, own) },
                seen: Some(own.last_seen as u64),
                operator: admins.contains(&own.steam_id),
                banned: banned.iter().any(|ban| ban.steam_id == own.steam_id).then(String::new),
                own: of.as_object().cloned().unwrap_or_default(),
                ..Default::default()
            }
        };
        let mut all: Vec<Player> = known.iter().map(one).collect();
        for own in banned.iter().filter(|own| known.iter().all(|known| known.steam_id != own.steam_id)) {
            let name = if own.name.is_empty() { own.steam_id.clone() } else { own.name.clone() };
            let operator = admins.contains(&own.steam_id);
            all.push(Player { who: Who { id: own.steam_id.clone(), name }, operator, banned: Some(String::new()), ..Default::default() });
        }
        Ok(all)
    }

    fn bots(&self, live: &Live) -> Vec<Player> {
        let game = Game::of(live);
        let one = |(number, own): (&String, &On)| Player { who: Who { id: bot_id(number), name: own.name.clone() }, bot: true, ..Default::default() };
        game.on.iter().filter(|(_, own)| own.is_bot() && !own.gone).map(one).collect()
    }

    fn goes_by_ids(&self) -> bool {
        true
    }

    fn turns_away(&self, its: &Its, live: &Live, name: &str) -> Result<Option<(String, String)>> {
        let game = Game::of(live);
        let Some((number, own)) = game.on.iter().find(|(_, own)| own.label == name).filter(|_| self.second) else { return Ok(None) };
        let is_banned = bans(its.folder)?.iter().any(|ban| ban.steam_id == own.id);
        Ok(is_banned.then(|| (send_away(number), WORDS.get(its.lang, "source.bannedOnJoin", &[("player", &own.name)]))))
    }

    fn find(&self, folder: PathBuf, name: String, _naming: Option<Naming>, _endpoints: Endpoints, lang: String) -> Pending<Who> {
        let ids = self.ids;
        Box::pin(async move {
            let (known, banned) = spawn_blocking(move || anyhow::Ok((people::everyone(&folder)?, bans(&folder)?))).await??;
            if ids.is(&name) {
                return Ok(Who { id: name.clone(), name });
            }
            if let Some(own) = known.iter().find(|own| people::label_of(&known, own).eq_ignore_ascii_case(&name)) {
                return Ok(Who { id: own.steam_id.clone(), name });
            }
            let shared = known.iter().filter(|own| own.name.eq_ignore_ascii_case(&name)).count();
            if shared > 1 {
                bail!(WORDS.get(&lang, "source.nameShared", &[("count", &shared), ("name", &name)]));
            }
            let id = banned.into_iter().find(|own| own.name.eq_ignore_ascii_case(&name)).map(|own| own.steam_id);
            Ok(Who { id: id.with_context(|| WORDS.get(&lang, "source.neverJoined", &[("name", &name)]))?, name })
        })
    }

    fn point(&self, live: &Live, order: &mut Order) {
        let Order::Kick { who, .. } = order else { return };
        // Empty when they're not on
        who.id = on(&Game::of(live), who).map(|(number, _)| number.clone()).unwrap_or_default();
    }

    fn command(&self, its: &Its, order: &Order, _naming: Option<&Naming>) -> Result<Option<String>> {
        let Order::Kick { who, why } = order else { return Ok(None) };
        ensure!(!who.id.is_empty(), WORDS.get(its.lang, "players.notOnline", &[("name", &who.name)]));
        // Any of these could be a command of its own
        let why = why.replace(['"', ';'], " ");
        Ok(Some(format!("kickid {} {why}", who.id)))
    }

    fn answer(&self, order: &Order, line: &str) -> Option<Result<(), String>> {
        let Order::Kick { who, .. } = order else { return None };
        if line.starts_with(&format!("userid \"{}\" not found", who.id)) {
            return Some(Err(line.into()));
        }
        (line.contains(&format!("<{}><", who.id)) && line.contains("\" disconnected (reason \"")).then_some(Ok(()))
    }

    fn is_so(&self, folder: &Path, order: &Order) -> Result<bool> {
        Ok(match order {
            Order::Ban { who, .. } => bans(folder)?.iter().any(|own| own.steam_id == who.id),
            Order::Pardon(who) => bans(folder)?.iter().all(|own| own.steam_id != who.id),
            _ => false,
        })
    }

    fn apply(&self, folder: &Path, order: &Order, lang: &str) -> Result<()> {
        if let Order::Operator { who, on } = order {
            self.may_be(&who.id, lang)?;
            return mods::set_admin(folder, &who.id, *on);
        }
        let mut all = bans(folder)?;
        match order {
            Order::Ban { who, .. } => {
                self.may_be(&who.id, lang)?;
                if all.iter().any(|own| own.steam_id == who.id) {
                    return Ok(());
                }
                let known = people::everyone(folder)?.into_iter().find(|own| own.steam_id == who.id);
                let name = known.map_or_else(|| who.id.clone(), |own| own.name);
                all.push(Ban { steam_id: who.id.clone(), name, at: people::now() as f64, rest: Map::new() });
            }
            Order::Pardon(who) => {
                self.may_be(&who.id, lang)?;
                let had = all.len();
                all.retain(|own| own.steam_id != who.id);
                ensure!(all.len() < had, WORDS.get(lang, "source.notBanned", &[("id", &who.id)]));
            }
            _ => bail!("this game can't do that"),
        }
        store::save(&folder.join(BANS), &all)?;
        files::write_bans(self, folder)
    }

    fn tells(&self, order: &Order, live: &Live) -> Vec<String> {
        match order {
            Order::Operator { .. } if Game::of(live).mods => vec!["sm_reloadadmins".into()],
            // Nothing says whether `banid` does anything there, so whoever joins is looked up
            Order::Ban { who, .. } if self.second => on(&Game::of(live), who).map(|(number, _)| send_away(number)).into_iter().collect(),
            Order::Ban { who, .. } => vec![format!("banid 0 {} kick", who.id)],
            Order::Pardon(who) if !self.second => vec![format!("removeid {}", who.id)],
            _ => Vec::new(),
        }
    }

    fn about(&self, player: &Player, live: &Live, lang: &str) -> Option<About> {
        let say = |words: &str| WORDS.get(lang, &format!("players.source.{words}"), &[]);
        let game = Game::of(live);
        let on = on(&game, &player.who).map(|(_, own)| own);
        let own: Did = player.own.get("did").and_then(|own| serde_json::from_value(own.clone()).ok()).unwrap_or_default();
        let did = on.map_or(own, |on| own.plus(on.did));
        let now = people::now();
        // Some go by another name than the one that the game says
        let role = |id: &str| WORDS.find(lang, &format!("players.source.roles.{id}"), &[]).unwrap_or_else(|| options::as_words(id));
        let mut badges: Vec<String> = on.into_iter().flat_map(|own| [own.team.clone(), role(&own.role)]).filter(|own| !own.is_empty()).collect();
        let playing = if player.bot {
            badges.push(say("bot"));
            None
        } else {
            on.map(|own| WORDS.get(lang, "players.source.playingFor", &[("duration", &time(now.saturating_sub(own.since), lang))]))
        };
        let playing = badges.iter().cloned().chain(playing).collect::<Vec<_>>().join(" · ");
        let fact = |icon, label: &str, value: u64, tone| Fact { icon, label: say(label), value: paper::lang::grouped(lang, value), tone };
        let mut facts = vec![
            fact("swords", "kills", did.kills, Some(PaperRole::Success)),
            fact("skull", "deaths", did.deaths, Some(PaperRole::Danger)),
            fact("handshake", "assists", did.assists, None),
            fact("military_tech", "dominations", did.dominations, Some(PaperRole::Warning)),
        ];
        if !player.bot {
            let since = on.map_or(0, |own| now.saturating_sub(own.counted));
            let all = player.own.get("playtime").and_then(Value::as_f64).unwrap_or_default() as u64 + since;
            facts.push(Fact { icon: "schedule", label: say("totalPlaytime"), value: time(all, lang), tone: None });
        }
        Some(About { playing, badges, title: say(if player.bot { "sinceJoining" } else { "stats" }), facts })
    }

    fn face(&self, id: &str, endpoints: &Endpoints) -> Option<Pending<Option<Vec<u8>>>> {
        steam::face(id, endpoints)
    }
}
