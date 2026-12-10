// Actions API v2: what a panel registers for the Blocks panel, and the one
// validator for it. Pure, so the SDK, the Blocks panel and tests share it.
//
// Four kinds of block, all drawn from definitions:
//   - event: a hat block. Fires with a payload; each payload value is a
//     typed reporter inside the flow it starts.
//   - command: a statement block that does something, and may give back a
//     typed value. What it gives back is in the block's gear: reporters for
//     the value and each of its type's fields, bound to that one block.
//   - value: a reporter for live state the panel keeps (player count). It
//     only reads. One that says when it changes also offers "when it changes".
//   - type: what a value is. A type's fields become properties: one
//     "[field] of [value]" reporter, read off the value itself or looked up
//     by the panel.
//
// Values travel as JSON. A type names its base (text, number, boolean or
// object), and a value of the type is that JSON.

/**
 * The types every panel shares. A timestamp and a duration are milliseconds;
 * a file and an image are a BlockFile, an image's of an image/* type; a
 * secret is a BlockSecret.
 */
export const CORE_TYPES = ["text", "number", "boolean", "timestamp", "duration", "color", "url", "file", "image", "secret", "any"] as const;
export type CoreType = (typeof CORE_TYPES)[number];

/**
 * Paperboard's own blocks: each computer's daemon offers them (its panels,
 * its usage, its other computers), with no panel behind them.
 */
export const CORE_BLOCKS_PANEL = "dev.paperboard.self";

// ─── Files ──────────────────────────────────────────────────────────────────

/**
 * A file or an image, as a block takes and gives one: a handle to bytes the
 * daemon of the computer that made it keeps, never the bytes. Make one with
 * blockFile and read one with blockFileStream, writeBlockFile or
 * blockFileBytes.
 */
export interface BlockFile {
    /** its file name, as "world.zip" */
    name: string;
    /** its media type, as "application/zip" or "image/png" */
    type: string;
    /** how many bytes it holds */
    size: number;
    /** what its daemon keeps it by */
    ref: string;
    /** the computer whose daemon keeps it, by the id every paired computer knows it by */
    computer: string;
}

/** Where a daemon takes and gives block files, over HTTP. */
export const BLOCK_FILES_PATH = "/block-files";
/** How many files one release names. */
export const MAX_BLOCK_FILE_RELEASE = 1024;

/** What a daemon keeps a block's file by: 128 random bits, so one is never guessed. */
export const BLOCK_FILE_REF = /^[0-9a-f]{32}$/;
const BLOCK_FILE_KEYS = ["computer", "name", "ref", "size", "type"].join();
const MEDIA_TYPE = /^[\w.+-]+\/[\w.+-]+$/;

const MEDIA_TYPES: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml", ico: "image/x-icon", bmp: "image/bmp",
    txt: "text/plain", md: "text/markdown", csv: "text/csv", html: "text/html", json: "application/json", xml: "application/xml", yml: "application/yaml", yaml: "application/yaml",
    zip: "application/zip", jar: "application/java-archive", gz: "application/gzip", tar: "application/x-tar", "7z": "application/x-7z-compressed", pdf: "application/pdf",
    mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav", mp4: "video/mp4", webm: "video/webm",
};

/** A file's media type by its name's extension, for blockFile: application/octet-stream when it isn't a known one. */
export function mediaTypeOf(name: string): string {
    const dot = name.lastIndexOf(".");
    return (dot === -1 ? undefined : MEDIA_TYPES[name.slice(dot + 1).toLowerCase()]) ?? "application/octet-stream";
}

/** Whether a media type is written as one, "image/png". */
export function isMediaType(type: unknown): type is string {
    return typeof type === "string" && type.length <= 255 && MEDIA_TYPE.test(type);
}

/** Whether a value is a file, as a block gives one. */
export function isBlockFile(value: unknown): value is BlockFile {
    return coreProblem("file", value) === null;
}

/** Every file in a value, however deep in its lists and objects; a value is walked at most this deep, as JSON nests. */
export function blockFilesIn(value: unknown, depth = 0): BlockFile[] {
    if (depth > 64 || !value || typeof value !== "object") return [];
    if (isBlockFile(value)) return [value];
    return (Array.isArray(value) ? value : Object.values(value)).flatMap((v) => blockFilesIn(v, depth + 1));
}

function fileProblem(value: unknown, image: boolean): string | null {
    const kind = image ? "an image" : "a file";
    if (!value || typeof value !== "object" || Array.isArray(value)) return `expected ${kind}, got ${describeValue(value)}`;
    const { name, type, size, ref, computer } = value as Record<string, unknown>;
    if (typeof name !== "string" || !name.trim() || name.length > 255) return `expected ${kind} with a name`;
    if (!isMediaType(type)) return `expected ${kind} with a media type as image/png, got ${describeValue(type)}`;
    if (image && !type.startsWith("image/")) return `expected an image, got ${name}, which is ${type}`;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return `expected ${kind} with its size`;
    if (typeof ref !== "string" || !BLOCK_FILE_REF.test(ref) || typeof computer !== "string" || !computer || computer.length > 128) return `expected ${kind} a block gave, got one made by hand`;
    if (Object.keys(value).sort().join() !== BLOCK_FILE_KEYS) return `expected ${kind} as a block gives one, got one with other fields`;
    return null;
}

// ─── Secrets ────────────────────────────────────────────────────────────────

/**
 * A secret (a key, a token, a password), as a block takes and gives one: a
 * handle to text the daemon of the computer that made it keeps, never the
 * text. Make one with blockSecret and read one with readBlockSecret. An
 * input typed "secret" also takes the text itself, as an agent or a script
 * gives it; a block only ever gives a handle.
 */
export interface BlockSecret {
    /** what its daemon keeps it by */
    secret: string;
    /** the computer whose daemon keeps it, by the id every paired computer knows it by */
    computer: string;
}

/** How a secret shows, wherever a value is shown. */
export const SECRET_MASK = "•••••";
/** How many secrets one release names. */
export const MAX_BLOCK_SECRET_RELEASE = 1024;
const BLOCK_SECRET_KEYS = ["computer", "secret"].join();

/** Whether a value is a secret, as a block gives one. */
export function isBlockSecret(value: unknown): value is BlockSecret {
    return coreProblem("secret", value) === null;
}

/** Every secret in a value, however deep in its lists and objects. */
export function blockSecretsIn(value: unknown, depth = 0): BlockSecret[] {
    if (depth > 64 || !value || typeof value !== "object") return [];
    if (isBlockSecret(value)) return [value];
    return (Array.isArray(value) ? value : Object.values(value)).flatMap((v) => blockSecretsIn(v, depth + 1));
}

function secretProblem(value: unknown): string | null {
    // never the text it got: that may be the secret itself
    if (typeof value === "string") return "expected a secret a block gave, got text";
    if (!value || typeof value !== "object" || Array.isArray(value)) return `expected a secret, got ${describeValue(value)}`;
    const { secret, computer } = value as Record<string, unknown>;
    if (typeof secret !== "string" || !BLOCK_FILE_REF.test(secret) || typeof computer !== "string" || !computer || computer.length > 128) return "expected a secret a block gave, got one made by hand";
    if (Object.keys(value).sort().join() !== BLOCK_SECRET_KEYS) return "expected a secret as a block gives one, got one with other fields";
    return null;
}

/** What a custom type's values are on the wire. */
export type TypeBase = "text" | "number" | "boolean" | "object";

/**
 * A type reference: a core type ("text"), a type this panel defines
 * ("player"), another panel's type ("dev.paperboard.botcreator:channel"),
 * or a list of any of these ("list<player>").
 */
export type TypeRef = string;

export type ParsedType =
    | { kind: "core"; name: CoreType }
    | { kind: "custom"; panelId: string | null; id: string }
    | { kind: "list"; item: ParsedType };

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PANEL_ID = /^[a-z0-9][a-z0-9.-]{0,127}$/;
const MAX_LIST_DEPTH = 4;
const MAX_NAME = 64;
const MAX_DESCRIPTION = 512;
const MAX_TEXT = 160;
const MAX_INPUTS = 16;
const MAX_FIELDS = 32;
const MAX_CHOICES = 256;

export function parseTypeRef(ref: unknown, depth = 0): ParsedType {
    if (typeof ref !== "string" || !ref) throw new Error(`a type must be named, got ${JSON.stringify(ref)}`);
    const list = /^list<(.+)>$/.exec(ref);
    if (list) {
        if (depth >= MAX_LIST_DEPTH) throw new Error(`"${ref}" nests lists deeper than ${MAX_LIST_DEPTH}`);
        return { kind: "list", item: parseTypeRef(list[1], depth + 1) };
    }
    if ((CORE_TYPES as readonly string[]).includes(ref)) return { kind: "core", name: ref as CoreType };
    const colon = ref.indexOf(":");
    if (colon === -1) {
        if (!ID.test(ref)) throw new Error(`"${ref}" is not a type: use a core type (${CORE_TYPES.join(", ")}), a type id, "panel:type" or "list<type>"`);
        return { kind: "custom", panelId: null, id: ref };
    }
    const panelId = ref.slice(0, colon);
    const id = ref.slice(colon + 1);
    if (!PANEL_ID.test(panelId) || !ID.test(id)) throw new Error(`"${ref}" is not a type: another panel's type is "panel.id:type"`);
    return { kind: "custom", panelId, id };
}

/** The reference with every custom type named by its panel, as the registry stores it. */
export function qualifyTypeRef(ref: TypeRef, panelId: string): TypeRef {
    const write = (t: ParsedType): string =>
        t.kind === "list" ? `list<${write(t.item)}>` : t.kind === "core" ? t.name : `${t.panelId ?? panelId}:${t.id}`;
    return write(parseTypeRef(ref));
}

// ─── Definitions ────────────────────────────────────────────────────────────

/** What a block call knows about where it runs. */
export interface BlockContext {
    panelId: string;
    /** the project the block belongs to; absent on the panel's own blocks */
    project?: string;
}

/** What a command's run and a value's read have: where they run, and a way to say how far they are. */
export interface BlockRunContext extends BlockContext {
    /**
     * How far the block has come, from 0 to 1. The Blocks canvas fills the
     * running block that far, so work that takes a while (a download, a
     * backup) shows it moving; a block that never says shows no fill. Say it
     * as often as it changes: what reaches the canvas is at most ten a second.
     * Throws for anything that isn't a number from 0 to 1.
     */
    progress(done: number): void;
    /**
     * Aborted once nobody waits for the answer: the caller gave up (a flow
     * was stopped, a wait ran out) or went away. Work that takes a while can
     * stop there; what it answers after is dropped.
     */
    signal: AbortSignal;
}

export interface BlockChoice {
    label: string;
    value: string | number | boolean;
}

/**
 * Choices the panel works out when they're asked for: the worlds a server
 * has now. `inputs` are the block's other inputs as far as they're known,
 * so one dropdown can follow another (the versions of the software picked
 * beside it): the ones set in the editor while it's open, all of them when
 * the block runs. Any may be missing.
 */
export type BlockChoicesFunction = (ctx: BlockContext, inputs: Record<string, unknown>) => BlockChoice[] | Promise<BlockChoice[]>;

/** A type's values, as its panel lists them. */
export type BlockTypeChoicesFunction = (ctx: BlockContext) => BlockChoice[] | Promise<BlockChoice[]>;

export interface BlockInputDefinition {
    type: TypeRef;
    /** what the input is called where the block's text can't show it */
    name: string;
    description?: string;
    /** the block runs without it; the run sees it absent */
    optional?: boolean;
    /**
     * A dropdown of these instead of a socket. A function is asked each
     * time the dropdown opens and each time the block runs, so the list
     * follows what the panel has now.
     */
    choices?: BlockChoice[] | BlockChoicesFunction;
    /**
     * The choices are suggestions: the input takes any value of its type,
     * not only one of them (a map that's installed, or any other by name).
     */
    anyValue?: boolean;
    /**
     * The block's other inputs a choices function lists by (a version follows
     * the software picked beside it). Changing one in the editor moves a
     * picked value the new choices don't hold; any other edit leaves it.
     */
    follows?: string[];
    /** what the input holds until someone changes it, and what it is when left out */
    default?: string | number | boolean;
    /** limits a number (min, max, integer) or text (maxLength) */
    min?: number;
    max?: number;
    integer?: boolean;
    maxLength?: number;
}

export interface BlockFieldDefinition<V = any> {
    type: TypeRef;
    name: string;
    description?: string;
    /** a value may not have it (a member without a nickname); it reads as nothing */
    optional?: boolean;
    /**
     * Resolve needs to know which project asks (is this player online on
     * this server?): the field is offered in each project's section, and
     * resolve's context names the project.
     */
    perProject?: boolean;
    /**
     * Looks the field up. Without it the field is read off the value
     * itself (an object value's own key), which costs nothing.
     */
    resolve?: (value: V, ctx: BlockContext) => unknown | Promise<unknown>;
}

export interface BlockTypeDefinition<V = any> {
    id: string;
    /** what a value of the type is called ("Player") */
    name: string;
    description?: string;
    /** a Material Symbols name */
    icon?: string;
    base: TypeBase;
    /** the toolbox section its properties sit in; "Properties" when left out */
    category?: string;
    fields?: Record<string, BlockFieldDefinition<V>>;
    /**
     * The values of the type there are now (the servers, a server's online
     * players), so an input of the type starts as a dropdown of them; a
     * block can still be put in its place. Asked in a project when the
     * input's block is in one of this panel's projects.
     */
    choices?: BlockTypeChoicesFunction;
}

/** A toolbox section a panel's blocks name in `category`, with the symbol its heading shows. */
export interface BlockCategoryDefinition {
    name: string;
    /** a Material Symbols name */
    icon: string;
}

/** A block's inputs, by key. */
export type BlockDefinitionBaseInputs = Record<string, BlockInputDefinition>;

interface BlockDefinitionBase {
    id: string;
    name: string;
    description?: string;
    /** the toolbox section the block sits in */
    category?: string;
    /** a Material Symbols name */
    icon?: string;
    /**
     * What the block says, with each input in braces where its socket sits:
     * "Kick {player} because {reason}". Defaults to the name, with any
     * inputs after it.
     */
    text?: string;
    inputs?: Record<string, BlockInputDefinition>;
    /**
     * The panel's own: its page calls it by name (blocksApi.run, read and
     * onEvent), but it is never listed, so no flow, toolbox or agent sees
     * it, and the daemon refuses it to every other panel.
     */
    internal?: boolean;
}

export interface BlockCommandDefinition<I = any, O = any> extends BlockDefinitionBase {
    /** the type of what it returns; absent when it returns nothing */
    output?: TypeRef;
    /**
     * What it gives back is called, as its gear shows it ("Answer"). Needed
     * for a core type or a list; a custom type is called by its own name.
     */
    outputName?: string;
    /**
     * It may give back nothing (null or undefined): the modpack a server
     * without one has. It reads as nothing, and "has a value" tells it apart.
     */
    outputOptional?: boolean;
    /**
     * It removes or stops something that isn't easily brought back (a
     * panel, a file): whoever runs it for someone (an agent, an MCP client)
     * can ask them first, and its tooltip in Blocks says so.
     */
    dangerous?: boolean;
    run: (inputs: I, ctx: BlockRunContext) => O | Promise<O>;
}

export interface BlockValueDefinition<I = any, O = any> extends BlockDefinitionBase {
    type: TypeRef;
    /**
     * The panel says when the value changes (the handle's `changed`), so
     * the Blocks panel offers "when it changes". Leave it off for a value
     * that never says so.
     */
    changes?: boolean;
    /**
     * It may be nothing (null or undefined): the world of a server that has
     * none yet. It reads as nothing, and "has a value" tells it apart.
     */
    optional?: boolean;
    read: (inputs: I, ctx: BlockRunContext) => O | Promise<O>;
}

export interface BlockEventValueDefinition {
    type: TypeRef;
    name: string;
    description?: string;
    /** a firing may leave it out (the channel someone left, when they only joined); it reads as nothing */
    optional?: boolean;
}

export interface BlockEventDefinition extends BlockDefinitionBase {
    /** the payload it fires with: each key a typed value inside the flow */
    values?: Record<string, BlockEventValueDefinition>;
    /**
     * Inputs that narrow which firings start the flow: the flow runs only
     * when payload[value] equals the input's literal. Unset means any.
     */
    filters?: Record<string, string>;
}

/** What a template starts an input as: a value the input takes. */
export type BlockTemplateValue = string | number | boolean;

/** One step of a template's flow. */
export type BlockTemplateStep =
    /** one of the panel's commands, with what its inputs start as */
    | { command: string; inputs?: Record<string, BlockTemplateValue> }
    /** a line in the project's Console: "{key}" is a value the event fires, "{project}" the project's name */
    | { log: string };

/**
 * A flow a new Blocks project can start with, made of the panel's own
 * blocks. The Blocks panel offers it in New project while it can be made.
 */
export interface BlockTemplateDefinition {
    id: string;
    /** what New project calls it ("Restart a game server every night") */
    name: string;
    description: string;
    /** a Material Symbols name */
    icon: string;
    /** what starts the flow: one of the panel's events, or a time each day ("04:00") */
    when: { event: string; inputs?: Record<string, BlockTemplateValue> } | { everyDay: string };
    /** what it does, one step under another */
    steps: BlockTemplateStep[];
    /**
     * A type of the panel the template needs a value of ("server"). It is
     * offered once the type lists one, and each required input of the type
     * it leaves out starts as the first.
     */
    needs?: string;
    /** one flow for each of the panel's projects, with the project's event and commands */
    eachProject?: boolean;
}

export type BlockKind = "type" | "command" | "value" | "event" | "template";

// ─── What reaches the registry ──────────────────────────────────────────────

/** An input as the registry lists it: choices worked out by a function are asked for when needed. */
export type BlockInputSchema = Omit<BlockInputDefinition, "choices"> & { choices?: BlockChoice[]; dynamicChoices?: true };

type WithInputSchemas<T> = Omit<T, "inputs"> & {
    inputs?: Record<string, BlockInputSchema>;
    /** the symbol of the block's category, when its panel declared that category */
    categoryIcon?: string;
};

/** A definition as the registry lists it: code removed, every type qualified. */
export type BlockSchema =
    | ({ kind: "type" } & Omit<BlockTypeDefinition, "fields" | "choices"> & {
          fields?: Record<string, Omit<BlockFieldDefinition, "resolve"> & { resolved?: true }>;
          /** the panel lists the type's values (blocksApi.typeChoices) */
          dynamicChoices?: true;
          /** the symbol of the type's category, when its panel declared that category */
          categoryIcon?: string;
      })
    | ({ kind: "command" } & WithInputSchemas<Omit<BlockCommandDefinition, "run">>)
    | ({ kind: "value" } & WithInputSchemas<Omit<BlockValueDefinition, "read">>)
    | ({ kind: "event" } & WithInputSchemas<BlockEventDefinition>);

/** A template as the registry keeps it: its definition, which is data already. */
export type BlockTemplateSchema = { kind: "template" } & BlockTemplateDefinition;

/** The registry entry a definition is registered under. */
export function blockEntry(kind: BlockKind, id: string, project?: string): string {
    return project ? `${project}/${kind}.${id}` : `${kind}.${id}`;
}

// ─── Validation ─────────────────────────────────────────────────────────────

const describe = (kind: BlockKind, id: unknown) => `${kind[0]!.toUpperCase()}${kind.slice(1)} "${String(id)}"`;

/**
 * What is wrong with a list of dropdown choices, or null: each a label and a
 * text, number or true/false value, no value offered twice. One rule for
 * the choices a definition declares and the ones its function lists.
 */
export function choicesProblem(choices: unknown): string | null {
    if (!Array.isArray(choices)) return "choices must be a list";
    const seen = new Set<unknown>();
    for (const choice of choices) {
        if (typeof choice?.label !== "string" || !choice.label.trim() || !["string", "number", "boolean"].includes(typeof choice.value)) {
            return "offers a choice that isn't a label and a text, number or true/false value";
        }
        if (seen.has(choice.value)) return `offers the value ${JSON.stringify(choice.value)} twice`;
        seen.add(choice.value);
    }
    return null;
}

function assertLabel(value: unknown, what: string, max = MAX_NAME): void {
    if (typeof value !== "string" || !value.trim()) throw new Error(`${what} needs a name`);
    if (value.length > max) throw new Error(`${what} is longer than ${max} characters`);
}

function assertOptionalText(value: unknown, what: string, max: number): void {
    if (value === undefined) return;
    if (typeof value !== "string") throw new Error(`${what} must be text`);
    if (value.length > max) throw new Error(`${what} is longer than ${max} characters`);
}

function assertType(ref: unknown, what: string, known: (t: ParsedType) => string | null): void {
    let parsed: ParsedType;
    try {
        parsed = parseTypeRef(ref);
    } catch (err) {
        throw new Error(`${what}: ${(err as Error).message}`);
    }
    const walk = (t: ParsedType): void => {
        if (t.kind === "list") return walk(t.item);
        const problem = known(t);
        if (problem) throw new Error(`${what}: ${problem}`);
    };
    walk(parsed);
}

function assertInputs(def: BlockDefinitionBase, label: string, known: (t: ParsedType) => string | null, lookup: TypeLookup, panelId: string): void {
    const inputs = def.inputs ?? {};
    const keys = Object.keys(inputs);
    if (keys.length > MAX_INPUTS) throw new Error(`${label} has more than ${MAX_INPUTS} inputs`);
    for (const key of keys) {
        const input = inputs[key]!;
        const what = `${label} input "${key}"`;
        if (!ID.test(key)) throw new Error(`${what} must be named with lowercase letters, digits and dashes`);
        assertLabel(input.name, what);
        assertOptionalText(input.description, `${what} description`, MAX_DESCRIPTION);
        assertType(input.type, what, known);
        const parsed = parseTypeRef(input.type);
        for (const limit of ["min", "max"] as const) {
            const v = input[limit];
            if (v !== undefined && !Number.isFinite(v)) throw new Error(`${what} declares a ${limit} that is not a number`);
        }
        if (input.min !== undefined && input.max !== undefined && input.min > input.max) throw new Error(`${what} declares a min above its max`);
        if (input.maxLength !== undefined && !(Number.isInteger(input.maxLength) && input.maxLength >= 0)) {
            throw new Error(`${what} declares a maxLength that is not a whole number`);
        }
        const numeric = input.min !== undefined || input.max !== undefined || input.integer;
        if (numeric && !(parsed.kind === "core" && ["number", "timestamp", "duration"].includes(parsed.name))) {
            throw new Error(`${what} limits a number, but takes ${input.type}`);
        }
        if (typeof input.choices === "function") {
            // asked for when needed; checked then
        } else if (input.choices !== undefined) {
            const problem = choicesProblem(input.choices);
            if (problem) throw new Error(`${what} ${problem}`);
            // a declared list travels in the registration: bounded, named like the rest of it
            if (input.choices.length === 0) throw new Error(`${what} declares choices, but none`);
            if (input.choices.length > MAX_CHOICES) throw new Error(`${what} has more than ${MAX_CHOICES} choices`);
            for (const choice of input.choices) assertLabel(choice.label, `${what} choice`);
        }
        if (input.anyValue !== undefined && typeof input.anyValue !== "boolean") throw new Error(`${what} anyValue must be true or false`);
        if (input.anyValue && input.choices === undefined) throw new Error(`${what} takes any value, which only means something beside choices`);
        if (input.follows !== undefined) {
            if (typeof input.choices !== "function") throw new Error(`${what} follows other inputs, which only means something beside a choices function`);
            if (!Array.isArray(input.follows) || input.follows.length === 0) throw new Error(`${what} follows must name at least one other input`);
            for (const other of input.follows) {
                if (other === key || !keys.includes(other)) throw new Error(`${what} follows "${String(other)}", which isn't another of its block's inputs`);
            }
        }
        if (input.default !== undefined) {
            if (!["string", "number", "boolean"].includes(typeof input.default)) throw new Error(`${what} default must be text, a number or true/false`);
            const { choices, ...rest } = input;
            const problem = inputProblem({ ...rest, type: qualifyTypeRef(input.type, panelId), ...(Array.isArray(choices) ? { choices } : {}) }, input.default, lookup);
            if (problem) throw new Error(`${what} default: ${problem}`);
        }
    }
    if (def.text !== undefined) {
        assertLabel(def.text, `${label} text`, MAX_TEXT);
        const named = [...def.text.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]!);
        for (const name of named) {
            if (!(name in inputs)) throw new Error(`${label} text names {${name}}, which is not one of its inputs`);
        }
        for (const key of keys) {
            const count = named.filter((n) => n === key).length;
            if (count !== 1) throw new Error(`${label} text must show {${key}} once, not ${count} times`);
        }
    }
}

function assertBase(def: BlockDefinitionBase, kind: BlockKind): string {
    if (!def || typeof def !== "object") throw new Error(`A ${kind} definition must be an object`);
    const label = describe(kind, def.id);
    if (typeof def.id !== "string" || !ID.test(def.id)) throw new Error(`${label} needs an id of lowercase letters, digits and dashes, at most 64`);
    assertLabel(def.name, label);
    assertOptionalText(def.description, `${label} description`, MAX_DESCRIPTION);
    assertOptionalText(def.category, `${label} category`, MAX_NAME);
    assertOptionalText(def.icon, `${label} icon`, MAX_NAME);
    if (def.internal !== undefined && typeof def.internal !== "boolean") throw new Error(`${label} internal must be true or false`);
    return label;
}

/**
 * Checks a panel's definitions as one set: ids are unique per kind, and
 * every custom type a definition names is one of `types` or another
 * panel's ("panel:type"). Throws a message the panel's author can act on.
 */
export function validateBlockDefinitions(set: {
    categories?: BlockCategoryDefinition[];
    types?: BlockTypeDefinition[];
    commands?: BlockCommandDefinition[];
    values?: BlockValueDefinition[];
    events?: BlockEventDefinition[];
    templates?: BlockTemplateDefinition[];
}, panelId: string, availableTypes: ReadonlySet<string> = new Set()): void {
    const own = new Set<string>(availableTypes);
    for (const type of set.types ?? []) own.add(type?.id);
    const known = (t: ParsedType): string | null => {
        if (t.kind !== "custom") return null;
        if (t.panelId !== null && t.panelId !== panelId) return null;
        return own.has(t.id) ? null : `the type "${t.id}" is not defined by this panel`;
    };
    // a default is checked against the types this set defines; others are checked when they run
    const defined = new Map((set.types ?? []).map((t) => [`${panelId}:${t?.id}`, t]));
    const lookup: TypeLookup = (qualified) => {
        const type = defined.get(qualified);
        return type ? { base: type.base } : null;
    };
    const assertInputsOf = (def: BlockDefinitionBase, label: string) => {
        assertInputs(def, label, known, lookup, panelId);
    };
    const unique = (kind: BlockKind, defs: { id: string }[]) => {
        const seen = new Set<string>();
        for (const def of defs) {
            if (seen.has(def.id)) throw new Error(`${describe(kind, def.id)} is defined twice`);
            seen.add(def.id);
        }
    };

    for (const type of set.types ?? []) {
        const label = assertBase(type as unknown as BlockDefinitionBase, "type");
        if (!["text", "number", "boolean", "object"].includes(type.base)) throw new Error(`${label} needs a base of text, number, boolean or object`);
        if (type.choices !== undefined && typeof type.choices !== "function") throw new Error(`${label} choices must be a function that lists the values there are now`);
        const fields = Object.entries(type.fields ?? {});
        if (fields.length > MAX_FIELDS) throw new Error(`${label} has more than ${MAX_FIELDS} fields`);
        for (const [key, field] of fields) {
            const what = `${label} field "${key}"`;
            if (!ID.test(key)) throw new Error(`${what} must be named with lowercase letters, digits and dashes`);
            assertLabel(field.name, what);
            assertOptionalText(field.description, `${what} description`, MAX_DESCRIPTION);
            assertType(field.type, what, known);
            if (field.resolve !== undefined && typeof field.resolve !== "function") throw new Error(`${what} resolve must be a function`);
            if (field.perProject && !field.resolve) throw new Error(`${what} is per project, so it needs resolve to look it up in the project`);
            if (!field.resolve && type.base !== "object") throw new Error(`${what} has nothing to read: a ${type.base} value has no keys, so the field needs resolve`);
        }
    }
    for (const command of set.commands ?? []) {
        const label = assertBase(command, "command");
        assertInputsOf(command, label);
        if (command.output !== undefined) {
            assertType(command.output, `${label} output`, known);
            if (command.outputName !== undefined) assertLabel(command.outputName, `${label} output`);
            else if (parseTypeRef(command.output).kind !== "custom") throw new Error(`${label} gives back ${command.output}, so it needs an outputName that says what that is`);
        } else if (command.outputName !== undefined) throw new Error(`${label} has an outputName but no output`);
        if (command.outputOptional !== undefined && typeof command.outputOptional !== "boolean") throw new Error(`${label} outputOptional must be true or false`);
        if (command.outputOptional && command.output === undefined) throw new Error(`${label} has outputOptional but no output`);
        if (command.dangerous !== undefined && typeof command.dangerous !== "boolean") throw new Error(`${label} dangerous must be true or false`);
        if (typeof command.run !== "function") throw new Error(`${label} needs run`);
    }
    for (const value of set.values ?? []) {
        const label = assertBase(value, "value");
        assertInputsOf(value, label);
        assertType(value.type, `${label} type`, known);
        if (typeof value.read !== "function") throw new Error(`${label} needs read`);
        if (value.changes !== undefined && typeof value.changes !== "boolean") throw new Error(`${label} changes must be true or false`);
        if (value.optional !== undefined && typeof value.optional !== "boolean") throw new Error(`${label} optional must be true or false`);
    }
    // a type of this set holds a file or a secret when a field of it does; another panel's is checked when its event fires
    const holdsHandle = (ref: TypeRef, seen = new Set<string>()): boolean => {
        const walk = (t: ParsedType): boolean => {
            if (t.kind === "list") return walk(t.item);
            if (t.kind === "core") return t.name === "file" || t.name === "image" || t.name === "secret";
            const qualified = `${t.panelId ?? panelId}:${t.id}`;
            const type = defined.get(qualified);
            if (!type || seen.has(qualified)) return false;
            seen.add(qualified);
            return Object.values(type.fields ?? {}).some((field) => holdsHandle(field.type, seen));
        };
        return walk(parseTypeRef(ref));
    };
    for (const event of set.events ?? []) {
        const label = assertBase(event, "event");
        assertInputsOf(event, label);
        const values = event.values ?? {};
        if (Object.keys(values).length > MAX_FIELDS) throw new Error(`${label} fires more than ${MAX_FIELDS} values`);
        for (const [key, v] of Object.entries(values)) {
            const what = `${label} value "${key}"`;
            if (!ID.test(key)) throw new Error(`${what} must be named with lowercase letters, digits and dashes`);
            assertLabel(v.name, what);
            assertOptionalText(v.description, `${what} description`, MAX_DESCRIPTION);
            assertType(v.type, what, known);
            // a file or a secret is given to whom a call hands it, and an event has no one to give it to
            if (holdsHandle(v.type)) throw new Error(`${what}: an event can't carry a file or a secret; give it from a command or a value`);
            if (v.optional !== undefined && typeof v.optional !== "boolean") throw new Error(`${what} optional must be true or false`);
        }
        for (const [input, valueKey] of Object.entries(event.filters ?? {})) {
            if (!event.inputs?.[input]) throw new Error(`${label} filters on "${input}", which is not one of its inputs`);
            if (!values[valueKey]) throw new Error(`${label} filters "${input}" against "${valueKey}", which it does not fire`);
            if (qualifyTypeRef(event.inputs[input]!.type, panelId) !== qualifyTypeRef(values[valueKey]!.type, panelId)) {
                throw new Error(`${label} filters "${input}" (${event.inputs[input]!.type}) against "${valueKey}" (${values[valueKey]!.type}); they must be one type`);
            }
        }
    }
    const names = new Set<string>();
    for (const category of set.categories ?? []) {
        if (!category || typeof category !== "object") throw new Error("A category definition must be an object");
        assertLabel(category.name, "A category");
        assertLabel(category.icon, `Category "${category.name}" icon`);
        if (names.has(category.name)) throw new Error(`Category "${category.name}" is defined twice`);
        names.add(category.name);
    }
    unique("type", set.types ?? []);
    unique("command", set.commands ?? []);
    unique("value", set.values ?? []);
    unique("event", set.events ?? []);
    for (const template of set.templates ?? []) assertTemplate(template, own);
    unique("template", set.templates ?? []);
}

const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_STEPS = 32;

function assertTemplateInputs(inputs: unknown, what: string): void {
    if (inputs === undefined) return;
    if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) throw new Error(`${what} inputs must be an object of values`);
    for (const [key, value] of Object.entries(inputs)) {
        if (!ID.test(key)) throw new Error(`${what} input "${key}" must be named with lowercase letters, digits and dashes`);
        if (!["string", "number", "boolean"].includes(typeof value) || (typeof value === "number" && !Number.isFinite(value))) {
            throw new Error(`${what} input "${key}" must start as text, a number or true/false`);
        }
    }
}

function assertTemplate(template: BlockTemplateDefinition, types: ReadonlySet<string>): void {
    if (!template || typeof template !== "object") throw new Error("A template definition must be an object");
    const label = describe("template", template.id);
    if (typeof template.id !== "string" || !ID.test(template.id)) throw new Error(`${label} needs an id of lowercase letters, digits and dashes, at most 64`);
    assertLabel(template.name, label);
    if (typeof template.description !== "string" || !template.description.trim()) throw new Error(`${label} needs a description`);
    assertOptionalText(template.description, `${label} description`, MAX_DESCRIPTION);
    assertLabel(template.icon, `${label} icon`);
    const when = template.when as Record<string, unknown> | undefined;
    if (when && typeof when.everyDay === "string" && when.event === undefined) {
        if (!TIME_OF_DAY.test(when.everyDay)) throw new Error(`${label} runs every day at "${when.everyDay}", which isn't a time of day as 04:00`);
    } else if (when && typeof when.event === "string" && when.everyDay === undefined) {
        if (!ID.test(when.event)) throw new Error(`${label} starts on "${when.event}", which isn't an event id`);
        assertTemplateInputs(when.inputs, `${label} event`);
    } else throw new Error(`${label} needs when: { event } or { everyDay }`);
    if (!Array.isArray(template.steps) || template.steps.length === 0) throw new Error(`${label} needs at least one step`);
    if (template.steps.length > MAX_STEPS) throw new Error(`${label} has more than ${MAX_STEPS} steps`);
    for (const [i, step] of template.steps.entries()) {
        const what = `${label} step ${i + 1}`;
        const raw = step as Record<string, unknown>;
        if (typeof raw?.command === "string" && raw.log === undefined) {
            if (!ID.test(raw.command)) throw new Error(`${what} runs "${raw.command}", which isn't a command id`);
            assertTemplateInputs(raw.inputs, what);
        } else if (typeof raw?.log === "string" && raw.command === undefined) {
            assertLabel(raw.log, `${what} log`, MAX_TEXT);
            for (const [, key] of raw.log.matchAll(/\{([^}]*)\}/g)) {
                if (key === "project" && !template.eachProject) throw new Error(`${what} logs {project}, but the template isn't made for each project`);
                if (!ID.test(key!)) throw new Error(`${what} logs {${key}}, which isn't a value's key`);
            }
        } else throw new Error(`${what} must be { command } or { log }`);
    }
    if (template.needs !== undefined && (typeof template.needs !== "string" || !types.has(template.needs))) {
        throw new Error(`${label} needs "${String(template.needs)}", which is not a type this panel defines`);
    }
    if (template.eachProject !== undefined && typeof template.eachProject !== "boolean") throw new Error(`${label} eachProject must be true or false`);
}

// ─── Schemas ────────────────────────────────────────────────────────────────

function qualifyInputs(inputs: BlockDefinitionBase["inputs"], panelId: string): Record<string, BlockInputSchema> | undefined {
    if (!inputs) return undefined;
    return Object.fromEntries(
        Object.entries(inputs).map(([k, { choices, ...v }]) => [
            k,
            { ...v, type: qualifyTypeRef(v.type, panelId), ...(typeof choices === "function" ? { dynamicChoices: true as const } : choices ? { choices } : {}) },
        ]),
    );
}

function strip<T extends object>(def: T, drop: string[]): T {
    return Object.fromEntries(Object.entries(def).filter(([k, v]) => !drop.includes(k) && v !== undefined)) as T;
}

/** The registry's copy of a definition: no code, every type qualified by panel. */
export function blockSchema(kind: Exclude<BlockKind, "template">, def: any, panelId: string): BlockSchema {
    switch (kind) {
        case "type":
            return {
                kind,
                ...strip(def, ["fields", "choices"]),
                ...(def.choices ? { dynamicChoices: true as const } : {}),
                ...(def.fields
                    ? {
                          fields: Object.fromEntries(
                              Object.entries(def.fields as Record<string, BlockFieldDefinition>).map(([k, f]) => [
                                  k,
                                  { ...strip(f, ["resolve"]), type: qualifyTypeRef(f.type, panelId), ...(f.resolve ? { resolved: true as const } : {}) },
                              ]),
                          ),
                      }
                    : {}),
            } as BlockSchema;
        case "command":
            return { kind, ...strip(def, ["run", "inputs", "output"]), ...(def.inputs ? { inputs: qualifyInputs(def.inputs, panelId) } : {}), ...(def.output ? { output: qualifyTypeRef(def.output, panelId) } : {}) } as BlockSchema;
        case "value":
            return { kind, ...strip(def, ["read", "inputs", "type"]), ...(def.inputs ? { inputs: qualifyInputs(def.inputs, panelId) } : {}), type: qualifyTypeRef(def.type, panelId) } as BlockSchema;
        case "event":
            return {
                kind,
                ...strip(def, ["inputs", "values"]),
                ...(def.inputs ? { inputs: qualifyInputs(def.inputs, panelId) } : {}),
                ...(def.values
                    ? { values: Object.fromEntries(Object.entries(def.values as Record<string, BlockEventValueDefinition>).map(([k, v]) => [k, { ...v, type: qualifyTypeRef(v.type, panelId) }])) }
                    : {}),
            } as BlockSchema;
    }
}

// ─── Values ─────────────────────────────────────────────────────────────────

/**
 * What a value is checked against: a type's base, and its readable fields.
 * undefined means no such type; null means it is not the checker's to
 * check (another panel's type, which that panel checks), so any value passes.
 */
export type TypeLookup = (qualified: string) => { base: TypeBase; fields?: Record<string, { type: TypeRef; resolved?: true; optional?: boolean }> } | null | undefined;

/**
 * Why `value` is not a `ref`, or null when it is. Lists check every item,
 * custom types their base and every field read off the value itself.
 * `ref` is qualified; `lookup` answers the custom types it names.
 */
export function valueProblem(ref: TypeRef, value: unknown, lookup: TypeLookup, depth = 0): string | null {
    const t = parseTypeRef(ref);
    if (t.kind === "list") {
        if (!Array.isArray(value)) return `expected a list, got ${describeValue(value)}`;
        for (let i = 0; i < value.length; i++) {
            const problem = valueProblem(`${listItemRef(ref)}`, value[i], lookup, depth);
            if (problem) return `item ${i + 1}: ${problem}`;
        }
        return null;
    }
    if (t.kind === "core") return coreProblem(t.name, value);
    const qualified = `${t.panelId}:${t.id}`;
    const type = lookup(qualified);
    if (type === null) return value === undefined ? "expected a value, got nothing" : null;
    if (!type) return `the type "${qualified}" is not registered`;
    const baseProblem = coreProblem(type.base === "object" ? "any" : type.base, value);
    if (baseProblem) return baseProblem;
    if (type.base === "object") {
        if (!value || typeof value !== "object" || Array.isArray(value)) return `expected an object, got ${describeValue(value)}`;
        if (depth >= 8) return null;
        for (const [key, field] of Object.entries(type.fields ?? {})) {
            if (field.resolved) continue;
            const v = (value as Record<string, unknown>)[key];
            if (field.optional && (v === undefined || v === null)) continue;
            if (!(key in value)) return `the field "${key}" is missing`;
            const problem = valueProblem(field.type, v, lookup, depth + 1);
            if (problem) return `the field "${key}": ${problem}`;
        }
    }
    return null;
}

function listItemRef(ref: TypeRef): TypeRef {
    return ref.slice("list<".length, -1);
}

function coreProblem(name: CoreType | "any", value: unknown): string | null {
    switch (name) {
        case "any":
            return value === undefined ? "expected a value, got nothing" : null;
        case "text":
            return typeof value === "string" ? null : `expected text, got ${describeValue(value)}`;
        case "number":
            return typeof value === "number" && Number.isFinite(value) ? null : `expected a number, got ${describeValue(value)}`;
        case "boolean":
            return typeof value === "boolean" ? null : `expected true or false, got ${describeValue(value)}`;
        case "timestamp":
        case "duration":
            return typeof value === "number" && Number.isFinite(value) ? null : `expected a ${name} in milliseconds, got ${describeValue(value)}`;
        case "color":
            return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? null : `expected a color like #3366ff, got ${describeValue(value)}`;
        case "url":
            return typeof value === "string" && URL.canParse(value) ? null : `expected a web address, got ${describeValue(value)}`;
        case "file":
        case "image":
            return fileProblem(value, name === "image");
        case "secret":
            return secretProblem(value);
    }
}

/** A value as a sentence names it ("the text \"hi\"", "a list"), for a problem that says what it got. */
export function describeValue(value: unknown): string {
    if (value === null) return "nothing";
    if (value === undefined) return "nothing";
    if (Array.isArray(value)) return "a list";
    if (fileShaped(value)) return `the file ${value.name}`;
    if (secretShaped(value)) return "a secret";
    if (typeof value === "string") return `the text ${JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value)}`;
    if (typeof value === "object") return "an object";
    return `${typeof value} ${String(value)}`;
}

const secretShaped = (value: unknown): boolean => !!value && typeof value === "object" && typeof (value as { secret?: unknown }).secret === "string";

const fileShaped = (value: unknown): value is { name: string } =>
    !!value && typeof value === "object" && typeof (value as { name?: unknown }).name === "string" && typeof (value as { ref?: unknown }).ref === "string";

/** Inputs with each one left out given its default. */
export function withDefaults(inputs: unknown, defs: Record<string, BlockInputSchema> | undefined): unknown {
    if (inputs !== undefined && inputs !== null && (typeof inputs !== "object" || Array.isArray(inputs))) return inputs;
    const given = { ...((inputs ?? {}) as Record<string, unknown>) };
    for (const [key, def] of Object.entries(defs ?? {})) {
        if (def.default !== undefined && (given[key] === undefined || given[key] === null || given[key] === "")) given[key] = def.default;
    }
    return given;
}

/** Why one input's value doesn't fit it, or null. The value is there: absence is inputsProblem's to judge. */
export function inputProblem(def: BlockInputSchema, value: unknown, lookup: TypeLookup): string | null {
    // a secret input takes the text itself too, as an agent or a script gives it
    if (def.type === "secret" && typeof value === "string") return null;
    const problem = valueProblem(def.type, value, lookup);
    if (problem) return `"${def.name}": ${problem}`;
    if (def.choices && !def.anyValue && !def.choices.some((c) => c.value === value)) return `"${def.name}" must be one of ${def.choices.map((c) => c.label).join(", ")}`;
    if (typeof value === "number") {
        if (def.integer && !Number.isInteger(value)) return `"${def.name}" must be a whole number`;
        if (def.min !== undefined && value < def.min) return `"${def.name}" must be at least ${def.min}`;
        if (def.max !== undefined && value > def.max) return `"${def.name}" must be at most ${def.max}`;
    }
    if (typeof value === "string" && def.maxLength !== undefined && value.length > def.maxLength) {
        return `"${def.name}" must be at most ${def.maxLength} characters`;
    }
    return null;
}

/** Why `inputs` can't be passed to a block with these inputs, or null. */
export function inputsProblem(inputs: unknown, defs: Record<string, BlockInputSchema> | undefined, lookup: TypeLookup): string | null {
    if (inputs !== undefined && inputs !== null && (typeof inputs !== "object" || Array.isArray(inputs))) return "inputs must be an object of values by input";
    const given = (inputs ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(given)) {
        if (!defs?.[key]) return `there is no input "${key}"`;
    }
    for (const [key, def] of Object.entries(defs ?? {})) {
        const value = given[key];
        if (value === undefined || value === null || value === "") {
            if (def.optional) continue;
            return `"${def.name}" is required`;
        }
        const problem = inputProblem(def, value, lookup);
        if (problem) return problem;
    }
    return null;
}
