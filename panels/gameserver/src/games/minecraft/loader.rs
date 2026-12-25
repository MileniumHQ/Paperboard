//! What Minecraft's software keeps in files of its own. Each is named as the software writes it: by Paper 26.3
//! build 159, NeoForge 26.3.0.57-beta and 21.1.256, and Forge 66.0.9, 52.1.0, 47.4.10 and 14.23.5.2859. Those of
//! Paper are described as at docs.papermc.io.
use super::options::{number, switch};
use crate::games::{
    config::{File, Format, Setting},
    options::Kind,
};

pub(super) const fn setting(id: &'static str, words: &'static str, path: &'static [&'static str], kind: Kind, warning: &'static str) -> Setting {
    Setting { id, words, path, kind, warning }
}

/// What's usual is only shown for a file that's `partial`, and none of these are.
const fn decimal(least: f64, most: f64) -> Kind {
    Kind::Decimal { least, most, usual: least }
}

const fn file(name: &'static str, id: &'static str, format: Format, places: &'static [&'static str], settings: &'static [Setting]) -> File {
    File { name, id, format, places, partial: false, settings }
}

pub fn files(software: &str) -> Option<&'static [File]> {
    match software {
        "paper" => Some(&OF_PAPER),
        "neoforge" => Some(&OF_NEOFORGE),
        "forge" => Some(&OF_FORGE),
        "pumpkin" => Some(&OF_PUMPKIN),
        // It only has where the server's jar is, which is up to this program
        "fabric" => Some(&[]),
        _ => None,
    }
}

static OF_PAPER: [File; 4] = [
    file("paper-world-defaults.yml", "paper-world", Format::Yaml, &["config/paper-world-defaults.yml"], WORLD),
    file("paper-global.yml", "paper-global", Format::Yaml, &["config/paper-global.yml"], GLOBAL),
    file("spigot.yml", "spigot", Format::Yaml, &["spigot.yml"], SPIGOT),
    file("bukkit.yml", "bukkit", Format::Yaml, &["bukkit.yml"], BUKKIT),
];

/// It has another name since 26.3. What's in the world's folder counts instead of the other.
const PLACES: &[&str] =
    &["{world}/syncedconfig/neoforge-synced.toml", "config/neoforge-synced.toml", "{world}/serverconfig/neoforge-server.toml", "config/neoforge-server.toml"];

static OF_NEOFORGE: [File; 1] = [file("", "neoforge", Format::Toml, PLACES, SYNCED)];

static OF_PUMPKIN: [File; 1] = [file("pumpkin.toml", "pumpkin", Format::Toml, &["pumpkin.toml"], PUMPKIN)];

static OF_FORGE: [File; 2] = [
    file("forge-server.toml (active world)", "forge-server", Format::Toml, &["{world}/serverconfig/forge-server.toml"], SERVER),
    file("forge.cfg", "forge-cfg", Format::Forge, &["config/forge.cfg"], BEFORE),
];

const WORLD: &[Setting] = &[
    setting("paper.anti-xray", "paper.antiXray", &["anticheat", "anti-xray", "enabled"], switch(false), ""),
    setting("paper.anti-xray-mode", "paper.antiXrayMode", &["anticheat", "anti-xray", "engine-mode"], Kind::Pick { of: &["1", "2", "3"], usual: "1" }, ""),
    setting(
        "paper.redstone",
        "paper.redstone",
        &["misc", "redstone-implementation"],
        Kind::Pick { of: &["VANILLA", "EIGENCRAFT", "ALTERNATE_CURRENT"], usual: "VANILLA" },
        "",
    ),
    setting("paper.per-player-mob-spawns", "paper.perPlayerMobSpawns", &["entities", "spawning", "per-player-mob-spawns"], switch(false), ""),
    setting("paper.optimize-explosions", "paper.optimizeExplosions", &["environment", "optimize-explosions"], switch(false), ""),
    setting("paper.max-entity-collisions", "paper.maxEntityCollisions", &["collisions", "max-entity-collisions"], number(0, 1000, 0), ""),
    setting("paper.mob-spawner-tick-rate", "paper.mobSpawnerTickRate", &["tick-rates", "mob-spawner"], number(-1, 72000, 0), ""),
    setting("paper.loot-replenish", "paper.lootReplenish", &["lootables", "auto-replenish"], switch(false), ""),
    setting("paper.treasure-maps", "paper.treasureMaps", &["environment", "treasure-maps", "enabled"], switch(false), ""),
    setting("paper.enderpearl-exploit", "paper.enderpearlExploit", &["fixes", "disable-unloaded-chunk-enderpearl-exploit"], switch(false), ""),
    setting("paper.end-credits", "paper.endCredits", &["misc", "disable-end-credits"], switch(false), ""),
];

const GLOBAL: &[Setting] = &[
    setting("paper.max-joins-per-tick", "paper.maxJoinsPerTick", &["misc", "max-joins-per-tick"], number(1, 1000, 0), ""),
    setting("paper.chunk-load-rate", "paper.chunkLoadRate", &["chunk-loading-basic", "player-max-chunk-load-rate"], number(-1, 10000, 0), ""),
    setting("paper.chunk-send-rate", "paper.chunkSendRate", &["chunk-loading-basic", "player-max-chunk-send-rate"], number(-1, 10000, 0), ""),
    setting("paper.piston-duplication", "paper.pistonDuplication", &["unsupported-settings", "allow-piston-duplication"], switch(false), "exploit"),
    setting("paper.headless-pistons", "paper.headlessPistons", &["unsupported-settings", "allow-headless-pistons"], switch(false), "exploit"),
    setting(
        "paper.permanent-block-break",
        "paper.permanentBlockBreak",
        &["unsupported-settings", "allow-permanent-block-break-exploits"],
        switch(false),
        "exploit",
    ),
];

const SPIGOT: &[Setting] = &[
    setting("spigot.item-despawn-rate", "spigot.itemDespawnRate", &["world-settings", "default", "item-despawn-rate"], number(0, 72000, 0), ""),
    setting("spigot.item-merge-radius", "spigot.itemMergeRadius", &["world-settings", "default", "merge-radius", "item"], decimal(0.0, 16.0), ""),
    setting("spigot.mob-spawn-range", "spigot.mobSpawnRange", &["world-settings", "default", "mob-spawn-range"], number(1, 32, 0), ""),
    setting("spigot.max-tnt-per-tick", "spigot.maxTntPerTick", &["world-settings", "default", "max-tnt-per-tick"], number(-1, 100000, 0), ""),
];

const BUKKIT: &[Setting] = &[
    setting("bukkit.allow-end", "bukkit.allowEnd", &["settings", "allow-end"], switch(false), ""),
    setting("bukkit.monster-limit", "bukkit.monsterLimit", &["spawn-limits", "monsters"], number(0, 1000, 0), ""),
    setting("bukkit.animal-limit", "bukkit.animalLimit", &["spawn-limits", "animals"], number(0, 1000, 0), ""),
];

const SYNCED: &[Setting] = &[
    setting("neoforge.remove-erroring-block-entities", "forgeFamily.removeErroringBlockEntities", &["removeErroringBlockEntities"], switch(false), "crash"),
    setting("neoforge.remove-erroring-entities", "forgeFamily.removeErroringEntities", &["removeErroringEntities"], switch(false), "crash"),
    setting("neoforge.full-bounding-box-ladders", "forgeFamily.fullBoundingBoxLadders", &["fullBoundingBoxLadders"], switch(false), ""),
    setting("neoforge.advertise-to-lan", "forgeFamily.advertiseToLan", &["advertiseDedicatedServerToLan"], switch(false), ""),
];

const SERVER: &[Setting] = &[
    setting(
        "forge.remove-erroring-block-entities",
        "forgeFamily.removeErroringBlockEntities",
        &["server", "removeErroringBlockEntities"],
        switch(false),
        "crash",
    ),
    setting("forge.remove-erroring-entities", "forgeFamily.removeErroringEntities", &["server", "removeErroringEntities"], switch(false), "crash"),
    setting("forge.full-bounding-box-ladders", "forgeFamily.fullBoundingBoxLadders", &["server", "fullBoundingBoxLadders"], switch(false), ""),
    setting("forge.advertise-to-lan", "forgeFamily.advertiseToLan", &["server", "advertiseDedicatedServerToLan"], switch(false), ""),
    setting("forge.use-item-duration-zero", "forge.useItemDurationZero", &["server", "useItemWithDurationZero"], switch(false), ""),
    setting("forge.zombie-summon-chance", "forge.zombieSummonChance", &["server", "zombieBaseSummonChance"], decimal(0.0, 1.0), ""),
    setting("forge.zombie-baby-chance", "forge.zombieBabyChance", &["server", "zombieBabyChance"], decimal(0.0, 1.0), ""),
];

/// Of 0.3.0.
const PUMPKIN: &[Setting] = &[
    setting("pumpkin.bedrock", "pumpkin.bedrock", &["networking", "bedrock", "enabled"], switch(false), ""),
    setting("pumpkin.nether", "pumpkin.nether", &["allow_nether"], switch(true), ""),
    setting("pumpkin.end", "pumpkin.end", &["allow_end"], switch(true), ""),
    setting("pumpkin.pvp", "pumpkin.pvp", &["pvp", "enabled"], switch(true), ""),
    setting("pumpkin.spawn-protection", "pumpkin.spawnProtection", &["spawn_protection"], number(0, 1000, 16), ""),
    setting("pumpkin.telemetry", "pumpkin.telemetry", &["telemetry", "enabled"], switch(true), ""),
];

/// Of 1.12.2.
const BEFORE: &[Setting] = &[
    setting("forge-cfg.remove-erroring-entities", "forgeCfg.removeErroringEntities", &["general", "removeErroringEntities"], switch(false), "crash"),
    setting(
        "forge-cfg.remove-erroring-tile-entities",
        "forgeCfg.removeErroringTileEntities",
        &["general", "removeErroringTileEntities"],
        switch(false),
        "crash",
    ),
    setting("forge-cfg.full-bounding-box-ladders", "forgeCfg.fullBoundingBoxLadders", &["general", "fullBoundingBoxLadders"], switch(false), ""),
    setting("forge-cfg.zombie-summon-chance", "forgeCfg.zombieSummonChance", &["general", "zombieBaseSummonChance"], decimal(0.0, 1.0), ""),
    setting("forge-cfg.zombie-baby-chance", "forgeCfg.zombieBabyChance", &["general", "zombieBabyChance"], decimal(0.0, 1.0), ""),
    setting("forge-cfg.fix-vanilla-cascading", "forgeCfg.fixVanillaCascading", &["general", "fixVanillaCascading"], switch(false), ""),
];
