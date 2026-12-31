import gameServerGlyph from "./glyphs/game-server.svg?raw";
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
interface LearnPanelBase {
    slug: string;
    name: string;
    seoTitle: string;
    icon: string;
    accent: string;
    description: string;
    summary: string;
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
/** A page that tells its panel as a story: its intro, the chapters beside one world, then the finale. */
export interface StoryPanel extends LearnPanelBase {
    kind: "story";
    /** A page of its own opens with the panel's glyph, the symbol of its icon printed like the lettering, between the words of its name, over `subtitle`, instead of the headline and hero screenshot. `glyph` is from `bun run glyphs` (learn/glyphs/). */
    intro: { words: [string, string]; glyph: string; subtitle: string };
    /** What a story page scrolls through after its intro: one `world` (learn/world/) that holds still beside the `steps` and grows with them, a stage a step. Without WebGL each step shows its own still, `world-<name>-<step>` in public/renders. */
    chapters: { world: WorldName; steps: LearnChapter[] };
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
        finale: {
            title: "Make your server look like this one",
            lines: ["Make your server", "look like this one"],
            body: "Download Paperboard and get started in seconds",
            world: "wide",
            supported: ["Minecraft", "Terraria", "Palworld", "Team Fortress\u00a02", "Counter-Strike\u00a02", "Garry's Mod", "Rust", "Valheim", "Factorio"],
        },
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
];

// Learn pages that are gone, kept as redirects so old links still land.
export const MOVED_LEARN_PAGES: { path: string; target: string }[] = [
    { path: "/ai/", target: "/" },
    { path: "/agents/", target: "/" },
    { path: "/actions/", target: "/" },
    { path: "/blocks/", target: "/" },
    { path: "/bot-creator/", target: "/" },
];
