//! What bots, people and servers look like. Anyone picks their own picture, so it's this computer that gets
//! it, and only from where the platforms keep them.
use base64::{Engine, engine::general_purpose::STANDARD};
use fetch::Url;
use paper::images::{Images, Looking};

/// Slack's are at these.
const SLACK: [&str; 3] = ["avatars.slack-edge.com", "a.slack-edge.com", "secure.gravatar.com"];
const DISCORD: &str = "cdn.discordapp.com";

/// Gets the one at this address, unless it's here. A Telegram bot's comes with its address.
pub fn want(images: &mut Images, address: &str) {
    images.want(address, || {
        if let Some((_, written)) = address.strip_prefix("data:image/").and_then(|own| own.split_once(";base64,")) {
            let read = STANDARD.decode(written).map(Some).map_err(|error| error.to_string());
            return Some(Box::pin(async move { read }) as Looking);
        }
        let url = Url::parse(address).ok()?;
        let host = url.host_str()?;
        // Stand-ins for the platforms are on this computer
        let is_known = host == DISCORD || SLACK.contains(&host) || (cfg!(debug_assertions) && host == "127.0.0.1");
        let address = address.to_string();
        is_known.then(|| Box::pin(async move { fetch::bytes(&address).await.map(Some).map_err(|error| error.to_string()) }) as Looking)
    });
}
