// The made-up bots the screenshots show: nine bots on three platforms, the
// people who talk to them, and the servers they're in. The art is our own
// (shots/art); the people are the Tworpian regulars. Both the stage's seed
// (shots.ts) and the stand-in (standIn.ts) read it.
import type { StoredBot } from "../src/bots";
import type { GuildChannel, GuildDetail, GuildSummary } from "../src/types";

/** a picture the stand-in serves for a platform address, by its file in shots/art */
export const PICTURES: Record<string, string> = {
    "https://cdn.discordapp.com/avatars/1187263390841217054/7c1f2a9e0b4d.png": "arcade.png",
    "https://cdn.discordapp.com/avatars/1201447730918266880/d41e7b02c9f3.png": "doodle.png",
    "https://cdn.discordapp.com/avatars/1214093857720193024/9b2c4e1f70ad.png": "rollcall.png",
    "https://cdn.discordapp.com/icons/1102938475610293847/b3e1d0a95f.png": "g-blockbuilders.png",
    "https://cdn.discordapp.com/icons/1139284756102938471/a8c2f1e7d4.png": "g-tworphq.png",
    "https://cdn.discordapp.com/icons/1160293847561029384/f0b9e2c1a7.png": "g-gamenight.png",
    "https://avatars.slack-edge.com/2026-10-14/7841209335_standup_512.png": "standup.png",
    "https://avatars.slack-edge.com/2026-11-02/7930416822_lunchbell_512.png": "lunchbell.png",
    "https://avatars.slack-edge.com/2026-11-20/8012745519_shipit_512.png": "shipit.png",
};

/** a Telegram bot's picture is saved with it as data, not an address */
export const SAVED_PICTURES: Record<string, string> = {
    "b-quill3a90e4": "quill.png",
    "b-mailbag9c27e1": "mailbag.png",
    "b-pantry61c3b8": "pantry.png",
};

const command = (id: string, name: string, description: string, options: SavedOption[] = []) => ({ id, name, description, scope: "global", options, userInstall: false });
type SavedOption = StoredBot["commands"][number]["options"][number];

/** the bots as saved, avatars of Telegram bots left empty (the seed fills them from SAVED_PICTURES) */
export const BOTS = [
    { id: "b-arcade7f21c0", platform: "discord", name: "Arcade", avatar: "https://cdn.discordapp.com/avatars/1187263390841217054/7c1f2a9e0b4d.png", applicationId: "1187263390841217054", enabled: true, createdAt: Date.parse("2026-10-25T13:46:40Z"), commands: [
        command("c-a1", "trivia", "Start a round of trivia", [{ id: "o-1", name: "category", description: "What the questions are about", type: "string", required: false }]),
        command("c-a2", "leaderboard", "Who has the most points this week"),
        command("c-a3", "roll", "Roll some dice", [{ id: "o-2", name: "dice", description: "Like 2d20", type: "string", required: true }]),
        command("c-a4", "play", "Pick a game for tonight"),
    ] },
    { id: "b-quill3a90e4", platform: "telegram", name: "Quillbot", avatar: "", applicationId: "7412093385", enabled: true, createdAt: Date.parse("2026-11-02T16:13:20Z"), commands: [
        command("c-q1", "start", "Say hello and show what I can do"),
        command("c-q2", "quiz", "Get a new question"),
        command("c-q3", "score", "See your points"),
        command("c-q4", "help", "How to play"),
    ] },
    { id: "b-standup51d8b", platform: "slack", name: "Standup", avatar: "https://avatars.slack-edge.com/2026-10-14/7841209335_standup_512.png", applicationId: "A08KQ4T7Z2M", enabled: true, createdAt: Date.parse("2026-11-10T18:40:00Z"), commands: [
        command("c-s1", "standup", "Share what you did and what's next"),
        command("c-s2", "skip", "Skip today's standup"),
    ] },
    { id: "b-doodle5b03f2", platform: "discord", name: "Doodle", avatar: "https://cdn.discordapp.com/avatars/1201447730918266880/d41e7b02c9f3.png", applicationId: "1201447730918266880", enabled: false, createdAt: Date.parse("2026-11-14T05:46:40Z"), commands: [
        command("c-d1", "prompt", "Get a drawing prompt"),
        command("c-d2", "gallery", "Show this week's drawings"),
    ] },
    { id: "b-mailbag9c27e1", platform: "telegram", name: "Mailbag", avatar: "", applicationId: "7593318260", enabled: true, createdAt: Date.parse("2026-11-18T20:53:20Z"), commands: [
        command("c-m1", "note", "Save a note for later"),
        command("c-m2", "inbox", "Show your saved notes"),
    ] },
    { id: "b-lunch4e81a6", platform: "slack", name: "Lunchbell", avatar: "https://avatars.slack-edge.com/2026-11-02/7930416822_lunchbell_512.png", applicationId: "A09B2R6L8QX", enabled: true, createdAt: Date.parse("2026-11-23T12:00:00Z"), commands: [
        command("c-l1", "lunch", "Start a lunch poll"),
        command("c-l2", "menu", "Today's menu"),
    ] },
    { id: "b-roll2d7a90", platform: "discord", name: "Rollcall", avatar: "https://cdn.discordapp.com/avatars/1214093857720193024/9b2c4e1f70ad.png", applicationId: "1214093857720193024", enabled: true, createdAt: Date.parse("2026-11-26T23:06:40Z"), commands: [
        command("c-r1", "here", "Say you're in for tonight"),
        command("c-r2", "who", "See who's in"),
    ] },
    { id: "b-pantry61c3b8", platform: "telegram", name: "Pantry", avatar: "", applicationId: "7820449173", enabled: true, createdAt: Date.parse("2026-11-29T06:40:00Z"), commands: [
        command("c-p1", "add", "Add to the shopping list"),
        command("c-p2", "list", "Show the shopping list"),
    ] },
    { id: "b-shipit0f4e27", platform: "slack", name: "Shipit", avatar: "https://avatars.slack-edge.com/2026-11-20/8012745519_shipit_512.png", applicationId: "A09D7K3M1VZ", enabled: true, createdAt: Date.parse("2026-12-01T14:13:20Z"), commands: [
        command("c-x1", "release", "Post release notes"),
        command("c-x2", "deploy", "Say what's going out"),
    ] },
] satisfies StoredBot[];

// #general in Block Builders, where the stand-in's bots hear their messages
export const BLOCK_BUILDERS_GENERAL = "1102938475610293850";
// #minecraft there, where the server screenshot sends its message
export const BLOCK_BUILDERS_MINECRAFT = "110293847561029391";

const channel = (id: string, name: string, kind: GuildChannel["kind"], parentId: string | null, position: number): GuildChannel => ({ id, name, kind, parentId, position });
/** Block Builders' channels, as its server page lists them and Blocks offers them */
export const BLOCK_BUILDERS_CHANNELS: GuildChannel[] = [
    channel("110293847561029380", "Info", "category", null, 0),
    channel("110293847561029381", "rules", "text", "110293847561029380", 0),
    channel("110293847561029382", "announcements", "announcement", "110293847561029380", 1),
    channel("110293847561029390", "Community", "category", null, 1),
    channel(BLOCK_BUILDERS_GENERAL, "general", "text", "110293847561029390", 0),
    channel(BLOCK_BUILDERS_MINECRAFT, "minecraft", "text", "110293847561029390", 1),
    channel("110293847561029392", "screenshots", "media", "110293847561029390", 2),
    channel("110293847561029393", "build-ideas", "forum", "110293847561029390", 3),
    channel("110293847561029394", "trivia", "text", "110293847561029390", 4),
    channel("110293847561029395", "Voice", "category", null, 2),
    channel("110293847561029396", "Lobby", "voice", "110293847561029395", 0),
    channel("110293847561029397", "Build Night", "voice", "110293847561029395", 1),
    channel("110293847561029398", "Town Hall", "stage", "110293847561029395", 2),
];
/** Block Builders' roles, highest first, all but @everyone (the server's own id) */
export const BLOCK_BUILDERS_ROLES: GuildDetail["roles"] = [
    { id: "110293847561029311", name: "Admin", color: 0xe91e63, position: 8, managed: false },
    { id: "110293847561029312", name: "Moderator", color: 0x3498db, position: 7, managed: false },
    { id: "110293847561029313", name: "Arcade", color: 0x9b59b6, position: 6, managed: true },
    { id: "110293847561029314", name: "Builder", color: 0x2ecc71, position: 5, managed: false },
    { id: "110293847561029315", name: "Trivia Champ", color: 0xf1c40f, position: 4, managed: false },
    { id: "110293847561029316", name: "Night Owl", color: 0x1abc9c, position: 3, managed: false },
    { id: "110293847561029317", name: "Member", color: 0, position: 1, managed: false },
];

/** the Discord servers Arcade and Rollcall are in */
export const GUILDS = {
    blockBuilders: { id: "1102938475610293847", name: "Block Builders", icon: "https://cdn.discordapp.com/icons/1102938475610293847/b3e1d0a95f.png", memberCount: 214, channelCount: 13, roleCount: 8, ownerId: "110293847561029001" },
    tworpHq: { id: "1139284756102938471", name: "Tworp HQ", icon: "https://cdn.discordapp.com/icons/1139284756102938471/a8c2f1e7d4.png", memberCount: 38, channelCount: 12, roleCount: 6, ownerId: "110293847561029001" },
    gameNight: { id: "1160293847561029384", name: "Friday Game Night", icon: "https://cdn.discordapp.com/icons/1160293847561029384/f0b9e2c1a7.png", memberCount: 61, channelCount: 9, roleCount: 5, ownerId: "110293847561029004" },
} satisfies Record<string, GuildSummary>;

/** the people in Block Builders: username, display name, when they joined, the colour of their picture */
export const MEMBERS: [string, string, string, string][] = [
    ["pxlkt", "Pxl", "2023-04-29T18:12:44Z", "#5b8def"],
    ["AshSmirks", "Ash", "2023-05-02T09:41:10Z", "#f7a8a8"],
    ["_aze0", "Aze", "2023-05-02T21:03:55Z", "#7ed3b2"],
    ["CamMatcha", "Cam", "2023-06-17T14:22:31Z", "#a6c76c"],
    ["KatPilot", "Kat", "2023-08-08T19:57:02Z", "#f3c35b"],
    ["NineToFiver", "NineToFiver", "2024-01-13T11:30:48Z", "#9b8cf0"],
    ["Shade7Sides", "Shade", "2024-03-21T23:14:06Z", "#2a2f45"],
];

/** a member's picture: a face in their colour, in the bots' style */
export function memberPicture(color: string): string {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32" fill="${color}"/><rect x="20" y="24" width="6" height="16" rx="1" fill="#111"/><rect x="38" y="24" width="6" height="16" rx="1" fill="#111"/></svg>`;
    return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

export const memberAvatarUrl = (username: string) => `https://cdn.discordapp.com/avatars/member/${username}.png`;
