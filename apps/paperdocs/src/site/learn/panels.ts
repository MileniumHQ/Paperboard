import type { Component } from "solid-js";
import gameServerGlyph from "./glyphs/game-server.svg?raw";
import { BotChat } from "./BotChat";
import type { WorldName } from "./world/World";

export interface PanelFeature {
    title: string;
    description: string;
    image: string;
    alt: string;
}
/** A step of a story page's scroll: its copy passes beside the chapters' one world (over it on a phone), which takes the step's stage as it comes up. */
export interface LearnChapter {
    title: string;
    /** where a long title wraps, so it keeps the size of the others (MarketingHeading) */
    lines?: string[];
    body: string;
    /** 4:3, as every screenshot */
    image: { src: string; alt: string };
}
/** One way a panel works with the others: a picture of it (a screenshot, or a scene drawn on the page) over its title. */
export type LearnIntegration = { title: string } & ({ image: { src: string; alt: string } } | { scene: Component });
interface LearnPanelBase {
    slug: string;
    name: string;
    seoTitle: string;
    icon: string;
    accent: string;
    description: string;
    summary: string;
    /** colours the page's field blends, top to bottom, for a panel that stands for several others; any count. Without it the field is the accent alone. The accent still drives the buttons. */
    blend?: string[];
}
/** A page that opens on its headline and hero screenshot, then shows its features and an outro with the download, a `note` and the other panels. */
export interface FeaturesPanel extends LearnPanelBase {
    kind: "features";
    headline: string;
    /** where the headline may wrap (MarketingHeading) */
    headlineLines?: string[];
    /** the hero screenshot under the headline */
    image: string;
    alt: string;
    features: PanelFeature[];
    note?: string;
}
/** A page that tells its panel as a story: its intro, the chapters beside one world, the integrations, then the finale. */
export interface StoryPanel extends LearnPanelBase {
    kind: "story";
    /** A page of its own opens with the panel's glyph, the symbol of its icon printed like the lettering, between the words of its name, over `subtitle`, instead of the headline and hero screenshot. `glyph` is from `bun run glyphs` (learn/glyphs/). */
    intro: { words: [string, string]; glyph: string; subtitle: string };
    /** What a story page scrolls through after its intro: one `world` (learn/world/) that holds still beside the `steps` and grows with them, a stage a step. Without WebGL each step shows its own still, `world-<name>-<step>` in public/renders. */
    chapters: { world: WorldName; steps: LearnChapter[] };
    /** After the chapters: how the panel works with the rest of Paperboard. */
    integrations: { title: string; lines?: string[]; items: LearnIntegration[] };
    /** The page's close: a world as wide as the page (still: `world-<name>` in public/renders) under a sky with the download, then what the panel works with, each checked off. */
    finale: { title: string; lines?: string[]; body: string; world: WorldName; supported: string[] };
}
export type LearnPanel = FeaturesPanel | StoryPanel;

/** The panel's story, when its page tells one. */
export function storyOf(panel: LearnPanel): StoryPanel | undefined {
    return panel.kind === "story" ? panel : undefined;
}
/** The panel's features, when its page lists them. */
export function featuresOf(panel: LearnPanel): FeaturesPanel | undefined {
    return panel.kind === "features" ? panel : undefined;
}

// Editorial summaries of each panel's store/about.md. Keep claims aligned with
// the shipped panel; all pages, routes and related links come from this list,
// in this order: the site lists the panels this way everywhere.
export const LEARN_PANELS: LearnPanel[] = [
    {
        slug: "game-server",
        kind: "story",
        summary: "Servers for Minecraft, Counter-Strike 2, Rust & more",
        name: "Game Server",
        seoTitle: "Game server manager for Minecraft, Rust and more | Paperboard",
        icon: "/pictures/game-server.png",
        accent: "var(--paper-panel-gameserver)",
        description:
            "Run servers for Minecraft, Terraria, Palworld, Team Fortress 2, Counter-Strike 2, Garry's Mod, Rust, Valheim and Factorio on your own computer. Pick a game, and Paperboard sets up the rest. No terminal needed.",
        intro: {
            words: ["Game", "Server"],
            glyph: gameServerGlyph,
            subtitle: "The easiest way to manage Minecraft, Terraria, Team Fortress\u00a02, and more.",
        },
        chapters: {
            world: "growing",
            steps: [
                {
                    title: "Start playing in seconds",
                    body: "Just like the rest of Paperboard, Game Server has a simple and intuitive setup experience. It's as simple as selecting a version and playing!",
                    image: { src: "/screens/gameserver-versions.png", alt: "Choosing a Minecraft version for a new Paper server" },
                },
                {
                    title: "Manage players without managing a console",
                    lines: ["Manage players without", "managing a console"],
                    body: "View and whitelist online players, send messages in chat, and moderate quicker than damage can be done.",
                    image: { src: "/screens/gameserver-player.png", alt: "pxlkt online on Block Builders SMP, with Kick, Ban and Kill, and their health, food and stats" },
                },
                {
                    title: "Back up your worlds securely",
                    body: "Your playtime is important - save it with automatic backups to Google Drive, Dropbox, or even other computers and drives on your network.",
                    image: { src: "/screens/gameserver-routine-backups.png", alt: "Daily routine backups of Block Builders SMP kept in Google Drive" },
                },
                {
                    title: "Add plugins in just a click",
                    body: "Update a server, switch loaders, and install maps, plugins, mods, plus more without even leaving the app.",
                    image: { src: "/screens/gameserver-plugin-install.png", alt: "The Chunky plugin, one Install button away" },
                },
            ],
        },
        integrations: {
            title: "Integrate with the rest of Paperboard",
            lines: ["Integrate with", "the rest of Paperboard"],
            items: [
                { title: "Create a Discord bot", scene: BotChat },
                {
                    title: "View your backups in Drive",
                    image: { src: "/screens/gameserver-drive-backups.png", alt: "A week of nightly Block Builders SMP backups under Game Server in Drive" },
                },
                {
                    title: "Create flows in Blocks",
                    image: { src: "/screens/gameserver-blocks-flow.png", alt: "Blocks that send Kat a Telegram message when Cam joins" },
                },
            ],
        },
        finale: {
            title: "Make your server look like this one",
            lines: ["Make your server", "look like this one"],
            body: "Download Paperboard and get started in seconds",
            world: "wide",
            supported: ["Minecraft", "Terraria", "Palworld", "Team Fortress\u00a02", "Counter-Strike\u00a02", "Garry's Mod", "Rust", "Valheim", "Factorio"],
        },
    },
    {
        slug: "bot-creator",
        kind: "features",
        summary: "Discord, Telegram and Slack bots, without code",
        name: "Bot Creator",
        seoTitle: "Discord, Telegram and Slack bot builder | Paperboard",
        icon: "/pictures/discord-bot.png",
        accent: "var(--paper-panel-botcreator)",
        headline: "Bots without code",
        headlineLines: ["Bots without", "code"],
        description: "Make Discord, Telegram and Slack bots with commands, buttons and polls, then decide what they do in Blocks.",
        image: "/screens/botcreator-2.png",
        alt: "A bot's health and the latest messages it heard",
        features: [
            {
                title: "Every platform",
                description: "Run bots on Discord, Telegram and Slack side by side. Each gets its own token and commands, and turns off with one switch.",
                image: "/screens/botcreator-1.png",
                alt: "Bots for Discord, Telegram and Slack, each with its own commands",
            },
            {
                title: "Create commands",
                description: "Build commands, buttons and menus on every platform. Use Blocks for the logic behind them.",
                image: "/screens/botcreator-3.png",
                alt: "Commands a Telegram bot lists in its menu",
            },
            {
                title: "Browse your servers",
                description: "On Discord, see each server's channels, roles and members, and send a message from the panel.",
                image: "/screens/botcreator-4.png",
                alt: "A Discord server's channels and roles, finding members and sending a message",
            },
            {
                title: "Decide what it does",
                description: "Answer a command with buttons, post a poll, or start a game server. Each bot has its own Blocks project.",
                image: "/screens/botcreator-5.png",
                alt: "A Slack command answered with buttons, built in Blocks",
            },
            {
                title: "On your Home",
                description: "Keep an eye on your bots and how often their commands run, right from Home.",
                image: "/screens/botcreator-6.png",
                alt: "Your bot's status and command activity on Home",
            },
        ],
        note: "You'll need a bot token from Discord, Telegram or Slack. What a bot does is built in the Blocks panel.",
    },
    {
        slug: "blocks",
        kind: "features",
        summary: "Automate every panel with blocks",
        name: "Blocks",
        seoTitle: "Visual block automation | Paperboard",
        icon: "/pictures/blocks.png",
        accent: "var(--paper-primary)",
        headline: "Connect your panels",
        description:
            "Snap blocks together to automate every panel. Welcome a player who joins, restart a server every night, and remember counts between runs.",
        image: "/screens/blocks-1.png",
        alt: "Welcome players, and restart the server every night at 04:00",
        blend: [
            "var(--paper-panel-gameserver)",
            "var(--paper-panel-botcreator)",
            "var(--paper-panel-agents)",
            "var(--paper-panel-blocks)",
        ],
        features: [
            {
                title: "Use any panel's blocks",
                description:
                    "The Library holds the blocks every panel adds. Pick a server or a bot, search for a block, and drag it into a project.",
                image: "/screens/blocks-3.png",
                alt: "The Library, with blocks from every panel",
            },
            {
                title: "Start from a template",
                description:
                    "Begin with a ready-made flow, like restarting a game server every night at 04:00, and pick which of your computers runs it.",
                image: "/screens/blocks-2.png",
                alt: "Start from a ready-made flow, on any of your computers",
            },
            {
                title: "Remember between runs",
                description: "Data keeps counts and values through restarts, like how many times a page was visited.",
                image: "/screens/blocks-4.png",
                alt: "Data keeps counts and values between runs",
            },
            {
                title: "Run it and watch",
                description:
                    "Press Run to try a flow, and read what each block did in the console.",
                image: "/screens/blocks-5.png",
                alt: "Run a flow and read its console",
            },
            {
                title: "Runs on its own",
                description:
                    "Each project runs in the background with Blocks closed, when something happens or on a schedule, like every day at 04:00. Each one shows a preview of its flows.",
                image: "/screens/blocks-6.png",
                alt: "Projects, each with a preview of its flows",
            },
        ],
    },
    {
        slug: "drive",
        kind: "features",
        summary: "Your files, on your own computers",
        name: "Drive",
        seoTitle: "Your own cloud drive, on your computers | Paperboard",
        icon: "/pictures/drive.png",
        accent: "var(--paper-panel-drive)",
        headline: "Your own cloud",
        headlineLines: ["Your own", "cloud"],
        description:
            "Every file on every one of your computers, in one place. Preview anything, find anything, and get back what you deleted.",
        image: "/screens/drive-1.png",
        alt: "Your photos and files, with every computer's drives in one sidebar",
        features: [
            {
                title: "Every computer, one sidebar",
                description:
                    "The drives, disks and folders of all your computers are side by side. Drag files onto one to copy them there.",
                image: "/screens/drive-3.png",
                alt: "Drag files onto another computer to copy them there",
            },
            {
                title: "See what's there",
                description: "Photos, films, PDFs and documents show as pictures, and open in a preview.",
                image: "/screens/drive-2.png",
                alt: "A preview with what a file is, how big it is and where it is",
            },
            {
                title: "Go back in time",
                description: "Back a folder up on a schedule, then look through it as it was and bring back what you need.",
                image: "/screens/drive-4.png",
                alt: "Look through a folder as it was, and bring back what you need",
            },
            {
                title: "Nothing lost by accident",
                description: "What you delete waits 30 days in the Trash, and goes back where it was in a click.",
                image: "/screens/drive-5.png",
                alt: "What you delete waits 30 days in the Trash",
            },
            {
                title: "On your Home",
                description: "See room on your disks and your recent and starred files, and drop files in, from Home.",
                image: "/screens/drive-6.png",
                alt: "Room on your disks, recent and starred files, and a drop tile, on Home",
            },
        ],
        note: "Drive works with the computers you've added to Paperboard. Backups can also go to Google Drive, Dropbox or an S3 bucket.",
    },
    {
        slug: "agents",
        kind: "features",
        summary: "An agent you text, with a computer of its own",
        name: "Agent",
        seoTitle: "Your own AI agent | Paperboard",
        icon: "/pictures/agents.png",
        accent: "var(--paper-panel-agents)",
        headline: "An agent you text",
        description:
            "Text it like a friend. It makes you apps, browses the web, and asks before it touches your computer.",
        image: "/screens/agents-5.png",
        alt: "Texting your agent to wipe a game server, and the new map it sends back",
        features: [
            {
                title: "It makes you apps",
                description:
                    "Ask for a planner, a tracker, or a list, and it builds a small app that opens beside the chat.",
                image: "/screens/agents-1.png",
                alt: "An app the agent made, open beside the chat",
            },
            {
                title: "It has a computer of its own",
                description: "It browses the web in its own browser, which you can watch and use yourself.",
                image: "/screens/agents-2.png",
                alt: "The agent's computer, a web browser you can watch and use",
            },
            {
                title: "It remembers what matters",
                description: "It keeps facts and notes as you talk. Read them all, and make it forget anything.",
                image: "/screens/agents-6.png",
                alt: "What the agent remembers: short facts and longer notes",
            },
            {
                title: "It asks before it touches your computer",
                description:
                    "To open a folder or a shell on your computer, it asks first. Allow it once, always, or decline. A command that needs sudo shows on a card, exactly as it runs: you type your password for it, and it never sees it. Close its shells and change your mind on the Access page.",
                image: "/screens/agents-3.png",
                alt: "The agent asking permission to remove files in a folder, with Allow this time, Always allow and Decline",
            },
            {
                title: "It adds its own tools",
                description:
                    "Ask it to connect a service, or add a tool server yourself. Their keys stay safe in Paperboard's vault.",
                image: "/screens/agents-tools.png",
                alt: "The agent's tool servers, each with its own switch, and a way to add another",
            },
            {
                title: "It keeps your routines",
                description:
                    "Ask for a reminder or a daily check-in, and it runs on a schedule you can see and delete.",
                image: "/screens/agents-7.png",
                alt: "Routines: what the agent does on a schedule",
            },
        ],
        note: "You'll need a ChatGPT, Google, or Claude account, or another provider through OpenCode, which has free models too.",
    },
];

// Learn pages that moved, kept as redirects so old links still land.
export const MOVED_LEARN_PAGES: { path: string; target: string }[] = [
    { path: "/ai/", target: "/agents/" },
    { path: "/actions/", target: "/blocks/" },
];
