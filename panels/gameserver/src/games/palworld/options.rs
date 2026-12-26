//! What can be set about a server. Most of it is in the game's own file.
use std::path::Path;

use anyhow::{Context, Result, bail};
use serde_json::{Map, Value};

use super::{
    ADMIN, PASSWORD, PORT,
    ini::{self, Ini, Kind as Raw},
};
use crate::{
    WORDS,
    games::{
        Its,
        options::{Field, Kind, Page},
        release::FOLDER,
    },
    list::Saved,
};

pub const DESCRIPTION: &str = "ServerDescription";
/// These are in the panel's settings, as the game is told them when it starts.
pub const COMMUNITY: &str = "community";
const OURS: [&str; 2] = ["port", COMMUNITY];

pub const CONFIG: &str = if cfg!(windows) { "Config/WindowsServer" } else { "Config/LinuxServer" };

/// Where they are in the server's folder.
pub const FILE: &str = if cfg!(windows) { "saved/Config/WindowsServer/PalWorldSettings.ini" } else { "saved/Config/LinuxServer/PalWorldSettings.ini" };
/// One of the game's that comes with it, which says how everything usually is.
const FIRST: &str = "DefaultPalWorldSettings.ini";

pub fn fields() -> Vec<Field> {
    let of = |id, kind| Field { id, page: Page::Options, kind, section: "" };
    let switch = |id, usual| of(id, Kind::Switch { usual });
    let number = |id, least, most, usual| of(id, Kind::Number { least, most, usual });
    let rate = |id, least, most| Field { section: "balance", ..of(id, Kind::Decimal { least, most, usual: 1. }) };
    let advanced = |own| Field { page: Page::Advanced, ..own };
    let penalties = &["None", "Item", "ItemAndEquipment", "All"];
    vec![
        of("ServerName", Kind::Text { usual: "Default Palworld Server", optional: true, longest: 64 }),
        of(DESCRIPTION, Kind::Message),
        of(PASSWORD, Kind::Secret { name: "palworld-join-password" }),
        number("ServerPlayerMaxNum", 1, 32, 32),
        number("port", 1, 65535, PORT.into()),
        switch(COMMUNITY, false),
        of("DeathPenalty", Kind::Pick { of: penalties, usual: "Item" }),
        switch("bIsPvP", false),
        switch("bEnablePlayerToPlayerDamage", false),
        switch("bEnableFriendlyFire", false),
        switch("bHardcore", false),
        switch("bPalLost", false),
        switch("bEnableInvaderEnemy", true),
        switch("bEnableFastTravel", true),
        switch("bIsStartLocationSelectByMap", false),
        switch("bShowPlayerList", false),
        switch("bIsShowJoinLeftMessage", true),
        switch("bEnableVoiceChat", false),
        rate("ExpRate", 0.1, 20.),
        rate("PalCaptureRate", 0.5, 2.),
        rate("PalSpawnNumRate", 0.5, 3.),
        rate("DayTimeSpeedRate", 0.1, 5.),
        rate("NightTimeSpeedRate", 0.1, 5.),
        rate("PalDamageRateAttack", 0.1, 5.),
        rate("PalDamageRateDefense", 0.1, 5.),
        rate("PlayerDamageRateAttack", 0.1, 5.),
        rate("PlayerDamageRateDefense", 0.1, 5.),
        rate("PlayerStomachDecreaceRate", 0.1, 5.),
        rate("PlayerStaminaDecreaceRate", 0.1, 5.),
        rate("PalStomachDecreaceRate", 0.1, 5.),
        rate("PalStaminaDecreaceRate", 0.1, 5.),
        rate("WorkSpeedRate", 0.1, 5.),
        rate("CollectionDropRate", 0.5, 3.),
        rate("EnemyDropItemRate", 0.5, 3.),
        rate("PalEggDefaultHatchingTime", 0., 240.),
        advanced(of(ADMIN, Kind::Secret { name: "palworld-admin-password" })),
        advanced(number("BaseCampMaxNumInGuild", 1, 10, 4)),
        advanced(number("BaseCampWorkerMaxNum", 1, 50, 15)),
        advanced(number("GuildPlayerMaxNum", 1, 100, 20)),
        advanced(number("AutoSaveSpan", 30, 3600, 30)),
        advanced(switch("bIsUseBackupSaveData", true)),
        advanced(number("DropItemMaxNum", 100, 10_000, 3000)),
        advanced(number("MaxBuildingLimitNum", 0, 100_000, 0)),
        advanced(number("ChatPostLimitPerMinute", 1, 600, 30)),
        advanced(number("SupplyDropSpan", 1, 1440, 180)),
        advanced(switch("bAllowClientMod", true)),
        advanced(switch("bUseAuth", true)),
    ]
}

/// How the file has one. `None` for what isn't in there.
fn raw(field: &Field) -> Option<Raw> {
    if OURS.contains(&field.id) {
        return None;
    }
    Some(match field.kind {
        Kind::Switch { .. } => Raw::Switch,
        Kind::Text { .. } | Kind::Message => Raw::Text,
        Kind::Pick { .. } => Raw::Name,
        // It has decimals there, though nobody needs them
        Kind::Decimal { .. } | Kind::Slider { .. } => Raw::Decimal,
        Kind::Number { .. } if field.id == "AutoSaveSpan" => Raw::Decimal,
        Kind::Number { .. } => Raw::Whole,
        Kind::Secret { .. } => return None,
    })
}

/// How one is set in the panel's settings.
pub fn value(settings: &Map<String, Value>, id: &str) -> Value {
    fields().iter().find(|own| own.id == id).map(|own| own.value(settings)).unwrap_or_default()
}

fn load(folder: &Path, first: &Path, lang: &str) -> Result<Option<Ini>> {
    Ini::load(&folder.join(FILE), first, lang)
}

/// The server's settings, or before it has any those that it will have. `None` before the game is there.
pub fn ini(folder: &Path, lang: &str) -> Result<Option<Ini>> {
    load(folder, &folder.join(FOLDER).join(FIRST), lang)
}

/// Only its own.
pub fn own_ini(folder: &Path, lang: &str) -> Result<Option<Ini>> {
    load(folder, Path::new(""), lang)
}

pub fn read(saved: &Saved, folder: &Path) -> Result<Map<String, Value>> {
    let ini = ini(folder, "en")?;
    let one = |own: &Field| {
        let there = raw(own).and_then(|raw| ini.as_ref()?.get(own.id, raw));
        let there = there.map(|there| own.kind.fit(&there).unwrap_or(there));
        (own.id.to_string(), there.unwrap_or_else(|| own.value(&saved.settings)))
    };
    Ok(fields().iter().map(one).collect())
}

pub fn set(saved: &mut Saved, folder: &Path, changes: &Map<String, Value>) -> Result<()> {
    let mut ini = None;
    for own in fields() {
        let Some(value) = changes.get(own.id).and_then(|value| own.kind.fit(value)) else { continue };
        let Some(raw) = raw(&own) else {
            saved.settings.insert(own.id.into(), value);
            continue;
        };
        if ini.is_none() {
            ini = Some(self::ini(folder, "en")?.with_context(|| WORDS.get("en", "palworld.installFirst", &[]))?);
        }
        if let Some(ini) = &mut ini {
            ini.set(own.id, raw, &value)?;
        }
    }
    ini.map_or(Ok(()), |own| own.save())
}

/// Nothing in quotes there can have a quote in it. The game has no way to write one.
pub fn check(its: &Its, all: &Map<String, Value>) -> Result<()> {
    for own in fields().iter().filter(|own| matches!(own.kind, Kind::Text { .. } | Kind::Message | Kind::Secret { .. })) {
        if all.get(own.id).and_then(Value::as_str).is_some_and(|own| !ini::is_text(own)) {
            let name = WORDS.get(its.lang, &format!("options.palworld.{}.name", own.id), &[]);
            bail!(WORDS.get(its.lang, "palworld.ini.noQuotes", &[("key", &name)]));
        }
    }
    if let Some(Value::String(own)) = all.get(DESCRIPTION)
        && own.chars().count() > super::LONGEST as usize
    {
        bail!(WORDS.get(its.lang, "palworld.tooLong", &[("max", &super::LONGEST)]));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::json;

    use super::*;

    #[test]
    fn options_are_in_the_file_of_the_game_and_passwords_only_while_it_starts() {
        let folder = tempfile::tempdir().unwrap();
        let folder = folder.path();
        let mut saved: Saved =
            serde_json::from_value(json!({"id": "one", "name": "", "game": "palworld", "directory": "", "settings": {"port": 9000}})).unwrap();
        assert_eq!(read(&saved, folder).unwrap()["ExpRate"], json!(1.));
        assert!(set(&mut saved, folder, &Map::from_iter([("ExpRate".to_string(), json!(2))])).is_err());

        fs::create_dir_all(folder.join(FOLDER)).unwrap();
        let first =
            "OptionSettings=(ExpRate=1.000000,DeathPenalty=Item,AutoSaveSpan=30.000000,ServerName=\"Mine\",AdminPassword=\"\",ServerPassword=\"\",Other=(A,B))";
        fs::write(folder.join(FOLDER).join(FIRST), first).unwrap();
        let changes = json!({"ExpRate": 2.5, "DeathPenalty": "All", "AutoSaveSpan": 60, "community": true, "ServerDescription": "Hi, (all)"});
        set(&mut saved, folder, changes.as_object().unwrap()).unwrap();
        let all = read(&saved, folder).unwrap();
        for (id, value) in changes.as_object().unwrap() {
            assert_eq!(&all[id], value, "{id}");
        }
        assert_eq!((&all["port"], &all["ServerName"], saved.settings.get("ExpRate")), (&json!(9000), &json!("Mine"), None));

        let path = folder.join(FILE);
        let text = fs::read_to_string(&path).unwrap();
        fs::write(&path, text.replace("AdminPassword=\"\"", "AdminPassword=\"a\"").replace("ServerPassword=\"\"", "ServerPassword=\"b\"")).unwrap();
        super::super::launch::forget(folder).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), text);
    }
}
