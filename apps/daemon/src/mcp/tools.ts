// The Blocks MCP's tools: every block of every panel on every computer, in
// six tools whose size doesn't grow with the panels. An agent searches for
// what it needs (search_blocks), sees one block in full, and runs it. They
// are built from the block definitions alone, so a panel's new block is the
// agent's at once, with no code here.
//
// Safety comes from the definitions too: a command marked `dangerous` (it
// deletes for good or runs a shell command) is run only by
// run_dangerous_block, which a client can hold for the user's say-so, and
// every other command only by run_block. Internal blocks are never listed,
// so never found or run. A secret a block gives is never shown; a file is
// shown as its handle (name, type, size), which another block takes as is.
import { CORE_BLOCKS_PANEL, SECRET_MASK, isBlockFile, isBlockSecret, parseTypeRef, type BlockChoice, type BlockInputSchema, type BlockSecret, type ParsedType } from "@mileniumhq/paperapi/blocksSchema";
import type { BlockInfo, BlockProjectInfo } from "@mileniumhq/paperapi/blocks";
import { failure, offline, thisComputerOnly, type Computer, type Computers, type Reach } from "./reach";

/** what a tool answers: text, and whether it's a failure */
export interface ToolAnswer {
    text: string;
    isError?: boolean;
}

export interface ToolSpec {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations: Record<string, unknown>;
}

const MAX_HITS = 25;
// a panel's or project's blocks are listed whole: there's nothing to narrow them by
const MAX_LISTED = 120;
const MAX_DESCRIBED = 10;
const MAX_CHOICES = 100;
const MAX_INPUT_CHARS = 64 * 1024;
const MAX_ANSWER_CHARS = 20_000;
const LINE_DESCRIPTION = 90;
// a dropdown's choices are asked of a panel's service, which may be starting
const CHOICES_WAIT_MS = 30_000;

const blockArg = { type: "string", description: 'A block id as search_blocks shows it: "panel:entry".' };
const computerArg = { type: "string", description: "A computer's name or id; this one when left out." };
const inputsArg = { type: "object", description: "Values by input key." };

const run = (dangerous: boolean): ToolSpec => ({
    name: dangerous ? "run_dangerous_block" : "run_block",
    description: dangerous
        ? "Run a command marked dangerous: it deletes something for good or runs a shell command. Only when the user asked for exactly this."
        : "Run a command block. Dangerous ones need run_dangerous_block.",
    inputSchema: { type: "object", properties: { block: blockArg, inputs: inputsArg, computer: computerArg }, required: ["block"] },
    annotations: { readOnlyHint: false, destructiveHint: dangerous, openWorldHint: true },
});

export const TOOLS: ToolSpec[] = [
    {
        name: "search_blocks",
        description:
            "Find what Paperboard can do. Panels (Game Server, Drive, Bot Creator, ...) and Paperboard itself offer blocks: commands act, values read, types have fields. " +
            "Nothing given: the computers, panels and projects. `query`: matching blocks. `panel`: all of its blocks. `block`: one in full, with its inputs.",
        inputSchema: {
            type: "object",
            properties: {
                query: { type: "string", description: "Words to look for." },
                panel: { type: "string" },
                project: { type: "string", description: "A project id (a server, a bot)." },
                block: { type: "string", description: "Block or type ids, comma separated, for them in full." },
                computer: computerArg,
            },
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: "block_choices",
        description: "The values an input takes now (which servers, which channels): a `block` and `input`, or a `type` for every value of it.",
        inputSchema: {
            type: "object",
            properties: {
                block: blockArg,
                input: { type: "string" },
                inputs: { type: "object", description: "The block's other inputs, for choices that follow them." },
                type: { type: "string", description: 'A type id ("panel:type").' },
                project: { type: "string", description: "With `type`: list the values in this project." },
                computer: computerArg,
            },
        },
        annotations: { readOnlyHint: true, openWorldHint: true },
    },
    {
        name: "block_field",
        description: "Read one field of a typed value a block gave (a server's status, a member's name).",
        inputSchema: {
            type: "object",
            properties: {
                type: { type: "string", description: 'The type id ("panel:type").' },
                field: { type: "string" },
                value: { description: "The value, as a block gave it." },
                project: { type: "string", description: "For a field read in a project." },
                computer: computerArg,
            },
            required: ["type", "field", "value"],
        },
        annotations: { readOnlyHint: true, openWorldHint: true },
    },
    {
        name: "read_block",
        description: "Read a value block.",
        inputSchema: { type: "object", properties: { block: blockArg, inputs: inputsArg, computer: computerArg }, required: ["block"] },
        annotations: { readOnlyHint: true, openWorldHint: true },
    },
    run(false),
    run(true),
];

/** The server's instructions to the client: how the tools fit together. */
export const INSTRUCTIONS =
    "Paperboard runs panels (apps such as game servers, bots and file sync) on the user's computers, and each offers blocks. " +
    "Find blocks with search_blocks, see the ones you'll use in full (several ids at once) before their first run, then run_block or read_block. Timestamps and durations are milliseconds.";

type Args = Record<string, unknown>;

/** One block as listed, with the computer it's on. */
interface Found {
    reach: Reach;
    info: BlockInfo;
    /** every block its computer lists */
    listed: BlockInfo[];
}

export interface BlocksTools {
    list(): ToolSpec[];
    call(name: string, args: Args, signal: AbortSignal): Promise<ToolAnswer>;
    /** the same tools, reaching only this computer */
    thisComputer(): BlocksTools;
}

export function blocksTools(computers: Computers): BlocksTools {
    return {
        list: () => TOOLS,
        thisComputer: () => blocksTools(thisComputerOnly(computers)),
        call: async (name, args, signal) => {
            try {
                switch (name) {
                    case "search_blocks":
                        return await search(args);
                    case "block_choices":
                        return await choices(args, signal);
                    case "block_field":
                        return await field(args, signal);
                    case "read_block":
                        return await runOne(args, "value", false, signal);
                    case "run_block":
                        return await runOne(args, "command", false, signal);
                    case "run_dangerous_block":
                        return await runOne(args, "command", true, signal);
                    default:
                        return fault(`There's no tool "${name}".`);
                }
            } catch (err) {
                return fault(failure(err));
            }
        },
    };

    /** The computer named, or this one; refused at once when it's known to be off. */
    function reachOf(args: Args): Reach {
        const all = computers.list();
        const named = text(args.computer);
        let computer: Computer | undefined;
        if (!named) computer = all.find((c) => c.isThis);
        else {
            computer = all.find((c) => c.id === named);
            if (!computer) {
                const byName = all.filter((c) => c.name.toLowerCase() === named.toLowerCase());
                if (byName.length > 1) throw new Error(`More than one computer is called "${named}": name one by its id (${byName.map((c) => c.id).join(", ")}).`);
                computer = byName[0];
            }
        }
        if (!computer) throw new Error(`There's no computer "${named}". The computers: ${all.map((c) => c.name).join(", ")}.`);
        if (!computer.isThis && computers.isDown(computer.id)) throw offline(computer);
        return computers.reach(computer);
    }

    /** The block an id names, as its computer lists it now: what may run is decided against this, never an older list. */
    async function find(args: Args): Promise<Found> {
        const id = text(args.block);
        if (!id) throw new Error("Say which block.");
        const reach = reachOf(args);
        const listed = await reach.list();
        return { reach, info: lookup(reach, listed, id), listed };
    }

    async function search(args: Args): Promise<ToolAnswer> {
        const reach = reachOf(args);
        const ids = text(args.block).split(",").map((id) => id.trim()).filter(Boolean);
        if (ids.length > MAX_DESCRIBED) throw new Error(`Name at most ${MAX_DESCRIBED} blocks at once.`);
        if (ids.length) {
            const listed = await reach.list();
            const each = ids.map((id) => {
                try {
                    return describe({ reach, info: lookup(reach, listed, id), listed });
                } catch (err) {
                    return failure(err); // quiet: said in the answer, beside the blocks that were found
                }
            });
            return { text: each.join("\n\n") };
        }
        const [blocks, projects] = await Promise.all([reach.list().then((all) => all.filter(usable)), reach.projects()]);
        const panel = panelNamed(blocks, text(args.panel));
        const project = text(args.project);
        const query = text(args.query);
        let shown = blocks;
        if (panel) {
            shown = shown.filter((b) => b.panelId === panel);
            if (!shown.length) throw new Error(`${where(reach)}has no panel "${panel}" with blocks. ${panelList(blocks)}`);
        }
        if (project) {
            shown = shown.filter((b) => b.project === project);
            if (!shown.length) throw new Error(`${where(reach)}has no project "${project}"${panel ? ` in ${panel}` : ""}.`);
        }
        if (!query && !panel && !project) return { text: overview(reach, computers, blocks, projects) };
        const names = new Map(projects.map((p) => [`${p.panelId}:${p.id}`, p.name]));
        if (query) {
            const all = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
            // short words ("a", "to") match nearly everything, unless they're all there is ("ip")
            const words = all.some((w) => w.length > 2) ? all.filter((w) => w.length > 2) : all;
            const scored = shown.map((b) => ({ b, score: score(b, words, names) })).filter((s) => s.score > 0);
            scored.sort((a, b) => b.score - a.score);
            shown = scored.map((s) => s.b);
            if (!shown.length) return { text: `Nothing ${where(reach, "on ")}matches "${query}". ${panelList(blocks)}` };
        } else if (!project) {
            // a panel's own blocks, and how many each project has: one project at a time after that
            shown = shown.filter((b) => !b.project);
        }
        return { text: lines(reach, shown, panel && !project && !query ? projects.filter((p) => p.panelId === panel) : [], names, query ? MAX_HITS : MAX_LISTED) };
    }

    async function runOne(args: Args, kind: "command" | "value", dangerousTool: boolean, signal: AbortSignal): Promise<ToolAnswer> {
        const { reach, info } = await find(args);
        const s = info.schema;
        const id = idOf(info);
        if (s.kind !== kind) {
            if (s.kind === "value") throw new Error(`${id} is a value: read it with read_block.`);
            if (s.kind === "command") throw new Error(`${id} is a command: run it with ${s.dangerous ? "run_dangerous_block" : "run_block"}.`);
            if (s.kind === "type") throw new Error(`${id} is a type: read a value's field with block_field, or its values with block_choices.`);
            throw new Error(`${id} is an event: flows in the Blocks panel start from it. It can't be run.`);
        }
        if (s.kind === "command" && Boolean(s.dangerous) !== dangerousTool) {
            throw new Error(s.dangerous ? `${id} is dangerous: it can't be taken back. Run it with run_dangerous_block, only if the user asked for exactly this.` : `${id} isn't dangerous: run it with run_block.`);
        }
        const inputs = inputsOf(args);
        const kept: BlockSecret[] = [];
        try {
            const given = await withSecrets(reach, inputs, s.inputs, kept);
            const answer = await reach.call(info.panelId, info.entry, { inputs: given }, signal);
            return present(answer, s.kind === "command" ? "Done." : "It reads as nothing.");
        } finally {
            // quiet: a kept secret nobody let go of is forgotten within a day anyway
            if (kept.length) await reach.releaseSecrets(kept).catch(() => undefined);
        }
    }

    async function field(args: Args, signal: AbortSignal): Promise<ToolAnswer> {
        const reach = reachOf(args);
        const type = await typeOf(reach, text(args.type));
        const key = text(args.field);
        const def = type.schema.kind === "type" ? type.schema.fields?.[key] : undefined;
        if (!def) throw new Error(`${idOf(type)} has no field "${key}". Its fields: ${Object.keys((type.schema.kind === "type" && type.schema.fields) || {}).join(", ") || "none"}.`);
        const project = text(args.project);
        if (def.perProject && !project) throw new Error(`${def.name} is read in one of ${type.panelId}'s projects: name it.`);
        if (JSON.stringify(args.value ?? null).length > MAX_INPUT_CHARS) throw new Error(`The value is limited to ${MAX_INPUT_CHARS / 1024} KB.`);
        return present(await reach.call(type.panelId, type.entry, { field: key, value: args.value ?? null, ...(project ? { project } : {}) }, signal), "It reads as nothing.");
    }

    async function choices(args: Args, signal: AbortSignal): Promise<ToolAnswer> {
        const typeRef = text(args.type);
        const waited = AbortSignal.any([signal, AbortSignal.timeout(CHOICES_WAIT_MS)]);
        if (typeRef) {
            const reach = reachOf(args);
            return typeValues(reach, await typeOf(reach, typeRef), text(args.project) || undefined, waited);
        }
        const key = text(args.input);
        if (!key) throw new Error("Name a block and its input, or a type.");
        const { reach, info } = await find(args);
        const inputs = info.schema.kind === "type" ? undefined : info.schema.inputs;
        const def = inputs?.[key];
        if (!def) throw new Error(`${idOf(info)} has no input "${key}". Its inputs: ${Object.keys(inputs ?? {}).join(", ") || "none"}.`);
        if (def.choices) return choiceList(def.choices, def.anyValue);
        if (def.dynamicChoices) {
            const others = args.inputs === undefined ? {} : inputsOf(args);
            return choiceList((await reach.call(info.panelId, info.entry, { choices: key, inputs: others }, waited)) as BlockChoice[], def.anyValue);
        }
        const custom = customType(def.type);
        if (custom) {
            const type = await typeOf(reach, custom);
            // a type's values are listed in a project of the type's own panel
            return typeValues(reach, type, type.panelId === info.panelId ? info.project : undefined, waited);
        }
        return { text: `${key} takes any ${def.type}${def.default !== undefined ? ` (${JSON.stringify(def.default)} when left out)` : ""}: there's no list.` };
    }

    async function typeValues(reach: Reach, type: BlockInfo, project: string | undefined, signal: AbortSignal): Promise<ToolAnswer> {
        if (type.schema.kind !== "type" || !type.schema.dynamicChoices) {
            const what = type.schema.kind === "type" ? ` Its values are ${type.schema.base}${type.schema.description ? `: ${type.schema.description}` : ""}.` : "";
            throw new Error(`${idOf(type)} doesn't list its values.${what} A block that gives one is another way to get one.`);
        }
        return choiceList((await reach.call(type.panelId, type.entry, { choices: true, ...(project ? { project } : {}) }, signal)) as BlockChoice[]);
    }
}

// ─── Finding ────────────────────────────────────────────────────────────────

/** The block an id names among those listed; a type by "panel:type", as the lists show it, or by its entry. */
function lookup(reach: Reach, listed: BlockInfo[], id: string): BlockInfo {
    const { panelId: named, entry } = splitId(id);
    const panelId = panelNamed(listed, named);
    const info = listed.find((b) => b.panelId === panelId && b.entry === entry) ?? listed.find((b) => b.panelId === panelId && b.entry === `type.${entry}` && b.schema.kind === "type");
    if (!info) throw new Error(`${where(reach)}has no block "${id}". Find it with search_blocks${entry.includes("/") ? "" : "; a project's block starts with its project, as \"panel:project/command.id\""}.`);
    return info;
}

/** "panel:entry", split; a type's id is "panel:type", its entry "type.<id>". */
function splitId(id: string): { panelId: string; entry: string } {
    const colon = id.indexOf(":");
    if (colon <= 0 || colon === id.length - 1) throw new Error(`"${id}" isn't a block id: it is "panel:entry", as search_blocks shows it.`);
    return { panelId: id.slice(0, colon), entry: id.slice(colon + 1) };
}

/** A panel's id, or the last part of one when only one panel's ends so: "drive" for "dev.paperboard.drive". */
function panelNamed(listed: BlockInfo[], named: string): string {
    if (listed.some((b) => b.panelId === named)) return named;
    const ending = [...new Set(listed.map((b) => b.panelId).filter((id) => id.endsWith(`.${named}`)))];
    return ending.length === 1 ? ending[0] : named;
}

/** A type, by "panel:type" or its entry "panel:type.<id>". */
async function typeOf(reach: Reach, ref: string): Promise<BlockInfo> {
    if (!ref) throw new Error("Say which type.");
    const { panelId: named, entry } = splitId(ref);
    const listed = await reach.list();
    const panelId = panelNamed(listed, named);
    const wanted = entry.startsWith("type.") ? entry : `type.${entry}`;
    const type = listed.find((b) => b.panelId === panelId && b.entry === wanted && b.schema.kind === "type");
    if (!type) throw new Error(`${where(reach)}has no type "${ref}".`);
    return type;
}

/** What an agent can use: events start flows and can't be run, so they're left out. */
const usable = (b: BlockInfo) => b.schema.kind !== "event";

const idOf = (b: BlockInfo) => (b.schema.kind === "type" ? `${b.panelId}:${b.entry.slice("type.".length)}` : `${b.panelId}:${b.entry}`);
/** the entry without its project, which blocks of every project share */
const bare = (b: BlockInfo) => (b.project ? b.entry.slice(b.project.length + 1) : b.entry);

const where = (reach: Reach, preposition = "") => (reach.computer.isThis ? (preposition ? "" : "This computer ") : `${preposition}${reach.computer.name} `);

/** How well a block matches: first how many of the words it has, then where they are. */
function score(b: BlockInfo, words: string[], projectNames: Map<string, string>): number {
    const s = b.schema;
    // a word matches where one starts: "server" finds "game-server" and "Servers", "to" no "stop"
    const has = (field: string, word: string) => new RegExp(`(^|[^\\p{L}\\p{N}])${word}`, "iu").test(field);
    const fields: [string, number][] = [
        [s.name, 4],
        [bare(b), 3],
        ["category" in s && s.category ? s.category : "", 2],
        [b.panelId, 2],
        [b.project ? `${b.project} ${projectNames.get(`${b.panelId}:${b.project}`) ?? ""}` : "", 2],
        [s.description ?? "", 1],
    ];
    let matched = 0;
    let weight = 0;
    for (const word of words) {
        let found = false;
        for (const [field, w] of fields) {
            if (!has(field, word)) continue;
            weight += w;
            found = true;
        }
        if (found) matched++;
    }
    return matched * 100 + weight;
}

// ─── Showing ────────────────────────────────────────────────────────────────

function overview(reach: Reach, computers: Computers, blocks: BlockInfo[], projects: BlockProjectInfo[]): string {
    const all = computers.list();
    const out: string[] = [];
    if (all.length > 1) {
        const state = (c: Computer) => (c.isThis ? ", this one" : computers.isDown(c.id) ? ", off" : "");
        out.push(`Computers: ${all.map((c) => `${c.name} (id ${c.id}${state(c)})`).join(", ")}. Name one as \`computer\` for its blocks.`);
    }
    out.push(`Panels ${reach.computer.isThis ? "here" : `on ${reach.computer.name}`}, with how many blocks:`);
    for (const [panelId, count] of panels(blocks)) {
        const own = projects.filter((p) => p.panelId === panelId);
        const listed = own.slice(0, 12).map((p) => `${p.id} "${p.name}"`).join(", ");
        out.push(`  ${panelId} (${count})${own.length ? `; projects: ${listed}${own.length > 12 ? `, ${own.length - 12} more` : ""}` : ""}`);
    }
    out.push("Search with `query`, or name a `panel` or `project` to list its blocks.");
    return out.join("\n");
}

function panels(blocks: BlockInfo[]): [string, number][] {
    const counts = new Map<string, number>();
    for (const b of blocks) counts.set(b.panelId, (counts.get(b.panelId) ?? 0) + 1);
    // Paperboard's own blocks last, as Blocks shows them
    return [...counts].sort(([a], [b]) => Number(a === CORE_BLOCKS_PANEL) - Number(b === CORE_BLOCKS_PANEL) || a.localeCompare(b));
}

const panelList = (blocks: BlockInfo[]) => `Panels: ${panels(blocks).map(([id]) => id).join(", ") || "none"}.`;

/**
 * Blocks one to a line, under their panel, the best first; a panel's types
 * on one line after them. Projects share their blocks, so one block of many
 * projects is one line that names them.
 */
function lines(reach: Reach, blocks: BlockInfo[], projects: BlockProjectInfo[], names: Map<string, string>, limit: number): string {
    const groups = new Map<string, { first: BlockInfo; projects: string[] }>();
    for (const b of blocks) {
        const key = `${b.panelId}:${b.project ? "{project}/" : ""}${bare(b)}`;
        const group = groups.get(key);
        if (group) group.projects.push(b.project!);
        else groups.set(key, { first: b, projects: b.project ? [b.project] : [] });
    }
    // by panel, in the order each panel's best block comes
    const byPanel = new Map<string, { blocks: string[]; types: string[] }>();
    for (const { first, projects: of } of [...groups.values()].slice(0, limit)) {
        let panel = byPanel.get(first.panelId);
        if (!panel) byPanel.set(first.panelId, (panel = { blocks: [], types: [] }));
        if (first.schema.kind === "type") panel.types.push(bare(first).slice("type.".length));
        else panel.blocks.push(`  ${line(first, of, names)}`);
    }
    const out: string[] = reach.computer.isThis ? [] : [`On ${reach.computer.name}:`];
    for (const [panelId, panel] of byPanel) {
        out.push(panelId, ...panel.blocks);
        if (panel.types.length) out.push(`  types: ${panel.types.join(", ")}`);
    }
    if (groups.size > limit) out.push(`${groups.size - limit} more: narrow the search, or name a panel.`);
    if (projects.length) out.push(`Projects, each with its own blocks: ${projects.map((p) => `${p.id} "${p.name}"`).join(", ")}.`);
    out.push('A block\'s id is "panel:entry", a type\'s "panel:type". See blocks in full with search_blocks `block`, several at once, before their first run.');
    return out.join("\n");
}

function line(b: BlockInfo, projects: string[], names: Map<string, string>): string {
    const s = b.schema;
    const entry = projects.length > 1 ? `{project}/${bare(b)}` : b.entry;
    const inputs = s.kind === "type" ? "" : Object.entries(s.inputs ?? {}).map(([k, p]) => `${k}${p.optional || p.default !== undefined ? "?" : ""}`).join(", ");
    const gives = s.kind === "command" ? s.output : s.kind === "value" ? s.type : undefined;
    const description = s.description ? `: ${cut(s.description, LINE_DESCRIPTION)}` : "";
    const where = projects.length > 1 ? ` [projects: ${projects.slice(0, 8).map((p) => `${p} "${names.get(`${b.panelId}:${p}`) ?? p}"`).join(", ")}${projects.length > 8 ? ", …" : ""}]` : "";
    // its own panel's types without the panel, as the line is under it
    return `${entry} — ${s.name}${description}${inputs ? ` (${inputs})` : ""}${gives ? ` → ${gives.split(`${b.panelId}:`).join("")}` : ""}${s.kind === "command" && s.dangerous ? " DANGEROUS" : ""}${where}`;
}

/** One block or type in full; what a block gives, when it's a type, with its fields. */
function describe({ reach, info: b, listed }: Found): string {
    const s = b.schema;
    const out = [`${idOf(b)} — ${s.name} (${s.kind}${reach.computer.isThis ? "" : ` on ${reach.computer.name}`})`];
    if (s.description) out.push(s.description);
    if (s.kind === "type") {
        out.push(`Values are ${s.base}.${s.dynamicChoices ? " block_choices lists them." : ""}`, ...fieldLines(b));
        return out.join("\n");
    }
    const inputs = Object.entries(s.inputs ?? {});
    if (inputs.length) out.push("Inputs:", ...inputs.map(([k, p]) => `  ${k}${p.optional ? "?" : ""}: ${inputLine(p, listed)}`));
    if (s.kind === "command") {
        if (s.output) out.push(`Gives: ${s.output}${s.outputOptional ? " or nothing" : ""}.`);
        if (s.dangerous) out.push("Dangerous: it can't be taken back. Only run_dangerous_block runs it, and only when the user asked for exactly this.");
        else out.push("Run it with run_block.");
    } else if (s.kind === "value") out.push(`Reads as ${s.type}${s.optional ? " or nothing" : ""}, with read_block.`);
    else out.push("An event: flows start from it in the Blocks panel. It can't be run.");
    const gives = s.kind === "command" ? s.output : s.kind === "value" ? s.type : undefined;
    const type = gives ? customType(gives) : null;
    const given = type ? listed.find((t) => idOf(t) === type && t.schema.kind === "type") : undefined;
    if (given) out.push(...fieldLines(given));
    return out.join("\n");
}

function fieldLines(type: BlockInfo): string[] {
    const fields = Object.entries((type.schema.kind === "type" && type.schema.fields) || {});
    if (!fields.length) return [];
    return [`${idOf(type)}'s fields (block_field):`, ...fields.map(([k, f]) => `  ${k}: ${f.type}${f.optional ? " or nothing" : ""}${f.perProject ? ", read in a project" : ""}${f.description ? ` — ${f.description}` : ` — ${f.name}`}`)];
}

function inputLine(p: BlockInputSchema, listed: BlockInfo[]): string {
    const facts = [p.type];
    if (p.name) facts.push(`"${p.name}"`);
    if (p.default !== undefined) facts.push(`default ${JSON.stringify(p.default)}`);
    if (p.choices?.length) facts.push(`one of ${p.choices.slice(0, 12).map((c) => JSON.stringify(c.value)).join(", ")}${p.choices.length > 12 ? ", …" : ""}`);
    // a panel's type says what its values are; only one that lists them has choices
    const custom = customType(p.type);
    const type = custom ? listed.find((t) => idOf(t) === custom && t.schema.kind === "type") : undefined;
    const listsValues = type?.schema.kind === "type" && type.schema.dynamicChoices === true;
    if (type?.schema.kind === "type" && !listsValues) facts.push(`${type.schema.base}${type.schema.description ? `: ${type.schema.description}` : ""}`);
    if (p.dynamicChoices || listsValues) facts.push(p.anyValue ? "suggestions from block_choices, any value fits" : "choose with block_choices");
    if (p.min !== undefined) facts.push(`min ${p.min}`);
    if (p.max !== undefined) facts.push(`max ${p.max}`);
    if (p.integer) facts.push("whole number");
    if (p.maxLength !== undefined) facts.push(`at most ${p.maxLength} characters`);
    if (p.type === "secret") facts.push("give its text; it's kept as a secret");
    if (p.type === "file" || p.type === "image") facts.push("a file a block gave, as it gave it");
    return facts.join(", ") + (p.description ? ` — ${p.description}` : "");
}

/** The custom type an input of this type takes values of, list or not. */
function customType(ref: string): string | null {
    let t: ParsedType;
    try {
        t = parseTypeRef(ref);
    } catch {
        return null; // quiet: the registry qualified it; one that doesn't parse has no list of choices
    }
    while (t.kind === "list") t = t.item;
    return t.kind === "custom" && t.panelId ? `${t.panelId}:${t.id}` : null;
}

function choiceList(list: BlockChoice[], anyValue = false): ToolAnswer {
    if (!list.length) return { text: "There are none right now." };
    const shown = list.slice(0, MAX_CHOICES).map((c) => (String(c.value) === c.label ? JSON.stringify(c.value) : `${JSON.stringify(c.value)} ${c.label}`));
    if (list.length > MAX_CHOICES) shown.push(`${list.length - MAX_CHOICES} more aren't shown.`);
    if (anyValue) shown.push("These are suggestions: any value fits.");
    return { text: shown.join("\n") };
}

// ─── Running ────────────────────────────────────────────────────────────────

function inputsOf(args: Args): Record<string, unknown> {
    const inputs = args.inputs ?? {};
    if (typeof inputs !== "object" || inputs === null || Array.isArray(inputs)) throw new Error("inputs is an object of values by input key.");
    if (JSON.stringify(inputs).length > MAX_INPUT_CHARS) throw new Error(`inputs are limited to ${MAX_INPUT_CHARS / 1024} KB.`);
    return inputs as Record<string, unknown>;
}

/** A secret input given as text is kept as a secret on the block's computer for the run; `kept` collects them to let go of after. */
async function withSecrets(reach: Reach, inputs: Record<string, unknown>, defs: Record<string, BlockInputSchema> | undefined, kept: BlockSecret[]): Promise<Record<string, unknown>> {
    const given = { ...inputs };
    for (const [key, def] of Object.entries(defs ?? {})) {
        const value = given[key];
        if (def.type !== "secret" || typeof value !== "string" || !value) continue;
        const secret = await reach.keepSecret(value);
        kept.push(secret);
        given[key] = secret;
    }
    return given;
}

/** A secret a block gave is never shown; a file shows as its handle, which carries no bytes. */
const shown = (_key: string, value: unknown) => (isBlockSecret(value) ? SECRET_MASK : value);

function present(answer: unknown, nothing: string): ToolAnswer {
    const out =
        answer === undefined || answer === null
            ? nothing
            : Array.isArray(answer) && !answer.length
              ? "An empty list."
            : typeof answer === "string"
              ? answer
              : isBlockSecret(answer)
                ? `${SECRET_MASK} (a secret: it's never shown)`
                : JSON.stringify(answer, shown);
    const files = isBlockFile(answer) ? "\nA file: pass it as it is to a block's file input." : "";
    return { text: (out.length > MAX_ANSWER_CHARS ? `${out.slice(0, MAX_ANSWER_CHARS)}\n… ${out.length - MAX_ANSWER_CHARS} more characters cut.` : out) + files };
}

const fault = (message: string): ToolAnswer => ({ text: message, isError: true });
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const cut = (s: string, n: number) => {
    const one = s.replace(/\s+/g, " ");
    return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};
