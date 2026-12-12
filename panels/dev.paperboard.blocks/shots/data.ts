// Blocks' made-up projects: flows of its own blocks and of the panels beside
// it on the stage (Bot Creator's bots, Terminal's saved commands, Game
// Server's Minecraft server), saved as
// the editor saves a canvas. Panel blocks are drawn from the live registry,
// so a project saves no schemas; its miniature is drawn when it first opens.
import { createHash } from "node:crypto";
import { ago } from "shotkit/standIn";

type Json = Record<string, unknown>;

const BOT_CREATOR = "dev.paperboard.botcreator";
const TERMINAL = "dev.paperboard.terminal";
const GAME_SERVER = "dev.paperboard.gameserver";
/** the Minecraft server Game Server's made-up data has online */
const BLOCK_BUILDERS = "block-builders";
/** the Discord bot Bot Creator's made-up data has online */
const ARCADE = "b-arcade7f21c0";

// ─── how a canvas saves blocks ───────────────────────────────────────────────

const text = (t: string): Json => ({ shadow: { type: "text", fields: { TEXT: t } } });
const num = (n: number): Json => ({ shadow: { type: "math_number", fields: { NUM: n } } });
const held = (block: Json): Json => ({ block });
/** "create text with": its parts, made-up text and blocks, joined */
const join = (...parts: (string | Json)[]): Json =>
    held({ type: "text_join", extraState: { itemCount: parts.length }, inputs: Object.fromEntries(parts.map((p, i) => [`ADD${i}`, typeof p === "string" ? text(p) : held(p)])) });
const log = (value: Json): Json => ({ type: "pb_log", inputs: { TEXT: value } });
/** steps one under another */
const steps = (...blocks: Json[]): Json => blocks.reduceRight<Json | undefined>((next, block) => held({ ...block, ...(next ? { next } : {}) }), undefined)!;
const variable = (id: string): Json => ({ type: "variables_get", fields: { VAR: { id } } });

/** a panel's block, as blocks/src/lib/names.ts names it: "pb.<kind>|<panel>|<entry>[|<key>]" */
const entry = (kind: string, panelId: string, what: string, project?: string, key?: string) =>
    ["pb." + kind, panelId, `${project ? `${project}/` : ""}${what}`, ...(key ? [key] : [])].join("|");
/** a dropdown of the values a panel's type lists, set to one; `empty` is what an optional one says for none */
const choice = (typeRef: string, value?: string, empty?: "any" | "none"): Json => ({
    shadow: { type: ["pb.choice", typeRef, ...(empty ? [empty] : [])].join("|"), ...(value !== undefined ? { fields: { VALUE: JSON.stringify(value) } } : {}) },
});
const property = (typeRef: string, field: string, of: Json): Json => ({ type: `pb.property|${typeRef}`, fields: { FIELD: field }, inputs: { VALUE: held(of) } });

// ─── the projects ────────────────────────────────────────────────────────────

interface Seeded {
    id: string;
    name: string;
    /** when it was made and last edited, before the stage's moment */
    created: string;
    edited: string;
    /** its stacks, each where it sits on the canvas */
    stacks: { at: [number, number]; block: Json }[];
    variables?: { id: string; name: string }[];
    /** what its flows keep in Data */
    data?: Record<string, unknown>;
}

const arcadeEvent = (id: string) => entry("event", BOT_CREATOR, `event.${id}`, ARCADE);
const arcadeValue = (event: string, key: string): Json => ({ type: entry("event-value", BOT_CREATOR, `event.${event}`, ARCADE, key) });
const anyServer = choice(`${BOT_CREATOR}:server`, undefined, "any");
const anyChannel = choice(`${BOT_CREATOR}:channel`, undefined, "any");
const blockBuilders = choice(`${GAME_SERVER}:server`, BLOCK_BUILDERS);
/** the player who just joined Block Builders */
const joined = (): Json => ({ type: entry("event-value", GAME_SERVER, "event.player-joined", BLOCK_BUILDERS, "player") });
/** the Arcade bot's message to #minecraft in Bot Creator's made-up Block Builders guild */
const toMinecraft = (content: Json): Json => ({
    type: entry("command", BOT_CREATOR, "command.send-message", ARCADE),
    inputs: { content, channel: choice(`${BOT_CREATOR}:channel`, "110293847561029391") },
});

/** the Slack bot Bot Creator's made-up data has in #standup */
const STANDUP = "b-standup51d8b";
/** #standup, as Bot Creator's stand-in names its Slack channels */
const STANDUP_CHANNEL = "C08STAN0";
/** a dropdown of choices an input of Standup's block lists, set to one */
const standupPick = (what: string, input: string, value: unknown): Json => ({
    shadow: { type: entry("choices", BOT_CREATOR, what, STANDUP, input), fields: { VALUE: JSON.stringify(value) } },
});
/** the event a saved slash command starts, named as Bot Creator names it (src/blocks/events.ts commandEventId) */
const slashEvent = (name: string) => `event.slash-${name}-${createHash("sha256").update(`global:${name}`).digest("hex").slice(0, 10)}`;
const standupValue = (event: string, key: string): Json => held({ type: entry("event-value", BOT_CREATOR, event, STANDUP, key) });
const button = (style: string, label: string, action: string): Json =>
    held({
        type: entry("value", BOT_CREATOR, "value.create-button", STANDUP),
        inputs: { style: standupPick("value.create-button", "style", style), label: text(label), "action-id": text(action) },
    });
/** Respond to Interaction: just for whoever used it, as a new message or in place of the one its button was on */
const respond = (event: string, reply: Json, replace: boolean, buttons?: Json): Json => ({
    type: entry("command", BOT_CREATOR, "command.respond-to-interaction", STANDUP),
    inputs: {
        interaction: standupValue(event, "interaction"),
        text: reply,
        ...(buttons ? { buttons } : {}),
        ephemeral: standupPick("command.respond-to-interaction", "ephemeral", true),
        replace: standupPick("command.respond-to-interaction", "replace", replace),
    },
});

export const PROJECTS: Seeded[] = [
    {
        id: "p-9b1d4e7a20c3",
        name: "Block Builders SMP",
        created: "21d 6h",
        edited: "14m",
        stacks: [
            {
                at: [0, 0],
                block: {
                    type: entry("event", GAME_SERVER, "event.player-joined", BLOCK_BUILDERS),
                    inputs: {
                        player: choice(`${GAME_SERVER}:player`, undefined, "any"),
                        DO: steps(
                            { type: entry("command", GAME_SERVER, "command.say", BLOCK_BUILDERS), inputs: { message: join("Welcome back, ", joined(), "!") } },
                            toMinecraft(join(joined(), " joined the server")),
                        ),
                    },
                },
            },
            {
                at: [462, 0],
                block: {
                    type: "pb_every_day",
                    fields: { TIME: "04:00" },
                    inputs: { DO: steps({ type: entry("command", GAME_SERVER, "command.restart-server"), inputs: { server: blockBuilders } }, log(text("Restarted"))) },
                },
            },
            {
                at: [462, 310],
                block: {
                    type: entry("event", GAME_SERVER, "event.server-crashed"),
                    inputs: {
                        server: choice(`${GAME_SERVER}:server`, BLOCK_BUILDERS, "any"),
                        DO: steps({ type: entry("command", GAME_SERVER, "command.start-server"), inputs: { server: blockBuilders } }, toMinecraft(text("The server crashed, starting it again"))),
                    },
                },
            },
            {
                at: [462, 175],
                block: {
                    type: "pb_every_day",
                    fields: { TIME: "03:55" },
                    inputs: { DO: steps({ type: entry("command", GAME_SERVER, "command.say", BLOCK_BUILDERS), inputs: { message: text("Restarting in 5 minutes, save your builds!") } }) },
                },
            },
        ],
    },
    {
        id: "p-3c9e1a7f52d0",
        name: "Morning report",
        created: "9d 3h",
        edited: "32m",
        variables: [{ id: "v-bot", name: "bot" }],
        stacks: [
            {
                at: [0, 0],
                block: {
                    type: "pb_on_run",
                    inputs: {
                        DO: steps(
                            log(join("Good morning! Your bots: ", { type: "lists_length", inputs: { VALUE: held({ type: entry("value", BOT_CREATOR, "value.bots") }) } })),
                            {
                                type: "controls_forEach",
                                fields: { VAR: { id: "v-bot" } },
                                inputs: {
                                    LIST: held({ type: entry("value", BOT_CREATOR, "value.bots") }),
                                    DO: steps({
                                        type: "controls_if",
                                        inputs: {
                                            IF0: held({
                                                type: "logic_compare",
                                                fields: { OP: "NEQ" },
                                                inputs: { A: held(property(`${BOT_CREATOR}:bot`, "status", variable("v-bot"))), B: text("online") },
                                            }),
                                            DO0: steps(log(join(property(`${BOT_CREATOR}:bot`, "name", variable("v-bot")), " is ", property(`${BOT_CREATOR}:bot`, "status", variable("v-bot"))))),
                                        },
                                    }),
                                },
                            },
                        ),
                    },
                },
            },
        ],
    },
    {
        id: "p-8a41f0c6e2b9",
        name: "Visit counter",
        created: "12d 6h",
        edited: "4h 12m",
        stacks: [
            {
                at: [0, 0],
                block: {
                    type: arcadeEvent("member-joined"),
                    inputs: {
                        server: anyServer,
                        DO: steps(
                            { type: "pb_data_change", inputs: { KEY: text("visits"), BY: num(1) } },
                            { type: "pb_data_set", inputs: { KEY: text("last visitor"), VALUE: held(arcadeValue("member-joined", "user")) } },
                        ),
                    },
                },
            },
            {
                at: [0, 190],
                block: {
                    type: "pb_on_run",
                    inputs: { DO: steps(log(join("Visits so far: ", { type: "pb_data_get", inputs: { KEY: text("visits"), DEFAULT: num(0) } }))) },
                },
            },
        ],
        data: { visits: 128, "last visitor": "KatPilot", "visits this week": 23, "best day": "Saturday" },
    },
    {
        id: "p-d27b5e90a1c4",
        name: "Discord welcome",
        created: "21d 2h",
        edited: "7d 1h",
        stacks: [
            {
                at: [0, 0],
                block: {
                    type: arcadeEvent("member-joined"),
                    inputs: {
                        server: anyServer,
                        DO: steps({
                            type: entry("command", BOT_CREATOR, "command.send-dm", ARCADE),
                            inputs: {
                                content: text("Welcome to Block Builders! Read #rules first, then say hi in #general."),
                                user: held(arcadeValue("member-joined", "user")),
                            },
                        }),
                    },
                },
            },
        ],
    },
    {
        id: "p-5f3a8c1e9d72",
        name: "Daily standup",
        created: "28d 1h",
        edited: "2h 40m",
        stacks: [
            {
                at: [0, 0],
                block: {
                    type: entry("event", BOT_CREATOR, slashEvent("standup"), STANDUP),
                    inputs: {
                        DO: steps(
                            respond(
                                slashEvent("standup"),
                                text("How's today going?"),
                                false,
                                held({ type: "lists_create_with", extraState: { itemCount: 2 }, inputs: { ADD0: button("primary", "On track", "on-track"), ADD1: button("danger", "Blocked", "blocked") } }),
                            ),
                        ),
                    },
                },
            },
            {
                at: [390, 0],
                block: {
                    type: entry("event", BOT_CREATOR, "event.button-used", STANDUP),
                    inputs: {
                        "action-id": text("blocked"),
                        DO: steps(
                            {
                                type: entry("command", BOT_CREATOR, "command.send-message", STANDUP),
                                inputs: {
                                    text: join(property(`${BOT_CREATOR}:slack-user`, "mention", { type: entry("event-value", BOT_CREATOR, "event.button-used", STANDUP, "user") }), " is blocked and could use a hand"),
                                    channel: choice(`${BOT_CREATOR}:slack-channel`, STANDUP_CHANNEL),
                                },
                            },
                            respond("event.button-used", text("Thanks, I let the team know"), true),
                        ),
                    },
                },
            },
        ],
    },
    {
        id: "p-61e0b4d93f7a",
        name: "Photo backup",
        created: "30d 4h",
        edited: "9d 2h",
        stacks: [
            {
                at: [0, 0],
                block: {
                    type: "pb_every_day",
                    fields: { TIME: "02:00" },
                    inputs: {
                        DO: steps(
                            { type: entry("command", TERMINAL, "command.run-saved-command"), inputs: { command: choice(`${TERMINAL}:saved-command`, "cmd_photos") } },
                            log(text("Photos backed up")),
                        ),
                    },
                },
            },
        ],
    },
    {
        id: "p-f5a2c8e71b06",
        name: "Quiz night",
        created: "40d 8h",
        edited: "12d 5h",
        stacks: [
            {
                at: [0, 0],
                block: {
                    type: arcadeEvent("message-received"),
                    inputs: {
                        channel: anyChannel,
                        DO: steps({
                            type: "controls_if",
                            inputs: {
                                IF0: held({ type: "logic_compare", fields: { OP: "EQ" }, inputs: { A: held(arcadeValue("message-received", "content")), B: text("!trivia") } }),
                                DO0: steps({
                                    type: entry("command", BOT_CREATOR, "command.reply-to-message", ARCADE),
                                    inputs: {
                                        message: held(arcadeValue("message-received", "message")),
                                        content: text("Question 1: Which planet has the longest day?"),
                                    },
                                }),
                            },
                        }),
                    },
                },
            },
        ],
    },
];

// ─── as Blocks keeps them ────────────────────────────────────────────────────

/** an id a block keeps from one run to the next, from where it is in its project */
const blockId = (project: string, at: string) => createHash("sha256").update(`${project}/${at}`).digest("base64url").slice(0, 20);

/** gives every block an id, as Blockly would: a schedule and a failure are named by their block's */
function identified(project: string, block: Json, at: string): Json {
    const out: Json = { ...block, id: blockId(project, at) };
    if (block.inputs) {
        out.inputs = Object.fromEntries(
            Object.entries(block.inputs as Record<string, Json>).map(([name, input]) => [
                name,
                {
                    ...(input.block ? { block: identified(project, input.block as Json, `${at}.${name}`) } : {}),
                    ...(input.shadow ? { shadow: identified(project, input.shadow as Json, `${at}.${name}~`) } : {}),
                },
            ]),
        );
    }
    if (block.next) out.next = { block: identified(project, (block.next as Json).block as Json, `${at}>`) };
    return out;
}

export function projectIndex() {
    return {
        version: 1,
        projects: PROJECTS.map((p) => ({ id: p.id, name: p.name, enabled: true, createdAt: ago(p.created), editedAt: ago(p.edited), preview: null })),
    };
}

export function projectFlows(p: Seeded) {
    return {
        workspace: {
            blocks: { languageVersion: 0, blocks: p.stacks.map(({ at, block }, i) => ({ ...identified(p.id, block, String(i)), x: at[0], y: at[1] })) },
            ...(p.variables ? { variables: p.variables } : {}),
        },
        schemas: {},
    };
}

export const projectData = (p: Seeded) => (p.data ? { version: 1, values: p.data } : null);
