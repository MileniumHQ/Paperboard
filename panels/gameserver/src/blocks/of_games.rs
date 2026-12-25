//! What servers have for flows by their game.
use std::path::Path;

use paper::blocks::BlockFile;

use super::*;
use crate::{
    catalog::SOME,
    games::{
        config::{File, Setting},
        options::Kind,
        steam::workshop::pasted,
    },
    listing::icon_in,
    offer::key_of,
    plain::{BANNED, KICKED},
    words::{
        Addon, ConfigFile, Deed, Errand, Given, Ground, Level, Modding, Naming, NewIcon, NewPack, Order, Pack, Pictured, Player, Plugin, Project, Release,
        Rule, Staging, Updated, Wanted, Who, World,
    },
    world_files,
    worlds::{START, name_as, name_of},
};

const DATAPACK: &str = "datapack";
const RESOURCE_PACK: &str = "resourcepack";
/// The largest picture that an icon is made from.
const ICON_MOST: u64 = 16 << 20;

fn player_value(own: &Player) -> Option<Value> {
    let record = own.record?;
    Some(json!({
        "player": own.who.name,
        "play-time": record.played * 1000,
        "deaths": record.deaths,
        "mob-kills": record.mobs,
        "player-kills": record.players,
        "jumps": record.jumps,
        "blocks-mined": record.mined,
        "distance": record.distance,
    }))
}

fn plugin_value(own: &Addon) -> Value {
    json!({ "file": own.file, "name": own.name, "version": own.version })
}

fn datapack_value(own: &Addon) -> Value {
    json!({ "name": own.file, "title": own.name, "version": own.version })
}

/// Each once, though several can have the same.
fn versions(all: impl Iterator<Item = String>) -> Value {
    let mut own: Vec<String> = Vec::new();
    all.for_each(|version| own.extend((!own.contains(&version)).then_some(version)));
    choices(own.into_iter().map(|version| (version.clone(), version)))
}

impl OnServer {
    pub(super) async fn game_choices(&self, id: &str, input: &str, own: &Inputs) -> Went {
        let named = |key: &str| Some(own.text(key).trim()).filter(|own| !own.is_empty());
        Ok(match input {
            "rule" => choices(self.rules().await?.into_iter().map(|own| (own.name, own.id))),
            "plugin" if self.game()?.1.mods().is_some() => choices(self.plugged().await?.into_iter().map(|own| (own.title, own.file))),
            "item" => {
                let look = Look::Shop { server: self.id.clone(), typed: String::new(), lang: self.lang.clone() };
                let Seen::Shop(all) = self.see(look).await? else { return Ok(json!([])) };
                choices(all?.all.into_iter().map(|own| (own.title.clone(), own.item().into())))
            }
            "map" if id == "remove-workshop-map" => choices(self.levels().await?.into_iter().filter(|own| own.shared).map(|own| (own.title, own.name))),
            "map" => choices(self.levels().await?.into_iter().map(|own| (own.name.clone(), own.name))),
            "world" => choices(self.worlds().await?.into_iter().map(|own| (own.name.clone(), own.name))),
            "mod" if id == "install-mod" => {
                let look = Look::Library { server: self.id.clone(), kind: self.modded()?.into(), typed: String::new(), many: SOME, lang: self.lang.clone() };
                match self.see(look).await? {
                    Seen::Library { trouble: Some(why), .. } => return Err(why),
                    Seen::Library { all, .. } => choices(all.into_iter().map(|own| (own.name, own.project))),
                    _ => json!([]),
                }
            }
            "mod" => choices(self.addons().await?.into_iter().map(|own| (own.name, own.file))),
            "setting" => {
                let all = self.configs(id).await?.into_iter();
                let label = |file: &File, own: &Setting| format!("{} ({})", self.of_setting(own, "name"), file.called(&self.lang));
                choices(all.flat_map(|(file, now)| {
                    let there = file.settings.iter().filter(move |own| now.all.contains_key(own.id));
                    there.map(move |own| (label(file, own), own.id.to_string()))
                }))
            }
            "value" => {
                let switch = |on: bool| (WORDS.get(&self.lang, &format!("blocks.choices.on.{on}"), &[]), on.to_string());
                match self.config(id, own.text("setting")).await {
                    Ok((own @ Setting { kind: Kind::Pick { of, .. }, .. }, _)) => choices(of.iter().map(|id| (self.of_setting(own, id), id.to_string()))),
                    Ok((Setting { kind: Kind::Switch { .. }, .. }, _)) => choices([switch(true), switch(false)]),
                    // It's typed, or there's no such setting yet
                    _ => json!([]),
                }
            }
            _ if own.get("software").is_some() => {
                let query = Query::Versions { game: self.server()?.game, software: own.text("software").into() };
                let Answer::Versions(all) = self.find(query).await? else { return Ok(json!([])) };
                versions(all.into_iter().filter(|own| !own.early).map(|own| own.id))
            }
            _ => {
                if let Some(pack) = named("modpack") {
                    return Ok(versions(self.packs(pack).await?.1.into_iter().map(|own| own.version)));
                }
                let found = [("plugin", self.plugins()?.0), ("datapack", DATAPACK), ("pack", RESOURCE_PACK)].into_iter();
                match found.filter_map(|(key, kind)| Some((named(key)?, kind))).next() {
                    Some((project, kind)) => versions(self.project(kind, project).await?.releases.into_iter().map(|own| own.version)),
                    None => json!([]),
                }
            }
        })
    }

    pub(super) async fn game_command(&self, id: &str, own: &Inputs) -> Went {
        let who = || Who { id: String::new(), name: own.text("player").into() };
        // Those that ask for no reason are told the one that the page gives
        let asks = self.game()?.1.players().plain().is_none();
        let why = |usual: &str| if asks { own.text("reason") } else { usual }.to_string();
        let order = match id {
            "make-admin" | "remove-admin" => Some(Order::Operator { who: who(), on: id == "make-admin" }),
            "kick-player" => Some(Order::Kick { who: who(), why: why(KICKED) }),
            "ban-player" => Some(Order::Ban { who: who(), why: why(BANNED) }),
            "pardon-player" | "unban-player" => Some(Order::Pardon(who())),
            "kill-player" => Some(Order::Kill(who())),
            "op-player" | "deop-player" => Some(Order::Operator { who: who(), on: id == "op-player" }),
            "whitelist-player" | "unwhitelist-player" => Some(Order::Allow { who: who(), on: id == "whitelist-player" }),
            "permit-player" | "unpermit-player" => Some(Order::Allow { who: who(), on: id == "permit-player" }),
            "delete-player-data" => Some(Order::Forget(who())),
            _ => None,
        };
        if let Some(order) = order {
            return self.have(To::Order(order)).await;
        }
        match id {
            "set-game-rule" => {
                let (rule, typed) = (self.rule(own.text("rule")).await?, own.text("value").trim());
                let value = match rule.value {
                    Value::Bool(_) => typed.to_lowercase().parse().ok().map(Value::Bool),
                    Value::Number(_) => typed.parse::<i64>().ok().map(Value::from),
                    _ => Some(typed.into()),
                };
                let value = value.ok_or_else(|| self.say("badRule", &[("rule", &rule.id), ("value", &typed)]))?;
                self.have(To::Rule { id: rule.id, value }).await
            }
            "switch-world" => {
                let world = self.world(own.text("world"), "noWorldCreate").await?;
                if world.active { Ok(Value::Null) } else { self.have(To::World(Deed::Choose { name: world.name, new: None })).await }
            }
            "create-world" if self.game()?.1.worlds().is_some_and(|own| own.ending().is_some()) => {
                let how = |field: Field| Some((field.id.to_string(), own.get(&key_of(field.id))?.clone()));
                let new = self.game()?.1.fields("", "").into_iter().filter(|own| own.page == Page::NewWorld).filter_map(how).collect();
                self.have(To::World(Deed::Choose { name: own.text("world").trim().into(), new: Some(new) })).await
            }
            "create-world" => {
                let seed = Some(own.text("seed").trim()).filter(|own| !own.is_empty()).map(|own| ("level-seed".to_string(), own.into()));
                self.have(To::World(Deed::Choose { name: own.text("world").trim().into(), new: Some(seed.into_iter().collect()) })).await
            }
            "delete-world" => {
                let world = self.made_world(own.text("world")).await?;
                self.have(To::World(Deed::Delete(world.name))).await
            }
            "reset-world" => match self.worlds().await?.into_iter().find(|own| own.active && own.made) {
                Some(world) => self.have(To::World(Deed::Delete(world.name))).await,
                // The next start makes one
                None => Ok(Value::Null),
            },
            "export-world" => {
                let (world, worlds) = (self.made_world(own.text("world")).await?, self.game()?.1.worlds().ok_or_else(|| removed(&self.lang))?);
                self.have(To::World(Deed::Pack(world.name.clone()))).await?;
                self.file_at(&world_files::packed(&self.id, &world_files::file_of(worlds, &world.name)))
            }
            "import-world" => {
                let (mut name, given) = (own.text("world").trim().to_string(), self.given(own)?);
                if let (true, Given::File(file), Some(worlds)) = (name.is_empty(), &given, self.game()?.1.worlds()) {
                    let all = self.worlds().await?;
                    name = match worlds.opens() {
                        Some(opens) => {
                            let start = file.start(&self.here, &self.fetcher, START, &self.lang).await?;
                            name_as(worlds, &all, opens(&start, &self.lang).map_err(|error| error.to_string())?.title())
                        }
                        None => name_of(worlds, &all, &file.name),
                    };
                }
                self.have(To::World(Deed::Add { name, given })).await
            }
            "draw-map" => {
                self.have(To::Draw).await?;
                self.drawn_map().await
            }
            "wipe-map" => self.have(To::Wipe { learned: own.flag("blueprints") }).await.map(|_| Value::Null),
            "change-map" => {
                let levels = self.game()?.1.levels().ok_or_else(|| removed(&self.lang))?;
                self.have(To::Set { option: levels.option().into(), value: own.text("map").trim().into() }).await
            }
            "set-map-rotation" => {
                let maps = own.get("maps").cloned().and_then(|own| serde_json::from_value(own).ok());
                self.have(To::Levels(Staging::Cycle { maps, from: None })).await
            }
            "reset-map-rotation" => self.have(To::Levels(Staging::Cycle { maps: None, from: None })).await,
            "add-workshop-map" => {
                let typed = own.text("item").trim();
                let item = pasted(typed).ok_or_else(|| self.say("notAnItem", &[("item", &typed)]))?;
                self.have(To::Levels(Staging::Add { item: item.into(), joins: false })).await?;
                let found = self.levels().await?.into_iter().find(|own| own.shared && own.item() == item);
                Ok(found.ok_or_else(|| self.say("noMap", &[("map", &item)]))?.name.into())
            }
            "remove-workshop-map" => {
                let map = own.text("map");
                let found = self.levels().await?.into_iter().find(|own| own.name == map && own.shared);
                self.have(To::Levels(Staging::Remove(found.ok_or_else(|| self.say("notAMap", &[("map", &map)]))?.item().into()))).await
            }
            "set-sourcemod" => self.have(To::Mods(Modding::Switch(own.flag("on")))).await,
            "set-plugin" => self.have(To::Mods(Modding::Turn { file: own.text("plugin").into(), on: own.flag("on") })).await,
            "remove-plugin" => self.have(To::Mods(Modding::Remove(own.text("plugin").into()))).await,
            "add-plugin-file" => self.have(To::Mods(Modding::Add(self.given(own)?))).await,
            "update-server" => {
                let (choice, newest) = (self.server()?.choice, self.newest().await?);
                self.install(Software { version: newest, pack: None, ..choice }).await
            }
            "set-automatic-updates" => self.have(To::UpdateItself(own.flag("update"))).await,
            "install-software" => {
                let software = Software { software: own.text("software").into(), version: own.text("version").trim().into(), pack: None };
                self.install(software).await
            }
            "set-message-of-the-day" => {
                let message = self.game()?.1.read_message(own.text("message")).to_string();
                self.have(To::List { message: Some(message), icon: NewIcon::Stay }).await
            }
            "set-server-icon" => {
                let file = own.file("icon").ok_or_else(|| Problem::gone().say(&self.lang))?;
                if file.kind != "image/png" {
                    return Err(self.say("notPng", &[("name", &file.name), ("type", &file.kind)]));
                }
                let whole = file.read(&self.here, &self.fetcher, ICON_MOST, &self.lang).await?;
                let icon = icon_in(whole, self.icon()?.0, &self.lang).await?;
                self.have(To::List { message: None, icon: NewIcon::put(&icon) }).await
            }
            "remove-server-icon" => self.have(To::List { message: None, icon: NewIcon::Remove }).await,
            "accept-eula" => self.have(To::Agree).await,
            "install-datapack" => Ok(datapack_value(&self.get(DATAPACK, own.text("datapack"), own.text("version")).await?)),
            "remove-datapack" => {
                let datapack = own.text("datapack");
                let found = self.addons().await?.into_iter().find(|own| own.kind == DATAPACK && own.file == datapack);
                let found = found.ok_or_else(|| self.say("noDatapack", &[("datapack", &datapack)]))?;
                self.have(To::Addon(Errand::Remove { kind: found.kind, files: vec![found.file] })).await
            }
            "upload-datapack" => self.have(To::Addon(Errand::Add { kind: DATAPACK.into(), given: self.given(own)? })).await,
            "set-resource-pack" => {
                let (project, release) = self.release(RESOURCE_PACK, own.text("pack"), own.text("version")).await?;
                self.have(To::Addon(Errand::Get(vec![Wanted { kind: RESOURCE_PACK.into(), project, release: release.id }]))).await
            }
            "set-resource-pack-address" => self.have(To::Addon(Errand::Link { kind: RESOURCE_PACK.into(), url: own.text("address").into() })).await,
            "remove-resource-pack" => self.have(To::Addon(Errand::Remove { kind: RESOURCE_PACK.into(), files: Vec::new() })).await,
            "install-plugin" => Ok(plugin_value(&self.get(self.plugins()?.0, own.text("plugin"), own.text("version")).await?)),
            "install-mod" => {
                let (kind, project) = (self.modded()?.into(), own.text("mod").trim().into());
                self.have(To::Addon(Errand::Get(vec![Wanted { kind, project, release: String::new() }]))).await?;
                Ok(Value::Null)
            }
            "update-mods" => {
                let went = self.have(To::Addon(Errand::Update { kind: self.modded()?.into(), file: None })).await?;
                let Updated { done, failed, unknown, .. } = serde_json::from_value(went).unwrap_or_default();
                let mut problems: Vec<String> = failed.into_iter().map(|(name, why)| format!("{name}: {why}")).collect();
                if !unknown.is_empty() {
                    problems.push(self.say("modsGone", &[("count", &unknown.len()), ("mods", &unknown.join(", "))]));
                }
                if problems.is_empty() { Ok(done.into()) } else { Err(problems.join("\n")) }
            }
            "add-mod-file" => self.have(To::Addon(Errand::Add { kind: self.modded()?.into(), given: self.given(own)? })).await,
            "delete-plugin" | "remove-mod" => {
                let (file, kinds) = if id == "remove-mod" { (own.text("mod"), vec![self.modded()?]) } else { (own.text("file"), self.plugins()?.1) };
                let found = self.addons().await?.into_iter().find(|own| kinds.contains(&&*own.kind) && own.file == file);
                let found = found.ok_or_else(|| self.say("noPlugin", &[("file", &file)]))?;
                self.have(To::Addon(Errand::Remove { kind: found.kind, files: vec![found.file] })).await
            }
            "uninstall-plugins" => {
                let kinds = self.plugins()?.1;
                let many = self.addons().await?.iter().filter(|own| kinds.contains(&&*own.kind)).count();
                self.have(To::Addon(Errand::RemoveAll)).await?;
                Ok(many.into())
            }
            "upload-plugin" => self.have(To::Addon(Errand::Add { kind: self.plugins()?.0.into(), given: self.given(own)? })).await,
            "install-modpack" => {
                let (wanted, version) = (own.text("modpack").trim(), own.text("version"));
                let (name, all) = self.packs(wanted).await?;
                let found = all.into_iter().find(|own| version.is_empty() || own.version == version);
                let pack = found.ok_or_else(|| self.no_version(&name, version))?;
                if self.server()?.is_set_up { self.have(To::Pack(NewPack::Of(pack.choice))).await } else { self.install(pack.choice).await }
            }
            "set-loader-setting" | "set-crossplay-setting" => {
                let (setting, _) = self.config(id, own.text("setting")).await?;
                let typed = own.get("value").cloned().unwrap_or_default();
                let bad = || self.say("badValue", &[("option", &self.of_setting(setting, "name")), ("value", &text(&typed))]);
                let value = setting.kind.fit(&typed).ok_or_else(bad)?;
                self.have(To::Configure { id: setting.id.into(), value }).await
            }
            "set-crossplay" => self.have(To::Addon(Errand::Crossplay(own.flag("on")))).await,
            "remove-modpack" => {
                if self.server()?.choice.pack.is_some() {
                    self.have(To::Pack(NewPack::Remove)).await
                } else {
                    Ok(Value::Null)
                }
            }
            "upload-modpack" => self.have(To::Pack(NewPack::File(self.given(own)?))).await,
            _ => unreachable!("{id} isn't one of a server's"),
        }
    }

    pub(super) async fn game_read(&self, id: &str, own: &Inputs) -> Went {
        let names =
            |is: fn(&Player) -> bool| async move { Ok::<_, String>(self.players().await?.into_iter().filter(is).map(|own| own.who.name).collect::<Value>()) };
        Ok(match id {
            "whitelisted-players" | "permitted-players" => names(|own| own.whitelisted).await?,
            // Someone who was never here can be one too
            "admins" if self.game()?.1.mods().is_some() => {
                let runs = self.game()?.1;
                if let Some(why) = runs.players().holds_back(&self.server()?.facts) {
                    return Err(WORDS.get(&self.lang, why, &[]));
                }
                let (known, folder) = (self.players().await?, self.with_files(|place| place.at("")).await?);
                let ids = runs.mods().map(|own| own.admins(&folder)).transpose().map_err(|error| format!("{error:#}"))?.unwrap_or_default();
                ids.into_iter().map(|id| known.iter().find(|own| own.who.id == id).map_or(id, |own| own.who.name.clone())).collect()
            }
            "sourcemod" => {
                let facts = self.server()?.facts;
                self.game()?.1.mods().is_some_and(|own| own.is_on(&facts)).into()
            }
            "operators" | "admins" => names(|own| own.operator).await?,
            "banned-players" => names(|own| own.banned.is_some()).await?,
            "player-by-uuid" => {
                let uuid = own.text("uuid").trim();
                let plain = |id: &str| id.replace('-', "").to_lowercase();
                let found = self.players().await?.into_iter().find(|own| plain(&own.who.id) == plain(uuid) && !own.who.name.is_empty());
                found.ok_or_else(|| self.say("noUsername", &[("uuid", &uuid)]))?.who.name.into()
            }
            "player-statistics" => self.players().await?.iter().filter_map(player_value).collect(),
            "statistics-of" => {
                let name = own.text("player");
                let found = self.players().await?.iter().find(|own| own.who.is(name)).and_then(player_value);
                found.ok_or_else(|| self.say("noStats", &[("player", &name)]))?
            }
            "player-head" => self.head(own.text("player")).await?,
            "map-size" => self.ground().await?.size.into(),
            "map-seed" => self.ground().await?.seed.parse::<u32>().ok().into(),
            "map-picture" if self.game()?.1.terrain().is_some() => self.drawn_map().await?,
            "bots" => {
                let own = self.server()?;
                self.game()?.1.players().bots(&own.live).len().into()
            }
            "map-rotation" => match self.see(Look::Levels { server: self.id.clone(), pictures: Pictured::Nothing }).await? {
                Seen::Levels { cycle: Some(cycle), .. } => cycle.maps.into(),
                _ => json!([]),
            },
            "workshop-maps" => self.levels().await?.into_iter().filter(|own| own.shared).map(|own| own.name).collect(),
            "maps" => self.levels().await?.into_iter().map(|own| own.name).collect(),
            "current-map" => {
                let own = self.server()?;
                if own.live.status != Status::Online {
                    return Err(self.say("noMapOffline", &[]));
                }
                let playing = self.game()?.1.levels().and_then(|levels| levels.playing(&own.live));
                playing.ok_or_else(|| self.say("noMapYet", &[]))?.into()
            }
            "map-picture" if self.game()?.1.levels().is_some() => self.level_picture(own.text("map").trim()).await?,
            "map-picture" => self.map_picture(own.number("x").unwrap_or_default(), own.number("z").unwrap_or_default(), own.text("dimension")).await?,
            "game-rule" => match self.rule(own.text("rule")).await?.value {
                Value::String(text) => text.into(),
                other => other.to_string().into(),
            },
            "worlds" => {
                let one = |own: World| {
                    let has = |part: &str| own.parts.iter().any(|own| own == part);
                    json!({ "name": own.name, "active": own.active, "generated": own.made, "nether": has("nether"), "end": has("end") })
                };
                self.worlds().await?.into_iter().map(one).collect()
            }
            "active-world" => Some(self.server()?.facts.world).filter(|own| !own.is_empty()).into(),
            "world-file" => {
                let (world, worlds) = (self.made_world(own.text("world")).await?, self.game()?.1.worlds().ok_or_else(|| removed(&self.lang))?);
                let path = worlds.places(&world.name).swap_remove(0);
                self.file_at(&self.with_files(move |place| place.at(&path)).await?)?
            }
            "update" => {
                let (own, latest) = (self.server()?, self.newest().await?);
                let has = if self.game()?.1.steam().is_some() { own.facts.build } else { own.facts.version };
                let mut all = json!({ "latest": latest, "available": !has.is_empty() && has != latest });
                if !has.is_empty() {
                    all["installed"] = has.into();
                }
                all
            }
            "join-code" => {
                let own = self.server()?;
                self.game()?.1.code(&own.live).filter(|_| own.live.status == Status::Online).into()
            }
            "server-fps" | "in-game-days" | "entities" => {
                let Seen::Measures(own) = self.see(Look::Measures { server: self.id.clone() }).await? else { return Ok(Value::Null) };
                own?.get(id).cloned().unwrap_or_default()
            }
            "server-icon" => {
                let file = self.icon()?.1;
                match self.with_files(move |place| Ok(place.list("")?.iter().any(|own| own.path == file).then(|| place.at(file)))).await? {
                    Some(at) => self.file_at(&at.map_err(|why| why.say(&self.lang))?)?,
                    None => Value::Null,
                }
            }
            "eula" => {
                let own = self.game()?.1.agreement().ok_or_else(|| Problem::gone().say(&self.lang))?;
                json!({ "name": own.name, "holder": own.holder, "address": own.url, "accepted": self.server()?.facts.agreed })
            }
            "datapacks" => self.addons().await?.iter().filter(|own| own.kind == DATAPACK).map(datapack_value).collect(),
            "resource-pack" => {
                let Seen::Options { all, .. } = self.see(Look::Options { server: self.id.clone() }).await? else { return Ok(Value::Null) };
                self.game()?.1.addons().and_then(|own| own.link(&all)).map(|own| own.url).into()
            }
            "plugins" if self.game()?.1.mods().is_some() => self.plugged().await?.into_iter().map(|own| own.file).collect(),
            "plugins" => {
                let kinds = self.plugins()?.1;
                self.addons().await?.iter().filter(|own| kinds.contains(&&*own.kind)).map(plugin_value).collect()
            }
            "mods" => self.addons().await?.into_iter().map(|own| own.file).collect(),
            "loader-setting" | "crossplay-setting" => text(&self.config(id, own.text("setting")).await?.1).into(),
            "crossplay" => {
                let Seen::Crossplay(own) = self.see(Look::Crossplay { server: self.id.clone() }).await? else { return Ok(Value::Null) };
                own.on.into()
            }
            "modpack" => {
                let own = self.server()?.choice;
                own.pack.map(|pack: Pack| json!({ "title": pack.name, "version": pack.version, "minecraft": own.version })).into()
            }
            _ => unreachable!("{id} isn't one of a server's"),
        })
    }

    /// The words of a setting that's in a file.
    fn of_setting(&self, own: &Setting, part: &str) -> String {
        WORDS.get(&self.lang, &format!("configs.{}.{part}", own.words), &[])
    }

    /// The files that a block's settings are in, and what's in those now.
    async fn configs(&self, block: &str) -> Went<Vec<(&'static File, ConfigFile)>> {
        let (software, (_, runs), server) = (self.server()?.choice.software, self.game()?, self.id.clone());
        let (look, files) = match block {
            "set-loader-setting" | "loader-setting" => (Look::Config { server }, runs.loader(&software)),
            _ => (Look::Crossplay { server }, runs.crossplay(&software).map(|own| own.files())),
        };
        let now = match self.see(look).await? {
            Seen::Config(all) => all,
            Seen::Crossplay(own) => own.files,
            _ => Vec::new(),
        };
        let find = |own: ConfigFile| Some((files?.iter().find(|file| file.id == own.id)?, own));
        Ok(now.into_iter().filter_map(find).collect())
    }

    /// One setting, and how it is.
    async fn config(&self, block: &str, id: &str) -> Went<(&'static Setting, Value)> {
        for (file, mut now) in self.configs(block).await? {
            let Some(own) = file.settings.iter().find(|own| own.id == id) else { continue };
            if let Some(why) = now.trouble {
                return Err(format!("{}: {why}", file.called(&self.lang)));
            }
            if let Some(value) = now.all.remove(id) {
                return Ok((own, value));
            }
        }
        Err(self.say(if block.contains("loader") { "noLoaderSetting" } else { "noCrossplaySetting" }, &[("id", &id)]))
    }

    async fn find(&self, query: Query) -> Went<Answer> {
        self.ask(|asks| Wish::Find(query, self.lang.clone(), asks)).await
    }

    /// The newest there is of its software.
    async fn newest(&self) -> Went<String> {
        let (own, name) = (self.server()?, self.game()?.0.name);
        if self.game()?.1.steam().is_some() {
            return match self.see(Look::Steam { server: own.id, lang: self.lang.clone() }).await? {
                Seen::Steam { newest: Some(newest), .. } => newest.map(|own| own.build),
                _ => Err(self.no_version(name, "")),
            };
        }
        let Answer::Versions(all) = self.find(Query::Versions { game: own.game, software: own.choice.software }).await? else {
            return Err(removed(&self.lang));
        };
        all.into_iter().find(|own| !own.early).map(|own| own.id).ok_or_else(|| self.no_version(name, ""))
    }

    /// How large the server's icon is, and the file that's in.
    fn icon(&self) -> Went<(u32, &'static str)> {
        self.game()?.1.listing().and_then(|own| own.icon).ok_or_else(|| removed(&self.lang))
    }

    /// A file on this computer as a value.
    fn file_at(&self, path: &Path) -> Went {
        let about = path.metadata().map_err(|error| Problem::from(error).say(&self.lang))?;
        Ok(json!(BlockFile::of(path, about.len(), &self.here)))
    }

    fn given(&self, own: &Inputs) -> Went<Given> {
        own.file("file").map(Given::File).ok_or_else(|| Problem::gone().say(&self.lang))
    }

    async fn players(&self) -> Went<Vec<Player>> {
        Ok(self.players_and_naming().await?.0)
    }

    async fn players_and_naming(&self) -> Went<(Vec<Player>, Option<Naming>)> {
        match self.see(Look::Players { server: self.id.clone() }).await? {
            Seen::Players { all, naming, .. } => Ok((all, naming?)),
            _ => Ok(Default::default()),
        }
    }

    /// A picture of a player's face, when they have one of their own.
    async fn head(&self, name: &str) -> Went {
        let players = self.game()?.1.players();
        if !players.is_name(name) {
            return Err(WORDS.get(&self.lang, "players.badName", &[]));
        }
        let trouble = |error: anyhow::Error| explain(&error, &self.lang);
        let folder = self.with_files(|place| place.at("")).await?;
        let who = players.find(folder, name.into(), self.players_and_naming().await?.1, self.endpoints.clone(), self.lang.clone()).await.map_err(trouble)?;
        let Some(looking) = players.face(&who.id, &self.endpoints) else { return Ok(Value::Null) };
        let Some(face) = looking.await.map_err(trouble)? else { return Ok(Value::Null) };
        self.picture("heads", &who.name, face).await
    }

    /// The part of the map that has this place in it.
    async fn map_picture(&self, x: f64, z: f64, land: &str) -> Went {
        let maps = self.game()?.1.map(&self.server()?.facts.version).ok_or_else(|| Problem::gone().say(&self.lang))?;
        let side = f64::from(maps.side());
        let [x, z] = [x, z].map(|at| (at / side).floor() as i32);
        let (folder, own, lang) = (self.with_files(|place| place.at("")).await?, land.to_string(), self.lang.clone());
        let painted = spawn_blocking(move || maps.paint(&folder, &own, x, z, &lang)).await.map_err(|error| error.to_string())?;
        match painted.map_err(|error| explain(&error, &self.lang))? {
            Some(picture) => self.picture("map", &format!("{land} {x} {z}"), picture).await,
            None => Ok(Value::Null),
        }
    }

    /// The one map of its game.
    async fn ground(&self) -> Went<Ground> {
        match self.see(Look::Ground { server: self.id.clone(), draws: false }).await? {
            Seen::Ground { own: Some(own), .. } => Ok(own),
            Seen::Ground { trouble: Some(why), .. } => Err(why),
            _ => Err(removed(&self.lang)),
        }
    }

    async fn drawn_map(&self) -> Went {
        let Some(file) = self.ground().await?.picture else { return Ok(Value::Null) };
        let picture = self.with_files(move |place| Ok(std::fs::read(place.at(&file)?)?)).await?;
        self.picture("map", "map", picture).await
    }

    /// The maps that it can play.
    async fn levels(&self) -> Went<Vec<Level>> {
        let Seen::Levels { all, .. } = self.see(Look::Levels { server: self.id.clone(), pictures: Pictured::Nothing }).await? else { return Ok(Vec::new()) };
        Ok(all)
    }

    /// Those of what it loads beside its game.
    async fn plugged(&self) -> Went<Vec<Plugin>> {
        let Seen::Mods { all, .. } = self.see(Look::Mods { server: self.id.clone() }).await? else { return Ok(Vec::new()) };
        Ok(all)
    }

    async fn level_picture(&self, name: &str) -> Went {
        let levels = self.game()?.1.levels().ok_or_else(|| removed(&self.lang))?;
        // It's a part of the way to a file
        if !levels.is_name(name) {
            return Err(self.say("noMap", &[("map", &name)]));
        }
        let folder = self.with_files(|place| place.at("")).await?;
        let Some(looking) = levels.picture(&folder, name, &self.endpoints) else { return Ok(Value::Null) };
        match looking.await.map_err(|error| explain(&error, &self.lang))? {
            Some(picture) => self.picture("maps", name, picture).await,
            None => Ok(Value::Null),
        }
    }

    /// A picture that was made here, as a value.
    async fn picture(&self, folder: &str, name: &str, picture: Vec<u8>) -> Went {
        let to = world_files::folder_of(&self.id).join(folder);
        let path = to.join(format!("{name}.png"));
        let write = async {
            tokio::fs::create_dir_all(&to).await?;
            tokio::fs::write(&path, picture).await
        };
        write.await.map_err(|error| Problem::from(error).say(&self.lang))?;
        self.file_at(&path)
    }

    async fn rules(&self) -> Went<Vec<Rule>> {
        let Seen::Rules { all, .. } = self.see(Look::Rules { server: self.id.clone() }).await? else { return Ok(Vec::new()) };
        Ok(all)
    }

    async fn rule(&self, id: &str) -> Went<Rule> {
        self.rules().await?.into_iter().find(|own| own.id == id).ok_or_else(|| self.say("notReported", &[("rule", &id)]))
    }

    async fn worlds(&self) -> Went<Vec<World>> {
        let Seen::Worlds { mut all, .. } = self.see(Look::Worlds { server: self.id.clone() }).await? else { return Ok(Vec::new()) };
        all.retain(|own| own.deleted.is_none());
        Ok(all)
    }

    /// `missing` is the key of the words for when it isn't there.
    async fn world(&self, name: &str, missing: &str) -> Went<World> {
        let all = self.worlds().await?.into_iter();
        all.into_iter().find(|own| own.name.to_lowercase() == name.trim().to_lowercase()).ok_or_else(|| self.say(missing, &[("world", &name)]))
    }

    /// One that has files.
    async fn made_world(&self, name: &str) -> Went<World> {
        let world = self.world(name, "noWorld").await?;
        if world.made { Ok(world) } else { Err(self.say("notGenerated", &[("world", &name)])) }
    }

    /// What its software takes, such as `plugin`, and all that count as such.
    fn plugins(&self) -> Went<(&'static str, Vec<&'static str>)> {
        let addons = self.game()?.1.addons().ok_or_else(|| removed(&self.lang))?;
        let mods = addons.mods();
        let own = addons.kinds(&self.server()?.choice.software).into_iter().find(|own| mods.contains(own));
        Ok((own.or(mods.first().copied()).map_or("", |own| own.id), mods.iter().map(|own| own.id).collect()))
    }

    /// What its software calls a mod, for software that says which ones are on.
    fn modded(&self) -> Went<&'static str> {
        let addons = self.game()?.1.addons().filter(|own| own.notes().is_some()).ok_or_else(|| removed(&self.lang))?;
        addons.kinds(&self.server()?.choice.software).first().map(|own| own.id).ok_or_else(|| Problem::gone().say(&self.lang))
    }

    async fn addons(&self) -> Went<Vec<Addon>> {
        let Seen::Addons(own) = self.see(Look::Addons { server: self.id.clone(), lang: self.lang.clone() }).await? else { return Ok(Vec::new()) };
        Ok(own.all)
    }

    async fn project(&self, kind: &str, project: &str) -> Went<Project> {
        let look = Look::Project { server: self.id.clone(), kind: kind.into(), project: project.trim().into(), lang: self.lang.clone() };
        match self.see(look).await? {
            Seen::Project(own) => own.map(|own| *own),
            _ => Err(Problem::gone().say(&self.lang)),
        }
    }

    fn no_version(&self, what: &str, version: &str) -> String {
        if version.is_empty() { self.say("noVersion", &[("what", &what)]) } else { self.say("noVersionNumbered", &[("what", &what), ("number", &version)]) }
    }

    /// The library's ID of this, and the version of it with this number, or the best one without.
    async fn release(&self, kind: &str, project: &str, version: &str) -> Went<(String, Release)> {
        let own = self.project(kind, project).await?;
        let found = own.releases.into_iter().find(|own| version.is_empty() || own.version == version);
        Ok((own.offer.project, found.ok_or_else(|| self.no_version(&own.offer.name, version))?))
    }

    /// Installs this, and all it needs. Returns what it is on the server.
    async fn get(&self, kind: &str, project: &str, version: &str) -> Went<Addon> {
        let (project, release) = self.release(kind, project, version).await?;
        let wanted = Wanted { kind: kind.into(), project: project.clone(), release: release.id };
        // It's the first of those that came
        let file = self.have(To::Addon(Errand::Get(vec![wanted]))).await?[0].take();
        let is = |own: &Addon| own.kind == kind && (file == own.file || own.known.as_ref().is_some_and(|known| known.offer.project == project));
        let all = self.addons().await?;
        let found = all.into_iter().find(is).ok_or_else(|| self.say("noPlugin", &[("file", &file.as_str().unwrap_or(&project))]))?;
        // As it's called once the library has said which one that file is
        Ok(Addon { version: release.version, ..found })
    }

    /// The name of a modpack, and what there is of it for the server's software.
    async fn packs(&self, project: &str) -> Went<(String, Vec<PackOf>)> {
        let own = self.server()?;
        let Answer::Releases(offer, all) = self.find(Query::Releases { game: own.game, project: project.into() }).await? else {
            return Err(removed(&self.lang));
        };
        let fits = all.into_iter().filter(|release| release.choice.software == own.choice.software);
        let fits = fits.filter_map(|release| Some(PackOf { version: release.choice.pack.as_ref()?.version.clone(), choice: release.choice }));
        Ok((offer.name, fits.collect()))
    }
}

/// A version of a modpack, and what a server has with it.
struct PackOf {
    version: String,
    choice: Software,
}
