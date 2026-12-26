//! What someone may do in a Discord server, by Discord's own names.
use paper::problem::Result;
use serde_json::Value;

use super::{id, problem};

const ALL: [(&str, u32); 51] = [
    ("CreateInstantInvite", 0),
    ("KickMembers", 1),
    ("BanMembers", 2),
    ("Administrator", 3),
    ("ManageChannels", 4),
    ("ManageGuild", 5),
    ("AddReactions", 6),
    ("ViewAuditLog", 7),
    ("PrioritySpeaker", 8),
    ("Stream", 9),
    ("ViewChannel", 10),
    ("SendMessages", 11),
    ("SendTTSMessages", 12),
    ("ManageMessages", 13),
    ("EmbedLinks", 14),
    ("AttachFiles", 15),
    ("ReadMessageHistory", 16),
    ("MentionEveryone", 17),
    ("UseExternalEmojis", 18),
    ("ViewGuildInsights", 19),
    ("Connect", 20),
    ("Speak", 21),
    ("MuteMembers", 22),
    ("DeafenMembers", 23),
    ("MoveMembers", 24),
    ("UseVAD", 25),
    ("ChangeNickname", 26),
    ("ManageNicknames", 27),
    ("ManageRoles", 28),
    ("ManageWebhooks", 29),
    ("ManageGuildExpressions", 30),
    ("UseApplicationCommands", 31),
    ("RequestToSpeak", 32),
    ("ManageEvents", 33),
    ("ManageThreads", 34),
    ("CreatePublicThreads", 35),
    ("CreatePrivateThreads", 36),
    ("UseExternalStickers", 37),
    ("SendMessagesInThreads", 38),
    ("UseEmbeddedActivities", 39),
    ("ModerateMembers", 40),
    ("ViewCreatorMonetizationAnalytics", 41),
    ("UseSoundboard", 42),
    ("CreateGuildExpressions", 43),
    ("CreateEvents", 44),
    ("UseExternalSounds", 45),
    ("SendVoiceMessages", 46),
    ("SendPolls", 49),
    ("UseExternalApps", 50),
    ("PinMessages", 51),
    ("BypassSlowmode", 52),
];

/// Those that an invite asks for when nobody says otherwise.
pub const USUAL: [&str; 7] = ["ViewChannel", "SendMessages", "EmbedLinks", "AttachFiles", "ReadMessageHistory", "AddReactions", "UseApplicationCommands"];

/// As the number that Discord has for all of them.
pub fn bits<'a>(names: impl IntoIterator<Item = &'a str>) -> Result<u64> {
    let (mut all, mut unknown) = (0, Vec::new());
    for name in names.into_iter().map(str::trim).filter(|own| !own.is_empty()) {
        match ALL.iter().find(|(own, _)| *own == name) {
            Some((_, bit)) => all |= 1 << bit,
            None => unknown.push(name),
        }
    }
    if unknown.is_empty() { Ok(all) } else { Err(problem("discord.unknownDiscordPermissionS").with("unknown", unknown.join(", "))) }
}

/// What the first of these is called.
pub fn first(all: u64) -> &'static str {
    ALL.iter().find(|(_, bit)| all & (1 << bit) != 0).map_or("", |(name, _)| name)
}

/// The page where someone adds a bot to their server.
pub fn invite_link(application: &str, permissions: u64) -> Result<String> {
    Ok(format!("https://discord.com/api/oauth2/authorize?client_id={}&scope=bot%20applications.commands&permissions={permissions}", id(application)?))
}

/// The page where someone adds a bot to their own account.
pub fn own_link(application: &str) -> Result<String> {
    Ok(format!("https://discord.com/api/oauth2/authorize?client_id={}&integration_type=1&scope=applications.commands", id(application)?))
}

/// What a channel allows and denies someone, after these are allowed, denied, and neither.
pub fn change(now: &Value, allow: u64, deny: u64, reset: u64) -> (u64, u64) {
    let bits = |own: &Value| own.as_str().and_then(|own| own.parse::<u64>().ok()).unwrap_or_default();
    let changed = allow | deny | reset;
    ((bits(&now["allow"]) & !changed) | allow, (bits(&now["deny"]) & !changed) | deny)
}
