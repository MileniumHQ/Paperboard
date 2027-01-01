//! What servers have for agents and scripts by their game.
use std::path::Path;

use paper::blocks::BlockFile;

use super::*;
use crate::{
    catalog::SOME,
    games::{
        config::{File, Setting},
        steam::workshop::pasted,
    },
    listing::icon_in,
    offer::{SEED, key_of},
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

fn addon_value(own: &Addon) -> Value {
    json!({ "file": own.file, "name": own.name, "version": Some(&own.version).filter(|own| !own.is_empty()) })
}

/// Each once, though several can have the same.
fn versions(all: impl Iterator<Item = String>) -> Value {
    let mut own: Vec<String> = Vec::new();
    all.for_each(|version| own.extend((!own.contains(&version)).then_some(version)));
    choices(own.into_iter().map(|version| (version.clone(), version)))
}

impl OnServer {
    pub(super) async fn game_choices(&self, id: &str, input: &str, own: &Inputs) -> Went {
        Ok(match (id, input) {
            (_, "rule") => choices(self.rules().await?.into_iter().map(|own| (own.name, own.id))),
            (_, "world") => choices(self.worlds().await?.into_iter().map(|own| (own.name.clone(), own.name))),
            ("set-plugin" | "delete-plugin", _) => choices(self.plugged().await?.into_iter().map(|own| (own.title, own.file))),
            (_, "item") => {
                let look = Look::Shop { server: self.id.clone(), typed: String::new(), lang: self.lang.clone() };
                let Seen::Shop(all) = self.see(look).await? else { return Ok(json!([])) };
                choices(all?.all.into_iter().map(|own| (own.title.clone(), own.item().into())))
            }
            (_, "plugin") => {
                let kind = self.plugins()?[0].into();
                let look = Look::Library { server: self.id.clone(), kind, typed: String::new(), many: SOME, lang: self.lang.clone() };
                match self.see(look).await? {
                    Seen::Library { trouble: Some(why), .. } => return Err(why),
                    Seen::Library { all, .. } => choices(all.into_iter().map(|own| (own.name, own.project))),
                    _ => json!([]),
                }
            }
            (_, "setting") => {
                let all = self.configs(id).await?.into_iter();
                let label = |file: &File, own: &Setting| format!("{} ({})", self.of_setting(own, "name"), file.called(&self.lang));
                choices(all.flat_map(|(file, now)| {
                    let there = file.settings.iter().filter(move |own| now.all.contains_key(own.id));
                    there.map(move |own| (label(file, own), own.id.to_string()))
                }))
            }
            (_, "value") => {
                let (own, _) = self.config(id, own.text("setting")).await?;
                can_be(&own.kind, |id| self.of_setting(own, id))
            }
            ("install-software", _) => {
                let server = self.server()?;
                let software = Some(own.text("software")).filter(|own| !own.is_empty()).unwrap_or(&server.choice.software).to_string();
                if self.game()?.1.steam().is_some() {
                    let newest = self.newest(&software).await?;
                    return Ok(choices([(newest.clone(), newest)]));
                }
                let Answer::Versions(all) = self.find(Query::Versions { game: server.game, software }).await? else { return Ok(json!([])) };
                versions(all.into_iter().filter(|own| !own.early).map(|own| own.id))
            }
            ("install-modpack", _) => versions(self.packs(own.text("modpack").trim()).await?.1.into_iter().map(|own| own.version)),
            _ => {
                let (kind, project) = match id {
                    "install-datapack" => (DATAPACK, own.text("datapack")),
                    "set-resource-pack" => (RESOURCE_PACK, own.text("pack")),
                    _ => (self.plugins()?[0], own.text("plugin")),
                };
                versions(self.project(kind, project).await?.releases.into_iter().map(|own| own.version))
            }
        })
    }

    pub(super) async fn game_command(&self, id: &str, own: &Inputs) -> Went {
        let who = || Who { id: String::new(), name: own.text("player").into() };
        // Without a reason they're told the one that the page gives, in games that have that
        let has_usual = self.game()?.1.players().plain().is_some();
        let why = |usual: &str| if own.text("reason").is_empty() && has_usual { usual } else { own.text("reason") }.to_string();
        let order = match id {
            "make-admin" | "remove-admin" => Some(Order::Operator { who: who(), on: id == "make-admin" }),
            "kick-player" => Some(Order::Kick { who: who(), why: why(KICKED) }),
            "ban-player" => Some(Order::Ban { who: who(), why: why(BANNED) }),
            "unban-player" => Some(Order::Pardon(who())),
            "kill-player" => Some(Order::Kill(who())),
            "whitelist-player" | "unwhitelist-player" => Some(Order::Allow { who: who(), on: id == "whitelist-player" }),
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
                let how = |field: Field| {
                    let given = own.get(&key_of(field.id)).cloned();
                    Some((field.id.to_string(), given.or_else(|| Some(field.kind.usual()).filter(|own| own != ""))?))
                };
                let new = self.game()?.1.fields("", "").into_iter().filter(|own| own.page == Page::NewWorld).filter_map(how).collect();
                self.have(To::World(Deed::Choose { name: own.text("world").trim().into(), new: Some(new) })).await
            }
            "create-world" => {
                let seed = Some(own.text(SEED).trim()).filter(|own| !own.is_empty()).map(|own| ("level-seed".to_string(), own.into()));
                self.have(To::World(Deed::Choose { name: own.text("world").trim().into(), new: Some(seed.into_iter().collect()) })).await
            }
            "delete-world" => {
                let world = self.made_world(own.text("world")).await?;
                self.have(To::World(Deed::Delete(world.name))).await
            }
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
            "set-plugin" => self.have(To::Mods(Modding::Turn { file: own.text("file").into(), on: own.flag("on") })).await,
            "delete-plugin" => self.have(To::Mods(Modding::Remove(own.text("file").into()))).await,
            "upload-plugin" if self.game()?.1.mods().is_some() => self.have(To::Mods(Modding::Add(self.given(own)?))).await,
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
            "install-datapack" => Ok(addon_value(&self.get(DATAPACK, own.text("datapack"), own.text("version")).await?)),
            "remove-datapack" => {
                let file = own.text("file");
                let found = self.addons().await?.into_iter().find(|own| own.kind == DATAPACK && own.file == file);
                let found = found.ok_or_else(|| self.say("noDatapack", &[("datapack", &file)]))?;
                self.have(To::Addon(Errand::Remove { kind: found.kind, files: vec![found.file] })).await
            }
            "upload-datapack" => self.have(To::Addon(Errand::Add { kind: DATAPACK.into(), given: self.given(own)? })).await,
            "set-resource-pack" if own.text("pack").contains("://") => {
                self.have(To::Addon(Errand::Link { kind: RESOURCE_PACK.into(), url: own.text("pack").trim().into() })).await
            }
            "set-resource-pack" => {
                let (project, release) = self.release(RESOURCE_PACK, own.text("pack"), own.text("version")).await?;
                self.have(To::Addon(Errand::Get(vec![Wanted { kind: RESOURCE_PACK.into(), project, release: release.id }]))).await
            }
            "remove-resource-pack" => self.have(To::Addon(Errand::Remove { kind: RESOURCE_PACK.into(), files: Vec::new() })).await,
            // The Steam Workshop has one of each, whose version its file says
            "install-plugin" if self.counts() => {
                let (project, version) = (own.text("plugin").trim(), own.text("version"));
                if !version.is_empty() {
                    return Err(self.no_version(project, version));
                }
                let wanted = Wanted { kind: self.plugins()?[0].into(), project: project.into(), release: String::new() };
                self.have(To::Addon(Errand::Get(vec![wanted]))).await?;
                Ok(Value::Null)
            }
            "install-plugin" => {
                self.get(self.plugins()?[0], own.text("plugin"), own.text("version")).await?;
                Ok(Value::Null)
            }
            "update-plugins" => {
                let went = self.have(To::Addon(Errand::Update { kind: self.plugins()?[0].into(), file: None })).await?;
                let Updated { done, failed, unknown, .. } = serde_json::from_value(went).unwrap_or_default();
                let mut problems: Vec<String> = failed.into_iter().map(|(name, why)| format!("{name}: {why}")).collect();
                if !unknown.is_empty() {
                    problems.push(self.say("modsGone", &[("count", &unknown.len()), ("mods", &unknown.join(", "))]));
                }
                if problems.is_empty() { Ok(done.into()) } else { Err(problems.join("\n")) }
            }
            "remove-plugin" => {
                let (file, kinds) = (own.text("file"), self.plugins()?);
                let found = self.addons().await?.into_iter().find(|own| kinds.contains(&&*own.kind) && own.file == file);
                let found = found.ok_or_else(|| self.say("noPlugin", &[("file", &file)]))?;
                self.have(To::Addon(Errand::Remove { kind: found.kind, files: vec![found.file] })).await
            }
            "remove-all-plugins" => self.have(To::Addon(Errand::RemoveAll)).await,
            "upload-plugin" => self.have(To::Addon(Errand::Add { kind: self.plugins()?[0].into(), given: self.given(own)? })).await,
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
        Ok(match id {
            "players" => self.players_value().await?,
            "sourcemod" => {
                let facts = self.server()?.facts;
                self.game()?.1.mods().is_some_and(|own| own.is_on(&facts)).into()
            }
            "player-statistics" => {
                let (all, name) = (self.players().await?, own.text("player"));
                if name.is_empty() {
                    return Ok(all.iter().filter_map(player_value).collect());
                }
                let found = all.iter().find(|own| own.who.is(name)).and_then(player_value);
                json!([found.ok_or_else(|| self.say("noStats", &[("player", &name)]))?])
            }
            "player-head" => self.head(own.text("player")).await?,
            "map-picture" if self.game()?.1.terrain().is_some() => self.drawn_map().await?,
            "map-picture" if self.game()?.1.levels().is_some() => match (own.text("map").trim(), self.current_map()?) {
                ("", None) => return Err(self.say("noMapYet", &[])),
                ("", Some(map)) => self.level_picture(&map).await?,
                (map, _) => self.level_picture(map).await?,
            },
            "map-picture" => {
                let land = Some(own.text("dimension")).filter(|own| !own.is_empty()).unwrap_or("overworld");
                self.map_picture(own.number("x").unwrap_or_default(), own.number("z").unwrap_or_default(), land).await?
            }
            "maps" => {
                let Seen::Levels { all, cycle, .. } = self.see(Look::Levels { server: self.id.clone(), pictures: Pictured::Nothing }).await? else {
                    return Ok(Value::Null);
                };
                let names = |of: &mut dyn Iterator<Item = &Level>| of.map(|own| own.name.clone()).collect::<Vec<_>>();
                json!({
                    "all": names(&mut all.iter()),
                    "current": self.current_map()?,
                    "rotation": cycle.map(|own| own.maps).unwrap_or_default(),
                    "workshop": names(&mut all.iter().filter(|own| own.shared)),
                })
            }
            "game-rules" => self.rules().await?.into_iter().map(|own| (own.id, own.value)).collect::<Map<_, _>>().into(),
            "worlds" => {
                let one = |own: World| {
                    let has = |part: &str| own.parts.iter().any(|own| own == part);
                    json!({ "name": own.name, "active": own.active, "generated": own.made, "nether": has("nether"), "end": has("end") })
                };
                self.worlds().await?.into_iter().map(one).collect()
            }
            "update" => {
                let (own, latest) = (self.server()?, self.newest(&self.server()?.choice.software).await?);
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
            "figures" => {
                let mut all = Map::new();
                if self.game()?.1.measures().is_some() {
                    let Seen::Measures(own) = self.see(Look::Measures { server: self.id.clone() }).await? else { return Ok(Value::Null) };
                    let own = own?;
                    all.extend(["server-fps", "in-game-days", "entities"].iter().filter_map(|id| Some((id.to_string(), own.get(id)?.clone()))));
                } else {
                    all.insert("bots".into(), self.game()?.1.players().bots(&self.server()?.live).len().into());
                }
                all.into()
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
            "datapacks" => self.addons().await?.iter().filter(|own| own.kind == DATAPACK).map(addon_value).collect(),
            "resource-pack" => {
                let Seen::Options { all, .. } = self.see(Look::Options { server: self.id.clone() }).await? else { return Ok(Value::Null) };
                self.game()?.1.addons().and_then(|own| own.link(&all)).map(|own| own.url).into()
            }
            "plugins" if self.game()?.1.mods().is_some() => {
                self.plugged().await?.into_iter().map(|own| json!({ "file": own.file, "name": own.title, "on": own.on })).collect()
            }
            "plugins" => {
                let kinds = self.plugins()?;
                self.addons().await?.iter().filter(|own| kinds.contains(&&*own.kind)).map(addon_value).collect()
            }
            "loader-settings" => self.settings(id).await?,
            "crossplay" => {
                let Seen::Crossplay(own) = self.see(Look::Crossplay { server: self.id.clone() }).await? else { return Ok(Value::Null) };
                json!({ "on": own.on, "settings": self.settings(id).await? })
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
        let (choice, (_, runs), server) = (self.server()?.choice, self.game()?, self.id.clone());
        let (look, files) = match block {
            "set-loader-setting" | "loader-settings" => (Look::Config { server }, runs.loader(&choice.software)),
            _ => (Look::Crossplay { server }, runs.crossplay(&choice.software, &choice.version).map(|own| own.files())),
        };
        let now = match self.see(look).await? {
            Seen::Config(all) => all,
            Seen::Crossplay(own) => own.files,
            _ => Vec::new(),
        };
        let find = |own: ConfigFile| Some((files?.iter().find(|file| file.id == own.id)?, own));
        Ok(now.into_iter().filter_map(find).collect())
    }

    /// How all of them are, by ID.
    async fn settings(&self, block: &str) -> Went {
        let mut all = Map::new();
        for (file, now) in self.configs(block).await? {
            if let Some(why) = now.trouble {
                return Err(format!("{}: {why}", file.called(&self.lang)));
            }
            all.extend(now.all);
        }
        Ok(all.into())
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

    /// The newest there is of this software.
    pub(super) async fn newest(&self, software: &str) -> Went<String> {
        let (own, name) = (self.server()?, self.game()?.0.name);
        if self.game()?.1.steam().is_some() {
            return match self.see(Look::Steam { server: own.id, lang: self.lang.clone() }).await? {
                Seen::Steam { newest: Some(newest), .. } => newest.map(|own| own.build),
                _ => Err(self.no_version(name, "")),
            };
        }
        let Answer::Versions(all) = self.find(Query::Versions { game: own.game, software: software.into() }).await? else {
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

    /// Everyone, with what each may do.
    async fn players_value(&self) -> Went {
        let (server, runs) = (self.server()?, self.game()?.1);
        let mut all = self.players().await?;
        // SourceMod's admins are in files of its own, and someone who was never here can be one too
        if let Some(mods) = runs.mods().filter(|_| runs.players().holds_back(&server.facts).is_none()) {
            let folder = self.with_files(|place| place.at("")).await?;
            for id in mods.admins(&folder).map_err(|error| format!("{error:#}"))? {
                match all.iter_mut().find(|own| own.who.id == id) {
                    Some(own) => own.operator = true,
                    None => all.push(Player { who: Who { name: id.clone(), id }, operator: true, ..Default::default() }),
                }
            }
        }
        let one = |own: Player| {
            json!({
                "name": own.who.name,
                "id": Some(own.who.id).filter(|id| !id.is_empty()),
                "online": server.live.players.iter().any(|name| name.eq_ignore_ascii_case(&own.who.name)),
                "admin": own.operator,
                "whitelisted": own.whitelisted,
                "banned": own.banned.is_some(),
            })
        };
        Ok(all.into_iter().map(one).collect())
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

    /// What a running server plays, once it said so.
    fn current_map(&self) -> Went<Option<String>> {
        let own = self.server()?;
        Ok(self.game()?.1.levels().filter(|_| own.live.status == Status::Online).and_then(|levels| levels.playing(&own.live)))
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

    /// Whether what it loads comes from the Steam Workshop, and says itself which ones are on.
    fn counts(&self) -> bool {
        self.game().is_ok_and(|(_, runs)| runs.addons().is_some_and(|own| own.notes().is_some()))
    }

    /// What its software takes, such as `plugin`, and then all else that counts as such.
    fn plugins(&self) -> Went<Vec<&'static str>> {
        let addons = self.game()?.1.addons().ok_or_else(|| removed(&self.lang))?;
        let (mods, takes) = (addons.mods(), addons.kinds(&self.server()?.choice.software, &self.server()?.choice.version));
        let own = takes.into_iter().filter(|own| self.counts() || mods.contains(own)).map(|own| own.id);
        let all: Vec<_> = own.chain(mods.iter().map(|own| own.id)).collect();
        if all.is_empty() { Err(Problem::gone().say(&self.lang)) } else { Ok(all) }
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

    pub(super) fn no_version(&self, what: &str, version: &str) -> String {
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
