import { For, Show, type ParentProps } from "solid-js";
import { MarketingButton, MarketingText } from "@mileniumhq/paperui/marketing";
import { MarketingHeading } from "./MarketingHeading";
import { Icon, Render, Screenshot } from "./Screenshot";
import { LEARN_PANELS } from "../learn/panels";
import RENDERS from "./renders.json";
import { listOf, sentence, trademarkNotice, type TrademarkNotice } from "../trademarks";
import {
    docsDropdownHtml,
    footerDocsHtml,
    footerLearnHtml,
    footerSiteHtml,
    learnDropdownHtml,
    mobileMenuHtml,
} from "./chromeHtml";

// The site landing (/). It ships as its own static document
// (scripts/prerender-site.mjs gives it /css/style.css and the public/js/*.js
// chrome scripts), not through SitePage. Every image is a static file: the
// cover's city and the computers on their table are rendered ahead of time (scripts/renders/), so
// the page needs no WebGL and looks the same on every browser and screen.
//
// Lettering and buttons are PaperUI Marketing: buttons are plain markup, and
// MarketingText's <marketing-text> is defined by /js/marketing-elements.js in
// the head. BgOverlay is still a custom element, so its markup is handed to
// Solid as innerHTML inside .bg-overlay-host.

function XIcon() {
    return (
        <svg viewBox="1.254 2.25 21.573 19.5" fill="currentColor" aria-hidden="true">
            <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24h-6.657l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.451-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77Z" />
        </svg>
    );
}

function GitHubIcon() {
    return (
        <svg viewBox="0.5 0.5 23 22.443" fill="currentColor" aria-hidden="true">
            <path d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56v-2.17c-3.2.7-3.88-1.37-3.88-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.07.78 2.16v3.2c0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5Z" />
        </svg>
    );
}

function TikTokIcon() {
    return (
        <svg viewBox="1.574 0 20.851 24" fill="currentColor" aria-hidden="true">
            <path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07Z" />
        </svg>
    );
}

function YouTubeIcon() {
    return (
        <svg viewBox="0 3.545 24 16.91" fill="currentColor" aria-hidden="true">
            <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814ZM9.545 15.568V8.432L15.818 12l-6.273 3.568Z" />
        </svg>
    );
}

// The topbar download button and the hero/outro calls to action: the downloads
// page until download-button.js points [data-download-button] at this
// visitor's build.
function DownloadButton(props: { size?: "large" }) {
    return (
        <MarketingButton
            href="/downloads"
            size={props.size}
            data-download-button=""
            data-download-label={props.size ? undefined : "short"}
        >
            <span class="icon icon-download" aria-hidden="true" />
            <span class="download-label">Download</span>
        </MarketingButton>
    );
}

const bgOverlayHtml = `<bg-overlay opacity="0.4"></bg-overlay>`;

export function DownloadCta() {
    return (
        <div class="download-cta">
            <DownloadButton size="large" />
            <p class="download-note">
                Paperboard is in beta, things may break.<br /><a href="/downloads">Looking for downloads for other OSes?</a>
            </p>
        </div>
    );
}

export function Topbar() {
    return (
        <header class="site-topbar">
            <div class="site-topbar__bar">
                <a class="site-topbar__brand" href="/">
                    <Icon class="site-topbar__logo" src="/paperboard.png" size={36} />
                    <MarketingText class="site-topbar__name paper-wordmark" text="Paperboard" size={20} />
                </a>
                <nav class="site-topbar__nav" aria-label="Primary">
                    <div class="site-topbar__menu" data-topbar-menu>
                        <button class="site-topbar__trigger" type="button" aria-expanded="false">
                            Learn
                            <span class="icon icon-expand site-topbar__caret" aria-hidden="true" />
                        </button>
                        <div
                            class="site-topbar__dropdown"
                            role="menu"
                            innerHTML={learnDropdownHtml}
                        />
                    </div>
                    <div class="site-topbar__menu" data-topbar-menu>
                        <button class="site-topbar__trigger" type="button" aria-expanded="false">
                            Docs
                            <span class="icon icon-expand site-topbar__caret" aria-hidden="true" />
                        </button>
                        <div
                            class="site-topbar__dropdown"
                            role="menu"
                            innerHTML={docsDropdownHtml}
                        />
                    </div>
                    <a class="site-topbar__link" href="/blog">
                        Blog
                    </a>
                </nav>
                <div class="site-topbar__actions">
                    <button
                        class="site-topbar__mobile-toggle"
                        type="button"
                        aria-expanded="false"
                        aria-controls="site-mobile-menu"
                        aria-label="Open navigation"
                    >
                        <span class="icon icon-menu" aria-hidden="true" />
                    </button>
                    <span class="site-topbar__download">
                        <DownloadButton />
                    </span>
                </div>
            </div>
            <div class="site-topbar__mobile" id="site-mobile-menu" hidden>
                <div class="site-topbar__mobile-links" innerHTML={mobileMenuHtml} />
            </div>
        </header>
    );
}

// The legal lines name only the trademarks the page's own copy mentions.
export function Footer(props: { notice?: TrademarkNotice }) {
    return (
        <footer class="site-footer">
            <div class="site-footer__inner">
                <nav class="site-footer__column" aria-label="Learn">
                    <MarketingText class="site-footer__heading" text="Learn" size={18} />
                    <div class="site-footer__links" innerHTML={footerLearnHtml} />
                </nav>
                <nav class="site-footer__column" aria-label="Docs">
                    <MarketingText class="site-footer__heading" text="Docs" size={18} />
                    <div class="site-footer__links" innerHTML={footerDocsHtml} />
                </nav>
                <nav class="site-footer__column" aria-label="Site">
                    <MarketingText class="site-footer__heading" text="Site" size={18} />
                    <div class="site-footer__links" innerHTML={footerSiteHtml} />
                </nav>
            </div>
            <div class="site-footer__bottom">
                <span class="site-footer__copyright" data-year="" />
                <div class="site-footer__right">
                    <a
                        class="site-footer__social"
                        href="https://x.com/PaperboardHQ"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="X"
                    >
                        <XIcon />
                    </a>
                    <a
                        class="site-footer__social"
                        href="https://github.com/MileniumHQ/Paperboard"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="GitHub"
                    >
                        <GitHubIcon />
                    </a>
                    <a
                        class="site-footer__social"
                        href="https://www.tiktok.com/@paperboardHQ"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="TikTok"
                    >
                        <TikTokIcon />
                    </a>
                    <a
                        class="site-footer__social"
                        href="https://www.youtube.com/@PaperboardHQ"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="YouTube"
                    >
                        <YouTubeIcon />
                    </a>
                    <span class="site-footer__separator" aria-hidden="true" />
                    <a
                        class="site-footer__milenium-link"
                        href="https://mileniumhq.com"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="Milenium"
                    >
                        <span class="site-footer__milenium" aria-hidden="true" />
                    </a>
                </div>
            </div>
            <Show when={props.notice}>
                {(notice) => (
                    <div class="site-footer__legal">
                        <p>
                            Paperboard is an independent project. It is not affiliated with,
                            endorsed by, or sponsored by {sentence(listOf(notice().owners, "or"))}
                        </p>
                        <p>
                            {listOf(notice().names, "and")}{" "}
                            {notice().names.length > 1
                                ? "are trademarks of their respective owners."
                                : "is a trademark of its owner."}
                        </p>
                    </div>
                )}
            </Show>
        </footer>
    );
}

/** `text`: every piece of copy the page shows, for its footer's trademark notice. */
export function MarketingChrome(props: ParentProps<{ text: string[] }>) {
    return (
        <>
            <Topbar />
            <div class="bg-overlay-host" innerHTML={bgOverlayHtml} />
            {props.children}
            <Footer notice={trademarkNotice(props.text)} />
        </>
    );
}

const COVER_SUB =
    "Run game servers, build Discord, Slack and Telegram bots, and manage your files across all your computers, from one app.";
const COVER_ALT = "A model downtown at sunset, seen from a corner, with a river and a bridge along one side, where five coloured towers wear Paperboard panels' icons: Terminal, Drive, Game Server, Bot Creator and Blocks";
const COVER_HINT = "Hover over a building to see its mission.";
const COVER_HINT_TOUCH = "Tap a building to see its mission.";

// What each panel's tower says when it is hovered or tapped, and where it
// leads; a panel without a page of its own yet has no link.
const MISSIONS: { icon: string; name: string; text: string; href?: string }[] = [
    { icon: "drive", name: "Drive", text: "Manage backups and copy files across drives and computers.", href: "/drive" },
    { icon: "terminal", name: "Terminal", text: "Persistent processes accessible anywhere." },
    { icon: "game-server", name: "Game Server", text: "Host Minecraft, Terraria, TF2, and more without a console.", href: "/game-server" },
    { icon: "bot-creator", name: "Bot Creator", text: "Create Discord, Slack, and Telegram bots without code.", href: "/bot-creator" },
    { icon: "blocks", name: "Blocks", text: "Link your panels together with familiar automation tools.", href: "/blocks" },
];

// Where each tower stands in the city's picture, as fractions of it
// (recorded by scripts/render-models.mjs): its icon's middle and its box.
const CITY_SPOTS: Record<string, { dot: number[]; box: number[] }> = RENDERS.city.spots;
const pct = (fraction: number) => `${(fraction * 100).toFixed(2)}%`;
// Towers overlap in the picture, so a nearer tower's target (lower in the
// picture) lies over a farther one's: each target stacks by its box's bottom.
const DEPTH = Object.fromEntries(
    Object.entries(CITY_SPOTS)
        .sort(([, a], [, b]) => a.box[3] - b.box[3])
        .map(([icon], index) => [icon, index + 1]),
);

/**
 * The cover's city with a target over each panel's tower. Hovering one (or
 * tapping it, or focusing it) puts a dot on its icon and a line up to a card
 * with its mission; /js/city-map.js handles taps, Escape and keeping the card
 * on screen. Without the script, hover still opens them.
 */
function CityMap() {
    return (
        <div class="city-map" data-city-map>
            <Render name="city" alt={COVER_ALT} sizes="min(1120px, 150vw)" priority wide />
            <For each={MISSIONS}>
                {(mission) => {
                    const spot = CITY_SPOTS[mission.icon];
                    if (!spot) throw new Error(`paperdocs: the city has no tower for ${mission.icon}; run bun run renders`);
                    const [left, top, right, bottom] = spot.box;
                    return (
                        <div class="city-spot" data-city-spot>
                            <button
                                type="button"
                                class="city-spot-target"
                                style={{ left: pct(left), top: pct(top), width: pct(right - left), height: pct(bottom - top), "z-index": DEPTH[mission.icon] }}
                                aria-expanded="false"
                                aria-controls={`mission-${mission.icon}`}
                            >
                                <span class="sr-only">{mission.name}</span>
                            </button>
                            <div class="city-mission" id={`mission-${mission.icon}`} style={{ left: pct(spot.dot[0]), top: pct(spot.dot[1]) }}>
                                <span class="city-mission-dot" aria-hidden="true" />
                                <span class="city-mission-line" aria-hidden="true" />
                                <div class="city-mission-card" data-city-card>
                                    <p class="city-mission-name">{mission.name}</p>
                                    <p class="city-mission-text">{mission.text}</p>
                                    <Show when={mission.href}>
                                        {(href) => (
                                            <MarketingButton href={href()}>
                                                Learn more<span class="sr-only"> about {mission.name}</span>
                                            </MarketingButton>
                                        )}
                                    </Show>
                                </div>
                            </div>
                        </div>
                    );
                }}
            </For>
        </div>
    );
}
// The panels the cover's towers lead to, as a grid of cards under the city:
// the ones with a page of their own, in the site's order. Each card has its
// own copy, its descriptions kept to one length so the cards match, and a
// close crop of the panel as it is now (public/screens/landing-*.png); its
// name, icon and colour come from the learn page.
const GRID_PANELS = [
    {
        slug: "game-server",
        headline: "A server in minutes",
        text: "Host Minecraft, Terraria, Team Fortress 2 and more. Pick a game, and Paperboard sets up the rest.",
        image: "/screens/landing-gameserver.png",
        alt: "Game Server's servers: Minecraft, Terraria and Factorio servers, four online and two offline",
    },
    {
        slug: "bot-creator",
        headline: "Bots for every chat",
        text: "Make Discord, Slack and Telegram bots with commands, buttons and polls, without writing code.",
        image: "/screens/landing-botcreator.png",
        alt: "A Discord bot's slash commands in Bot Creator: welcome, rules, status, poll, roll, leaderboard and ping",
    },
    {
        slug: "blocks",
        headline: "Connect your panels",
        text: "Snap blocks together to automate any panel, like greeting players or restarting a crashed server.",
        image: "/screens/landing-blocks.png",
        alt: "A Blocks project that welcomes players who join, restarts the server when it crashes, and restarts it every night at 4:00",
    },
].map((card) => {
    const panel = LEARN_PANELS.find((candidate) => candidate.slug === card.slug);
    if (!panel) throw new Error(`paperdocs: the landing features ${card.slug}, which has no learn page`);
    return { ...card, panel };
});
type GridPanel = (typeof GRID_PANELS)[number];
const PANELS_SUB =
    "Paperboard's apps, called panels, turn things that usually take a server and a terminal into simple, clean interfaces that run entirely on your computer. No programming experience needed, and each one is set up faster than you can read this paragraph.";
// every card's headline at one size: the size the longest one fits at
const PANEL_HEADLINE_FIT = Math.max(...GRID_PANELS.map((card) => card.headline.length));
// three across from 900px, one under another below it
const PANEL_SHOT_SIZES = "(max-width: 900px) 92vw, 400px";

/**
 * A panel's card: its real window on a paper card whose offset sheet is the
 * panel's colour, and its copy on an ink card overlapping the window's lower
 * edge.
 */
function PanelCard(props: { card: GridPanel }) {
    return (
        <article class="panel-card" style={{ "--panel-accent": props.card.panel.accent }}>
            <figure class="panel-card-shot screenshot-card">
                <Screenshot src={props.card.image} alt={props.card.alt} sizes={PANEL_SHOT_SIZES} />
            </figure>
            <div class="panel-card-copy">
                <p class="panel-card-name">
                    <Icon src={props.card.panel.icon} size={32} lazy />
                    {props.card.panel.name}
                </p>
                <MarketingHeading level={3} text={props.card.headline} fitLength={PANEL_HEADLINE_FIT} size={32} />
                <p class="panel-card-text">{props.card.text}</p>
                <MarketingButton class="panel-card-button" href={`/${props.card.slug}/`}>
                    {/* "Learn more", with the panel named for screen readers */}
                    <span>Learn more</span>
                    <span class="sr-only"> about {props.card.panel.name}</span>
                </MarketingButton>
            </div>
        </article>
    );
}

// The outro's toy: the panels and the rest of Paperboard's family, to throw
// around the closing download.
const PLAY_ICONS = [
    "/pictures/game-server.png",
    "/pictures/discord-bot.png",
    "/pictures/blocks.png",
    "/pictures/drive.png",
    "/pictures/terminal.png",
    "/pictures/crane.png",
    "/pictures/panel-library.png",
    "/pictures/paperapi.png",
];

const CONNECT_SUB = "Manage files, spawn servers, create backups and run commands across all your computers.";
const CONNECT_ALT =
    "A desktop showing Paperboard's launcher beside an all-in-one installing Paperboard with npx @mileniumhq/paperboard and a laptop opening it, with a mini PC and a Raspberry Pi, each plugged in at the back, on an oak surface";

export function Landing() {
    return (
        <MarketingChrome
            text={[COVER_SUB, COVER_ALT, COVER_HINT, COVER_HINT_TOUCH, ...MISSIONS.flatMap((mission) => [mission.name, mission.text]), PANELS_SUB, ...GRID_PANELS.flatMap((card) => [card.panel.name, card.headline, card.text, card.alt]), CONNECT_SUB, CONNECT_ALT]}
        >
            <main class="page-layout landing">
                <section class="cover">
                    <div class="cover-copy">
                        <MarketingHeading
                            level={1}
                            text="Do more with your computer."
                            lines={["Do more with", "your computer."]}
                            size={84}
                        />
                        <p class="cover-sub">{COVER_SUB}</p>
                        <DownloadCta />
                    </div>
                    <figure class="cover-city">
                        <CityMap />
                        <figcaption class="cover-hint">
                            <span class="cover-hint-hover">{COVER_HINT}</span>
                            <span class="cover-hint-touch">{COVER_HINT_TOUCH}</span>
                        </figcaption>
                    </figure>
                </section>

                <section class="landing-section panels-section" aria-labelledby="panels-heading">
                    <div class="section-intro">
                        <MarketingHeading
                            id="panels-heading"
                            level={2}
                            text="A panel for every job."
                            lines={["A panel for", "every job."]}
                            size={60}
                        />
                        <p>{PANELS_SUB}</p>
                    </div>
                    <div class="panel-grid">
                        <For each={GRID_PANELS}>{(card) => <PanelCard card={card} />}</For>
                    </div>
                </section>

                <section class="landing-section connect" aria-labelledby="connect-heading">
                    <div class="section-intro">
                        <MarketingHeading
                            id="connect-heading"
                            level={2}
                            text="Connect your computers together"
                            lines={["Connect your", "computers together"]}
                            size={64}
                        />
                        <p>{CONNECT_SUB}</p>
                    </div>
                    <figure class="connect-desk">
                        <Render name="desk" alt={CONNECT_ALT} sizes="100vw" wide />
                    </figure>
                </section>

                <section class="outro-section" data-play-field>
                    <div class="outro-copy">
                        <MarketingHeading
                            level={2}
                            text="All this and more."
                            lines={["All this", "and more."]}
                            size={72}
                        />
                        <DownloadCta />
                    </div>
                    <div class="play-icons">
                        <For each={PLAY_ICONS}>
                            {(src) => <Icon class="play-icon" src={src} size={84} draggable={false} />}
                        </For>
                    </div>
                </section>
            </main>
        </MarketingChrome>
    );
}
