//! The pages a window has.
pub mod commands;
mod configuration;
pub mod credential;
mod dialogs;
mod home;
mod invite;
mod overview;
pub mod servers;
pub mod setup;

#[cfg(test)]
mod tests {
    use botcreator::{WORDS, commands::OptionType, platform::Platform};

    use super::{invite::GROUPS, setup::SETUPS};

    /// Their keys are put together where they're said, so the search for missing ones doesn't see them.
    #[test]
    fn whatever_there_is_has_its_words() {
        let mut keys: Vec<String> = ["text", "voice", "announcement", "stage", "forum", "media", "other"].map(|own| format!("channelKinds.{own}")).into();
        keys.extend(OptionType::ALL.map(|own| format!("optionTypes.{}", super::commands::id_of(own))));
        for id in Platform::ALL.map(Platform::id) {
            keys.extend(["setup.taglines", "replaceToken", "commands.subtitle"].map(|own| format!("{own}.{id}")));
            keys.extend(["idName", "where", "replace"].map(|own| format!("configuration.{id}.{own}")));
        }
        for (group, names) in GROUPS {
            keys.push(format!("invite.groups.{group}"));
            keys.extend(names.iter().map(|own| format!("invite.permissions.{}", super::invite::words_of(own))));
        }
        for step in SETUPS.iter().flat_map(|own| own.steps) {
            keys.extend(step.keys());
        }
        for key in keys {
            assert!(WORDS.find("en", &key, &[]).is_some(), "{key}");
        }
    }
}
