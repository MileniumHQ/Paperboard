//! What can be set about a server, which the panel keeps in its own settings, and what the game reads of it.
use serde_json::{Map, Value, json};

use super::{PORT, worlds::OPTION};
use crate::games::{
    Secrets,
    options::{Field, Kind, Page},
};

const PRESETS: &[&str] = &["default", "rich-resources", "marathon", "death-world", "death-world-marathon", "rail-world", "ribbon-world", "lakes", "island"];

const fn switch(usual: bool) -> Kind {
    Kind::Switch { usual }
}

const fn number(least: i64, most: i64, usual: i64) -> Kind {
    Kind::Number { least, most, usual }
}

const fn text(usual: &'static str, longest: usize) -> Kind {
    Kind::Text { usual, optional: usual.is_empty(), longest }
}

/// Each with its page and section, and what the game calls it in the settings of a run.
const ALL: [(&str, Kind, Page, &str, &str); 24] = {
    use Page::{Advanced, NewWorld, Options};
    [
        ("name", text("Factorio", 50), Options, "", "name"),
        ("description", text("", 500), Options, "", "description"),
        ("password", Kind::Secret { name: "factorio-join-password" }, Options, "", ""),
        ("port", number(1024, 65535, PORT as i64), Options, "", ""),
        ("maxPlayers", number(0, 65535, 0), Options, "", "max_players"),
        ("verifyUsers", switch(true), Options, "", "require_user_verification"),
        ("whitelist", switch(false), Options, "", ""),
        ("lan", switch(true), Options, "listing", ""),
        ("public", switch(false), Options, "listing", ""),
        ("username", text("", 100), Options, "listing", ""),
        ("token", Kind::Secret { name: "factorio-factorio-token" }, Options, "listing", ""),
        ("allowCommands", Kind::Pick { of: &["admins-only", "true", "false"], usual: "admins-only" }, Options, "gameplay", ""),
        ("autoPause", switch(true), Options, "gameplay", "auto_pause"),
        ("autoPauseConnect", switch(false), Options, "gameplay", "auto_pause_when_players_connect"),
        ("onlyAdminsPause", switch(true), Options, "gameplay", "only_admins_can_pause_the_game"),
        ("afkKick", number(0, 1440, 0), Options, "gameplay", "afk_autokick_interval"),
        ("autosaveInterval", number(0, 1440, 10), Advanced, "", "autosave_interval"),
        ("autosaveSlots", number(1, 100, 5), Advanced, "", "autosave_slots"),
        ("returningPlayers", switch(false), Advanced, "", "ignore_player_limit_for_returning_players"),
        ("uploadSlots", number(0, 100, 5), Advanced, "", "max_upload_slots"),
        ("uploadSpeed", number(0, 1_000_000, 0), Advanced, "", "max_upload_in_kilobytes_per_second"),
        (OPTION, text("World", 60), NewWorld, "", ""),
        ("preset", Kind::Pick { of: PRESETS, usual: "default" }, NewWorld, "", ""),
        ("seed", text("", 10), NewWorld, "", ""),
    ]
};
const SPACE_AGE: Field = Field { id: "spaceAge", page: Page::NewWorld, kind: switch(true), section: "" };

pub fn fields() -> Vec<Field> {
    ALL.iter().map(|(id, kind, page, section, _)| Field { id, page: *page, kind: *kind, section }).chain([SPACE_AGE]).collect()
}

/// How one is set.
pub fn value(settings: &Map<String, Value>, id: &str) -> Value {
    fields().iter().find(|field| field.id == id).map(|field| field.value(settings)).unwrap_or_default()
}

/// What the game reads at its start. The secrets are in it.
pub fn for_a_run(settings: &Map<String, Value>, secrets: &Secrets) -> Value {
    let own = |id: &str| value(settings, id);
    let secret = |id: &str| secrets.get(id).cloned().unwrap_or_default();
    let public = own("public") == true;
    let mut all: Map<String, Value> = ALL.iter().filter(|own| !own.4.is_empty()).map(|(id, .., name)| (name.to_string(), own(id))).collect();
    let rest = json!({
        "tags": [],
        "visibility": {"public": public, "lan": own("lan")},
        "username": if public { own("username") } else { json!("") },
        "token": if public { secret("token") } else { String::new() },
        "password": "",
        "game_password": secret("password"),
        // They stay here, instead of on every player's computer
        "autosave_only_on_server": true,
        "non_blocking_saving": false,
        "allow_commands": match own("allowCommands").as_str() { Some("true") => json!(true), Some("false") => json!(false), _ => json!("admins-only") },
    });
    all.extend(rest.as_object().cloned().unwrap_or_default());
    all.into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_gets_what_was_set_and_an_account_only_when_the_server_is_listed() {
        let secrets = Secrets::from_iter([("password", "p".into()), ("token", "t".into())]);
        let mut settings = Map::from_iter([("name".into(), json!("Ours")), ("maxPlayers".into(), json!(8)), ("username".into(), json!("someone"))]);
        settings.insert("allowCommands".into(), json!("false"));
        let own = for_a_run(&settings, &secrets);
        assert_eq!((&own["name"], &own["max_players"], &own["game_password"], &own["allow_commands"]), (&json!("Ours"), &json!(8), &json!("p"), &json!(false)));
        assert_eq!(
            (&own["username"], &own["token"], &own["visibility"]["public"], &own["autosave_interval"]),
            (&json!(""), &json!(""), &json!(false), &json!(10))
        );
        settings.insert("public".into(), json!(true));
        let own = for_a_run(&settings, &secrets);
        assert_eq!((&own["username"], &own["token"]), (&json!("someone"), &json!("t")));
    }
}
