// The made-up sites Builder's scenes show: Foxglove Hollow, a quiet survival
// server, open in the editor, beside two smaller ones on the home screen.
// Every name and number here is invented for these screenshots.
import type { PageDocument, PageNode, PropValue, RichText, SiteDocument, ValueData } from "../src/lib/contract";
import { ago } from "shotkit/clock";

export const PANEL = "dev.paperboard.builder";
export const SITE_ID = "3c1d7e52-9a4b-4f1e-8d6c-2b7a5e9f0c13";
export const SITE_NAME = "Foxglove Hollow";
export const PAGE_ID = "8f3a2b1c-4d5e-4f60-9a7b-1c2d3e4f5a6b";

const text = (...parts: (string | { value: string })[]): RichText => parts.map((part) => (typeof part === "string" ? { text: part } : part));

const node = (type: string, id: string, props: Record<string, PropValue>, children?: PageNode[]): PageNode => ({
    id,
    type,
    props,
    ...(children ? { children } : {}),
});

const stat = (id: string, label: string, value: RichText, icon: string, tone: "primary" | "success" | "warning" | "danger" = "primary"): PageNode =>
    node("stat", id, { label: text(label), value, icon, tone, raised: false });

const badge = (id: string, label: string, icon: string, tone: "primary" | "success" | "warning" | "danger"): PageNode =>
    node("badge", id, { text: text(label), icon, tone });

const button = (id: string, label: string, icon: string, style: "primary" | "outline", event: string): PageNode => ({
    ...node("button", id, { label: text(label), icon, style, raised: false }),
    event,
});

const onlinePlayers = ["pxlkt", "Tworpie", "Zaffy", "Mossbell", "Pipwick"];
const thisWeek = ["Build night at the harbor bridge", "Sunday market at spawn", "Lantern Festival decorating", "Fishing tournament on the north dock"];

export const VALUES: Record<string, ValueData> = {
    season: { type: "text", value: "Season 4" },
    playersOnline: { type: "number", value: onlinePlayers.length },
    slots: { type: "number", value: 20 },
    worldDay: { type: "number", value: 418 },
    buildGoal: { type: "number", value: 72 },
    events: { type: "number", value: 6 },
    members: { type: "number", value: 38 },
    eventDay: { type: "text", value: "Saturday at 19:00 UTC" },
    eventLive: { type: "text", value: "yes" },
    onlinePlayers: { type: "list", value: onlinePlayers },
    thisWeek: { type: "list", value: thisWeek },
};

export const PAGE: PageDocument = {
    values: [
        { name: "season", type: "text" },
        { name: "playersOnline", type: "number" },
        { name: "slots", type: "number" },
        { name: "worldDay", type: "number" },
        { name: "buildGoal", type: "number" },
        { name: "events", type: "number" },
        { name: "members", type: "number" },
        { name: "eventDay", type: "text" },
        { name: "eventLive", type: "text" },
        { name: "onlinePlayers", type: "list" },
        { name: "thisWeek", type: "list" },
    ],
    root: node("page", "page", { spacing: "normal", align: "start", background: "back" }, [
        node(
            "header",
            "header",
            {
                title: text("Foxglove Hollow"),
                subtitle: text("A slow-living survival server for builders, wanderers and good company. ", { value: "season" }, " is underway."),
                icon: "eco",
            },
        ),
        node("stack", "badges", { direction: "row" }, [
            badge("badge-online", "Server online", "check_circle", "success"),
            badge("badge-whitelist", "Whitelist open", "lock_open", "primary"),
            badge("badge-java", "Java & Bedrock", "public", "primary"),
        ]),
        node("stack", "stats", { direction: "row" }, [
            stat("stat-online", "Players online", text({ value: "playersOnline" }, " / ", { value: "slots" }), "sports_esports", "success"),
            stat("stat-day", "World day", text("Day ", { value: "worldDay" }), "schedule"),
            stat("stat-events", "Events this month", text({ value: "events" }), "event"),
            stat("stat-members", "Members", text({ value: "members" }), "group"),
        ]),
        node("stack", "highlights", { direction: "row" }, [
            {
                ...node(
                    "card",
                    "event",
                    { spacing: "normal", align: "start", background: "frontest", raised: true },
                    [
                        node("sectionHeader", "event-title", { title: text("Lantern Festival"), icon: "celebration" }),
                        node("text", "event-text", {
                            text: text(
                                "Meet at the harbor on ",
                                { value: "eventDay" },
                                " with a lantern in hand. We'll float them down the river at sunset, then finish with fireworks over the old bridge.",
                            ),
                            style: "body",
                            align: "start",
                        }),
                        node("stack", "event-actions", { direction: "row" }, [
                            button("event-rsvp", "RSVP for Saturday", "notifications", "primary", "rsvp-lantern"),
                            button("event-invite", "Invite a friend", "share", "outline", "invite-friend"),
                        ]),
                    ],
                ),
                showWhen: { value: "eventLive", op: "is", to: "yes" },
            },
            node("card", "bridge", { spacing: "normal", align: "start", background: "front", raised: false }, [
                node("sectionHeader", "bridge-title", { title: text("Harbor bridge"), icon: "build" }),
                node("text", "bridge-text", {
                    text: text("The north shore footbridge is getting a proper rebuild. Every oak plank donated this season goes straight into the crossing — and the lantern dock beside it."),
                    style: "body",
                    align: "start",
                }),
                node("progress", "bridge-progress", { value: { value: "buildGoal" }, max: 100, tone: "success" }),
                node("text", "bridge-caption", {
                    text: text({ value: "buildGoal" }, "% funded · 144 of 200 planks placed"),
                    style: "caption",
                    align: "start",
                }),
                node("stack", "bridge-actions", { direction: "row" }, [button("bridge-claim", "Claim a plank", "add", "outline", "claim-plank")]),
            ]),
        ]),
        node("stack", "community", { direction: "row" }, [
            node("stack", "online-col", { direction: "column" }, [
                node("sectionHeader", "online-title", { title: text("Online right now"), icon: "group" }),
                node("list", "online-list", { items: { value: "onlinePlayers" }, ordered: false }),
            ]),
            node("stack", "week-col", { direction: "column" }, [
                node("sectionHeader", "week-title", { title: text("This week"), icon: "calendar_month" }),
                node("list", "week-list", { items: { value: "thisWeek" }, ordered: true }),
            ]),
        ]),
    ]),
};

export const SITE: SiteDocument = {
    style: { accent: "green", corners: "round", font: "rounded", mode: "auto" },
    pages: [{ id: PAGE_ID, name: "Home", ...PAGE }],
};

/** A small site of one page: a title with a line under it, then what follows. */
const small = (id: string, title: string, line: string, style: SiteDocument["style"], rest: PageNode[]): SiteDocument => ({
    style,
    pages: [
        {
            id,
            name: "Home",
            values: [],
            root: node("page", `${id}-page`, { spacing: "normal", align: "start", background: "back" }, [
                node("header", `${id}-title`, { title: text(title), subtitle: text(line), icon: "" }),
                ...rest,
            ]),
        },
    ],
});

const LANTERN = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const lantern = small(LANTERN, "Lantern Festival", "Saturday night at the harbor, with music by Tworpie and Zaffy.", { accent: "orange", corners: "round", font: "rounded", mode: "dark" }, [
    node("card", `${LANTERN}-card`, { spacing: "normal", align: "start", background: "front", raised: true }, [
        node("sectionHeader", `${LANTERN}-when`, { title: text("Saturday, 19:00 UTC"), icon: "schedule" }),
        node("text", `${LANTERN}-text`, {
            text: text("Bring a lantern, or make one at the dock stall. Fireworks start once the last one is on the water."),
            style: "body",
            align: "start",
        }),
        node("stack", `${LANTERN}-actions`, { direction: "row" }, [button(`${LANTERN}-rsvp`, "I'll be there", "celebration", "primary", "rsvp")]),
    ]),
]);

const MOSSBELL = "0a9b8c7d-6e5f-4a3b-2c1d-0e9f8a7b6c5d";
const mossbell = small(MOSSBELL, "Mossbell's builds", "Bridges, lighthouses and one very tall windmill.", { accent: "teal", corners: "normal", font: "standard", mode: "light" }, [
    node("stack", `${MOSSBELL}-stats`, { direction: "row" }, [
        stat(`${MOSSBELL}-builds`, "Builds", text("23"), "construction"),
        stat(`${MOSSBELL}-blocks`, "Blocks placed", text("184k"), "view_in_ar", "success"),
    ]),
    node("text", `${MOSSBELL}-text`, {
        text: text("The windmill took three seasons and most of a mountain. Tours run every Sunday from spawn."),
        style: "body",
        align: "start",
    }),
]);

/** The sites on disk, as Builder's service keeps them: by id, each file's contents. */
export function sites() {
    return {
        [SITE_ID]: { name: SITE_NAME, created: ago("30d"), edited: ago("5m"), document: SITE, values: { [PAGE_ID]: VALUES } },
        "6e2f4a81-0b3c-4d5e-9f7a-8c1b2d3e4f50": {
            name: "Lantern Festival",
            created: ago("9d"),
            edited: ago("3h"),
            document: lantern,
            values: {},
        },
        "9d8c7b6a-5f4e-4d3c-2b1a-0f9e8d7c6b5a": {
            name: "Mossbell's builds",
            created: ago("40d"),
            edited: ago("6d"),
            document: mossbell,
            values: {},
        },
    };
}
