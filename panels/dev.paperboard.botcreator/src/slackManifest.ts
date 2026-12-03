// The Slack app a new Slack bot is made from: Socket Mode on, the bot
// user, the scopes its blocks use and the events its flows hear. Slack
// opens its Create App dialog filled in from a link, so making one takes a
// workspace pick and a click instead of a page of settings.

/** what a bot reads and does in Slack; each one is a block's or an event's */
export const SLACK_BOT_SCOPES = [
    "app_mentions:read",
    "channels:history",
    "channels:join",
    "channels:manage",
    "channels:read",
    "chat:write",
    "chat:write.public",
    "commands",
    "groups:history",
    "groups:read",
    "groups:write",
    "im:history",
    "im:read",
    "im:write",
    "mpim:history",
    "mpim:read",
    "pins:read",
    "pins:write",
    "reactions:read",
    "reactions:write",
    "team:read",
    "users:read",
] as const;

/** what Slack sends the bot over Socket Mode */
export const SLACK_BOT_EVENTS = [
    "app_mention",
    "app_uninstalled",
    "channel_created",
    "channel_left",
    "group_left",
    "member_joined_channel",
    "member_left_channel",
    "message.channels",
    "message.groups",
    "message.im",
    "message.mpim",
    "reaction_added",
    "reaction_removed",
    "tokens_revoked",
] as const;

/** Slack caps an app's name at 35 characters */
export const SLACK_APP_NAME_MAX = 35;

export function slackManifest(name: string) {
    const display = name.trim().slice(0, SLACK_APP_NAME_MAX);
    return {
        display_information: { name: display },
        features: {
            bot_user: { display_name: display, always_online: true },
        },
        oauth_config: { scopes: { bot: [...SLACK_BOT_SCOPES] } },
        settings: {
            event_subscriptions: { bot_events: [...SLACK_BOT_EVENTS] },
            interactivity: { is_enabled: true },
            org_deploy_enabled: false,
            socket_mode_enabled: true,
            token_rotation_enabled: false,
        },
    };
}

/** Slack's Create App dialog, filled in with the app for a bot named `name`. */
export function slackCreateAppUrl(name: string): string {
    return `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(slackManifest(name)))}`;
}
