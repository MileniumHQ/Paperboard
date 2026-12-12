// Blocks API for the Blocks panel. A panel registers its types,
// commands, values, events and templates (see blocksSchema.ts); the Blocks
// panel lists them, runs commands, reads values and properties, listens for
// events, and makes new projects from templates.
import { getTransport, getPanelId } from "./ipc";
import type { EventPayload } from "./protocol";
import { checkedProgress } from "./transport/actionCalls";
import { callEntry } from "./blockCalls";
import { readBlockSecret } from "./blockSecrets";
import type { ActionCall } from "./transport/registry";
import {
    blockEntry,
    blockSchema,
    inputProblem,
    inputsProblem,
    isBlockSecret,
    withDefaults,
    qualifyTypeRef,
    validateBlockDefinitions,
    choicesProblem,
    valueProblem,
    type BlockChoice,
    type BlockCommandDefinition,
    type BlockContext,
    type BlockRunContext,
    type BlockDefinitionBaseInputs,
    type BlockInputSchema,
    type BlockEventDefinition,
    type BlockKind,
    type BlockSchema,
    type BlockCategoryDefinition,
    type BlockTemplateDefinition,
    type BlockTemplateSchema,
    type BlockTypeDefinition,
    type BlockValueDefinition,
    type TypeLookup,
} from "./blocksSchema";

export * from "./blocksSchema";
export { blockFile, blockFileBytes, blockFileStream, releaseBlockFiles, writeBlockFile, type BlockFileSource } from "./blockFiles";
export { blockSecret, readBlockSecret, releaseBlockSecrets } from "./blockSecrets";

/** A block set, or what builds it in the language Paperboard shows now. */
export type BlockSetSource = BlockSet | (() => BlockSet | Promise<BlockSet>);

// What each live handle does to say its blocks again in a new language.
const relabelers = new Set<() => Promise<void>>();

/**
 * For a host, after setLanguage: registers every set given as a function
 * again, built in the new language, keeping only the blocks still offered.
 */
export async function relabelBlocks(): Promise<void> {
    for (const relabel of [...relabelers]) await relabel();
}

/** What one panel (or one of its projects) registers in one call. */
export interface BlockSet {
    /**
     * only on the panel's own handle: the sections its blocks and its
     * projects' blocks name, each with the symbol its heading shows.
     * A block registered before its category is declared shows a plain heading.
     */
    categories?: BlockCategoryDefinition[];
    /** only on the panel's own handle: a type is the panel's, whichever project uses it */
    types?: BlockTypeDefinition[];
    commands?: BlockCommandDefinition[];
    values?: BlockValueDefinition[];
    events?: BlockEventDefinition[];
    /** only on the panel's own handle: the flows a new Blocks project can start with */
    templates?: BlockTemplateDefinition[];
}

export interface BlockProjectDefinition {
    /** stable id: letters, digits, ".", "_" and "-", at most 64; never shown */
    id: string;
    /** what the Blocks toolbox calls it */
    name: string;
    /** a Material Symbols name */
    icon?: string;
    /**
     * a picture shown in place of the icon: a path in the panel's folder, as
     * a manifest's icon is, or a base64 data:image URL; at most 512 KB
     */
    image?: string;
}

/** A panel's blocks, or one project's. */
export interface BlocksHandle {
    readonly panelId: string;
    readonly project?: string;
    /**
     * Registers the set, types first; a broken definition registers nothing.
     * Give the function that builds it when its words come from `t()`: it is
     * built again when the language changes, so the blocks follow it.
     */
    register(set: BlockSetSource): Promise<void>;
    /**
     * Registers the set as everything this handle offers: what it registered
     * before and leaves out is unregistered, so a block that can't work now
     * (plugins on a server software without them) isn't offered at all.
     */
    replace(set: BlockSetSource): Promise<void>;
    unregister(kind: BlockKind, id: string): Promise<void>;
    /** fires an event with its payload, checked against the values it declares */
    fire(event: string, payload: Record<string, unknown>): Promise<void>;
    /** says a value changed, for the "when it changes" blocks */
    changed(value: string): Promise<void>;
    /**
     * Hears whether a switched-on flow starts from the event: once it's
     * known, and each time that changes. An event costly to watch for (a
     * folder's files) is watched only while one does. A failure to find out
     * goes to onError, and is tried again when the connection comes back;
     * the listener hears the answer then, even when it's unchanged.
     * Returns the stop.
     */
    onListening(event: string, listener: (listening: boolean) => void, onError: (err: unknown) => void): () => void;
}

export interface BlocksProjectHandle extends BlocksHandle {
    readonly project: string;
    /** renames the project, or changes its icon or picture, keeping its blocks */
    update(project: Omit<BlockProjectDefinition, "id">): Promise<void>;
    /** removes the project and every block in it */
    remove(): Promise<void>;
}

/** One registry entry, as listed. */
export interface BlockInfo {
    panelId: string;
    entry: string;
    project?: string;
    schema: BlockSchema;
}

export interface BlockProjectInfo {
    panelId: string;
    id: string;
    name: string;
    icon?: string;
    /** as defined: a path in the panel's folder, or a data:image URL */
    image?: string;
}

/** A panel's template, as listed. */
export interface BlockTemplateInfo {
    panelId: string;
    template: BlockTemplateDefinition;
}

/** How long a dropdown's choices are waited for when the caller names no wait. */
const BLOCK_CHOICES_WAIT_MS = 30_000;

/**
 * Where a block is asked, and how long for. Running a command or reading a
 * value has no deadline unless the caller gives one: it is answered when the
 * panel's service answers, or refused when that service goes away. A caller
 * that stops waiting cancels the call, and the block hears so
 * (BlockRunContext.signal).
 */
export interface BlockCallOptions {
    /** the computer the panel is asked on, from a page or a service; its own computer when left out */
    computer?: string;
    /** milliseconds to wait before the call is cancelled; null waits for the answer. Runs, reads and fields wait by default, choices 30 s */
    timeoutMs?: number | null;
    /** cancels the call when it aborts (a flow that was stopped) */
    signal?: AbortSignal;
}

/** How a command is run or a value read. */
export interface BlockRunOptions extends BlockCallOptions {
    /** the project the block belongs to */
    project?: string;
    /** hears how far the block has come, from 0 to 1, each time its panel says (BlockRunContext.progress) */
    onProgress?: (done: number) => void;
}

/** What the handlers need of the registry the blocks live in: the daemon, a host's own process, or memory in a test. */
export interface BlocksHost {
    /** one registration pass: every block in it, in one go */
    register(panelId: string, blocks: HostedBlock[]): Promise<void>;
    unregister(panelId: string, entry: string): Promise<void>;
    emit(panelId: string, entry: string, payload: Record<string, unknown> | null): Promise<void>;
    /** hears which of the panel's events a flow listens for, each time that may have changed; returns the stop */
    listened(panelId: string, heard: (entries: readonly string[]) => void, onError: (err: unknown) => void): () => void;
}

/** One block as a host keeps it: its registry entry, its listing, and what answers a call of it. */
export interface HostedBlock {
    entry: string;
    handler: (request: any, call: ActionCall) => Promise<unknown>;
    schema: BlockSchema | BlockTemplateSchema;
}

/** What one registry's panels registered, so payloads and results are checked against their own types. */
interface Registered {
    /** keyed "panel:type" */
    types: Map<string, BlockTypeDefinition>;
    /** keyed "panel:entry" */
    events: Map<string, BlockEventDefinition>;
    values: Map<string, BlockValueDefinition>;
    /** "panel:project", with what stops its live handle saying its blocks again in a new language */
    projects: Map<string, () => void>;
    /** each category's symbol, keyed "panel:name" */
    categories: Map<string, string>;
}

const newRegistered = (): Registered => ({ types: new Map(), events: new Map(), values: new Map(), projects: new Map(), categories: new Map() });

// what this process registered through the daemon
const processRegistered = newRegistered();

const daemon: BlocksHost = {
    register: async (panelId, blocks) => {
        const transport = getTransport();
        await transport.ensureConnected();
        await transport.registerBlocks(panelId, blocks);
    },
    unregister: (panelId, entry) => getTransport().unregisterBlock(panelId, entry),
    emit: async (panelId, entry, payload) => {
        const transport = getTransport();
        await transport.ensureConnected();
        await transport.call("blocks:emit", { panelId, entry, payload });
    },
    listened: (panelId, heard, onError) => {
        const transport = getTransport();
        let live = true;
        let request = 0;
        // the daemon answers a read and sends its events in the order they
        // happen, on this one connection: what arrives last is newest
        const read = async () => {
            const mine = ++request;
            try {
                await transport.ensureConnected();
                await transport.subscriptionsSettled();
                const { entries } = await transport.call("blocks:listened", { panelId });
                if (live && mine === request) heard(entries);
            } catch (err) {
                if (live && mine === request) onError(err);
            }
        };
        const off = transport.subscribeEvent(`blocks:listened:${panelId}`, (payload) => {
            if (!live) return;
            const entries = (payload as { entries?: unknown } | null)?.entries;
            if (Array.isArray(entries) && entries.every((e) => typeof e === "string")) heard(entries);
            else onError(new Error(`blocks:listened:${panelId} came without its entries: ${JSON.stringify(payload)}`));
        });
        const status = (s: { connected: boolean }) => {
            if (s.connected) void read();
        };
        transport.onStatus(status);
        transport.keepConnected();
        void read();
        return () => {
            live = false;
            off();
            transport.offStatus(status);
        };
    },
};

/** What crosses the wire: JSON, so a value the daemon couldn't carry fails here too. */
const overTheWire = <T>(value: T): T => (value === undefined ? (null as T) : JSON.parse(JSON.stringify(value)));

/** The definition a template's registry copy holds. */
function templateOf({ kind: _kind, ...template }: BlockTemplateSchema): BlockTemplateDefinition {
    return template;
}

function lookupFor(panelId: string, registered: Registered): TypeLookup {
    return (qualified) => {
        if (!qualified.startsWith(`${panelId}:`)) return null;
        const type = registered.types.get(qualified);
        if (!type) return undefined;
        return {
            base: type.base,
            fields: Object.fromEntries(
                Object.entries(type.fields ?? {}).map(([k, f]) => [
                    k,
                    { type: qualifyTypeRef(f.type, panelId), ...(f.resolve ? { resolved: true as const } : {}), ...(f.optional ? { optional: true } : {}) },
                ]),
            ),
        };
    };
}

function resolvePanel(panelId?: string): string {
    const pid = panelId || getPanelId();
    if (!pid) throw new Error("Blocks need a panel context (panel ID not found)");
    return pid;
}

function check(problem: string | null, what: string): void {
    if (problem) throw new Error(`${what}: ${problem}`);
}

const absent = (v: unknown) => v === undefined || v === null;

/**
 * A dropdown's choices as the panel has them now, beside the block's other
 * inputs as far as they're known, checked so a broken list fails where it's made.
 */
async function choicesOf(defs: BlockDefinitionBaseInputs | undefined, key: unknown, inputs: unknown, ctx: BlockContext, what: string): Promise<BlockChoice[]> {
    const input = typeof key === "string" ? defs?.[key] : undefined;
    if (!input) throw new Error(`${what} has no input "${String(key)}"`);
    if (!input.choices) throw new Error(`${what} input "${input.name}" has no choices`);
    if (inputs !== undefined && (!inputs || typeof inputs !== "object" || Array.isArray(inputs))) throw new Error(`${what}: the inputs a dropdown's choices follow must be an object of values by input`);
    const others = Object.fromEntries(Object.entries((inputs ?? {}) as Record<string, unknown>).filter(([k, v]) => k !== key && Object.hasOwn(defs!, k) && !absent(v)));
    return checkChoices(typeof input.choices === "function" ? await input.choices(ctx, others) : input.choices, `${what} input "${input.name}"`);
}

/** A list of choices as a panel gave it, refused where it's broken. */
function checkChoices(choices: unknown, owner: string): BlockChoice[] {
    const problem = choicesProblem(choices);
    if (problem) throw new Error(`${owner} ${problem}`);
    return choices as BlockChoice[];
}

/** A type's values as its panel lists them now, in a project of the panel when one is named. */
async function typeChoicesOf(type: BlockTypeDefinition, project: unknown, panelId: string, registered: Registered): Promise<BlockChoice[]> {
    if (!type.choices) throw new Error(`${type.name} doesn't list its values`);
    if (project !== undefined && (typeof project !== "string" || !registered.projects.has(`${panelId}:${project}`))) throw new Error(`${type.name}: there is no project "${String(project)}"`);
    return checkChoices(await type.choices(project ? { panelId, project } : { panelId }), type.name);
}

/** A "panel.id:type" reference, split into its panel and its type's entry. */
function splitTypeRef(typeRef: string, call: string): { panelId: string; entry: string } {
    const colon = typeRef.indexOf(":");
    if (colon === -1) throw new Error(`${call} needs the type as "panel.id:type", got "${typeRef}"`);
    return { panelId: typeRef.slice(0, colon), entry: blockEntry("type", typeRef.slice(colon + 1)) };
}

/** Inputs with a secret given for text (or a web address) as its text: the panel called may read it. */
async function secretsAsText(inputs: unknown, schemas: Record<string, BlockInputSchema> | undefined): Promise<unknown> {
    if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) return inputs;
    const given = { ...(inputs as Record<string, unknown>) };
    for (const [key, def] of Object.entries(schemas ?? {})) {
        if ((def.type === "text" || def.type === "url") && isBlockSecret(given[key])) given[key] = await readBlockSecret(given[key]);
    }
    return given;
}

/**
 * Fills defaults and checks the inputs, asking for any choices worked out
 * on demand so a value that's gone (a deleted world) is refused by name.
 */
async function checkedInputs(raw: unknown, defs: BlockDefinitionBaseInputs | undefined, schemas: Record<string, BlockInputSchema> | undefined, lookup: TypeLookup, ctx: BlockContext, what: string): Promise<Record<string, unknown>> {
    const inputs = await secretsAsText(withDefaults(raw, schemas), schemas);
    check(inputsProblem(inputs, schemas, lookup), what);
    const given = (inputs ?? {}) as Record<string, unknown>;
    for (const [key, def] of Object.entries(defs ?? {})) {
        if (typeof def.choices !== "function" || def.anyValue || absent(given[key]) || given[key] === "") continue;
        const choices = await choicesOf(defs, key, given, ctx, what);
        check(inputProblem({ ...schemas![key]!, choices }, given[key], lookup), what);
    }
    return given;
}

function handleFor(panelId: string, project: string | undefined, registered: Registered, backend: BlocksHost): BlocksHandle {
    return handleParts(panelId, project, registered, backend).handle;
}

function handleParts(panelId: string, project: string | undefined, registered: Registered, backend: BlocksHost): { handle: BlocksHandle; retire: () => void } {
    const ctx: BlockContext = project ? { panelId, project } : { panelId };
    const running = (call: ActionCall): BlockRunContext => ({ ...ctx, progress: (done) => call.progress(done), signal: call.signal });
    const lookup = lookupFor(panelId, registered);
    const own = (kind: BlockKind, id: string) => `${panelId}:${blockEntry(kind, id, project)}`;
    // what this handle registered, by kind and id, for replace to take away what a new set leaves out
    const offered = new Map<string, { kind: BlockKind; id: string }>();
    const entriesOf = (set: BlockSet) =>
        new Map(
            (["type", "command", "value", "event", "template"] as const).flatMap((kind) =>
                (({ type: set.types, command: set.commands, value: set.values, event: set.events, template: set.templates })[kind] ?? []).map((def) => [blockEntry(kind, def.id, project), { kind, id: def.id }] as const),
            ),
        );
    const unregister = async (kind: BlockKind, id: string) => {
        registered.events.delete(own(kind, id));
        registered.values.delete(own(kind, id));
        if (kind === "type") registered.types.delete(`${panelId}:${id}`);
        offered.delete(blockEntry(kind, id, project));
        await backend.unregister(panelId, blockEntry(kind, id, project));
    };

    // the functions that built what this handle offers, in order, for relabel
    const builders: (() => BlockSet | Promise<BlockSet>)[] = [];
    const register = async (set: BlockSet): Promise<void> => {
        if (project && set.types?.length) {
            throw new Error(`Types belong to the panel, not project "${project}": register them on blocksApi.panel()`);
        }
        if (project && set.categories?.length) {
            throw new Error(`Categories belong to the panel, not project "${project}": register them on blocksApi.panel()`);
        }
        if (project && set.templates?.length) {
            throw new Error(`Templates belong to the panel, not project "${project}": register them on blocksApi.panel()`);
        }
        const available = new Set([...registered.types.keys()].filter((k) => k.startsWith(`${panelId}:`)).map((k) => k.slice(panelId.length + 1)));
        validateBlockDefinitions(set, panelId, available);
        for (const category of set.categories ?? []) registered.categories.set(`${panelId}:${category.name}`, category.icon);
        // the listing carries the category's symbol, so the Blocks panel can head the section with it
        const schemaOf = (kind: "type" | "command" | "value" | "event", def: { category?: string }) => {
            const schema = blockSchema(kind, def, panelId);
            const icon = def.category === undefined ? undefined : registered.categories.get(`${panelId}:${def.category}`);
            return icon ? ({ ...schema, categoryIcon: icon } as BlockSchema) : schema;
        };

        const blocks: HostedBlock[] = [];
        for (const type of set.types ?? []) {
            const schema = schemaOf("type", type);
            registered.types.set(`${panelId}:${type.id}`, type);
            blocks.push({ entry: blockEntry("type", type.id), schema, handler: async (request: { field?: unknown; value?: unknown; project?: unknown; choices?: unknown }) => {
                if (request?.choices !== undefined) return typeChoicesOf(type, request.project, panelId, registered);
                const field = typeof request?.field === "string" ? type.fields?.[request.field] : undefined;
                if (!field) throw new Error(`${type.name} has no field "${String(request?.field)}"`);
                check(valueProblem(`${panelId}:${type.id}`, request.value, lookup), `${type.name}`);
                let fieldCtx = ctx;
                if (field.perProject) {
                    if (typeof request.project !== "string") throw new Error(`${field.name} of ${type.name} is read in a project: say which one`);
                    if (!registered.projects.has(`${panelId}:${request.project}`)) throw new Error(`${field.name} of ${type.name}: there is no project "${request.project}"`);
                    fieldCtx = { panelId, project: request.project };
                }
                const result = field.resolve ? await field.resolve(request.value, fieldCtx) : (request.value as Record<string, unknown>)[request.field as string];
                if (field.optional && absent(result)) return null;
                check(valueProblem(qualifyTypeRef(field.type, panelId), result, lookup), `${field.name} of ${type.name}`);
                return result;
            } });
        }
        for (const command of set.commands ?? []) {
            const schema = schemaOf("command", command);
            const inputs = (schema as { inputs?: Record<string, BlockInputSchema> }).inputs;
            blocks.push({ entry: blockEntry("command", command.id, project), schema, handler: async (request: { inputs?: unknown; choices?: unknown }, call) => {
                if (request?.choices !== undefined) return choicesOf(command.inputs, request.choices, request.inputs, ctx, command.name);
                const given = await checkedInputs(request?.inputs, command.inputs, inputs, lookup, ctx, command.name);
                const result = await command.run(given, running(call));
                if (command.output === undefined || (command.outputOptional && absent(result))) return null;
                check(valueProblem(qualifyTypeRef(command.output, panelId), result, lookup), `${command.name} returned`);
                return result;
            } });
        }
        for (const value of set.values ?? []) {
            const schema = schemaOf("value", value);
            const inputs = (schema as { inputs?: Record<string, BlockInputSchema> }).inputs;
            registered.values.set(own("value", value.id), value);
            blocks.push({ entry: blockEntry("value", value.id, project), schema, handler: async (request: { inputs?: unknown; choices?: unknown }, call) => {
                if (request?.choices !== undefined) return choicesOf(value.inputs, request.choices, request.inputs, ctx, value.name);
                const given = await checkedInputs(request?.inputs, value.inputs, inputs, lookup, ctx, value.name);
                const result = await value.read(given, running(call));
                if (value.optional && absent(result)) return null;
                check(valueProblem(qualifyTypeRef(value.type, panelId), result, lookup), value.name);
                return result;
            } });
        }
        for (const event of set.events ?? []) {
            registered.events.set(own("event", event.id), event);
            blocks.push({ entry: blockEntry("event", event.id, project), schema: schemaOf("event", event), handler: async (request: { choices?: unknown; inputs?: unknown }) => {
                if (request?.choices !== undefined) return choicesOf(event.inputs, request.choices, request.inputs, ctx, event.name);
                throw new Error(`${event.name} is an event: it fires, it is not run`);
            } });
        }
        for (const template of set.templates ?? []) {
            blocks.push({ entry: blockEntry("template", template.id), schema: { kind: "template", ...overTheWire(template) }, handler: async () => {
                throw new Error(`${template.name} is a template: Blocks makes a project from it, it is not run`);
            } });
        }
        if (blocks.length) await backend.register(panelId, blocks);
        for (const [entry, block] of entriesOf(set)) offered.set(entry, block);
    };

    const relabel = async () => {
        for (const build of builders) {
            const set = await build();
            const still = <T extends { id: string }>(kind: BlockKind, defs: T[] | undefined) => defs?.filter((def) => offered.has(blockEntry(kind, def.id, project)));
            await register({
                ...set,
                types: still("type", set.types),
                commands: still("command", set.commands),
                values: still("value", set.values),
                events: still("event", set.events),
                templates: still("template", set.templates),
            });
        }
    };
    const handle: BlocksHandle = {
        panelId,
        ...(project ? { project } : {}),
        register: async (source) => {
            await register(typeof source === "function" ? await source() : source);
            if (typeof source !== "function") return;
            builders.push(source);
            relabelers.add(relabel);
        },
        replace: async (source) => {
            const set = typeof source === "function" ? await source() : source;
            const next = entriesOf(set);
            const gone = [...offered].filter(([entry]) => !next.has(entry)).map(([, block]) => block);
            await register(set);
            for (const { kind, id } of gone) await unregister(kind, id);
            builders.splice(0, builders.length, ...(typeof source === "function" ? [source] : []));
            if (builders.length) relabelers.add(relabel);
            else relabelers.delete(relabel);
        },
        unregister,
        fire: async (eventId, payload) => {
            const event = registered.events.get(own("event", eventId));
            if (!event) throw new Error(`Event "${eventId}" is not registered${project ? ` in project "${project}"` : ""}`);
            if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error(`${event.name} fires with an object of its values`);
            for (const key of Object.keys(payload)) {
                if (!event.values?.[key]) throw new Error(`${event.name} does not fire a value "${key}"`);
            }
            for (const [key, v] of Object.entries(event.values ?? {})) {
                if (v.optional && absent(payload[key])) continue;
                check(valueProblem(qualifyTypeRef(v.type, panelId), payload[key], lookup), `${event.name} value "${key}"`);
            }
            await backend.emit(panelId, blockEntry("event", eventId, project), payload);
        },
        changed: async (valueId) => {
            const value = registered.values.get(own("value", valueId));
            if (!value) throw new Error(`Value "${valueId}" is not registered${project ? ` in project "${project}"` : ""}`);
            if (!value.changes) throw new Error(`${value.name} does not declare changes: true, so nothing listens for its changes`);
            await backend.emit(panelId, blockEntry("value", valueId, project), null);
        },
        onListening: (eventId, listener, onError) => {
            if (!registered.events.has(own("event", eventId))) throw new Error(`Event "${eventId}" is not registered${project ? ` in project "${project}"` : ""}`);
            const entry = blockEntry("event", eventId, project);
            let was: boolean | null = null;
            return backend.listened(
                panelId,
                (entries) => {
                    const now = entries.includes(entry);
                    if (now === was) return;
                    was = now;
                    listener(now);
                },
                (err) => {
                    // the next answer is heard even when it's the same: it says finding out works again
                    was = null;
                    onError(err);
                },
            );
        },
    };
    return { handle, retire: () => void relabelers.delete(relabel) };
}

/** A project's handle on a registry, with what defining and removing it does there. */
function projectHandle(
    panelId: string,
    project: BlockProjectDefinition,
    registered: Registered,
    backend: BlocksHost,
    define: (project: BlockProjectDefinition) => Promise<void>,
    remove: () => Promise<void>,
): BlocksProjectHandle {
    const key = `${panelId}:${project.id}`;
    const { handle, retire } = handleParts(panelId, project.id, registered, backend);
    // a project defined again has a new handle: only that one says its blocks again in a new language
    registered.projects.get(key)?.();
    registered.projects.set(key, retire);
    return {
        ...handle,
        project: project.id,
        update: (next) => define({ id: project.id, ...next }),
        remove: async () => {
            for (const map of [registered.events, registered.values]) {
                for (const key of [...map.keys()]) if (key.startsWith(`${panelId}:${project.id}/`)) map.delete(key);
            }
            if (registered.projects.get(key) === retire) registered.projects.delete(key);
            retire();
            await remove();
        },
    };
}


function subscribe<E extends string>(source: E, callback: (payload: EventPayload<E>) => void, computer?: string): () => void {
    const transport = getTransport(computer);
    const off = transport.subscribeEvent(source, callback);
    transport.keepConnected();
    return off;
}

/** What a computer's registry offers, for a page that shows it. */
export const createBlocksReader = (computer?: string) => ({
    /** Every registered block, or one panel's. */
    list: async (panelId?: string): Promise<BlockInfo[]> => {
        const transport = getTransport(computer);
        await transport.ensureConnected();
        const res = await transport.call("blocks:list", { panelId });
        return res.entries;
    },

    projects: async (panelId?: string): Promise<BlockProjectInfo[]> => {
        const transport = getTransport(computer);
        await transport.ensureConnected();
        const res = await transport.call("blocks:projects", { panelId });
        return res.projects;
    },

    /** Every panel's templates, or one panel's: the flows a new Blocks project can start with. */
    templates: async (panelId?: string): Promise<BlockTemplateInfo[]> => {
        const transport = getTransport(computer);
        await transport.ensureConnected();
        const res = await transport.call("blocks:templates", { panelId });
        return res.templates;
    },

    /**
     * The choices a dropdown offers now, for an input whose choices the
     * panel works out. `entry` is the block's registry entry, as listed;
     * `inputs` are the block's other inputs as far as they're known, for a
     * dropdown that follows them.
     */
    choices: (panelId: string, entry: string, input: string, options?: BlockCallOptions & { inputs?: Record<string, unknown> }): Promise<BlockChoice[]> =>
        callEntry<BlockChoice[]>(panelId, entry, { choices: input, ...(options?.inputs ? { inputs: options.inputs } : {}) }, { computer, ...options, timeoutMs: options?.timeoutMs === undefined ? BLOCK_CHOICES_WAIT_MS : options.timeoutMs }),

    /**
     * The values of a type there are now ("panel.id:type"), for a type that
     * lists them: in one of its panel's projects, when given.
     */
    typeChoices: async (typeRef: string, options?: BlockCallOptions & { project?: string }): Promise<BlockChoice[]> => {
        const { panelId, entry } = splitTypeRef(typeRef, "typeChoices");
        return callEntry<BlockChoice[]>(panelId, entry, { choices: true, ...(options?.project ? { project: options.project } : {}) }, { computer, ...options, timeoutMs: options?.timeoutMs === undefined ? BLOCK_CHOICES_WAIT_MS : options.timeoutMs });
    },

    /** Calls back whenever blocks or projects come or go. */
    onRegistryChange: (callback: (change: unknown) => void): (() => void) => subscribe("blocks:registry-updated", callback, computer),
});

export const blocksApi = {
    ...createBlocksReader(),

    /** The panel's own blocks: types, and blocks that belong to no project. */
    panel: (panelId?: string): BlocksHandle => handleFor(resolvePanel(panelId), undefined, processRegistered, daemon),

    /**
     * Defines a project (one game server, one bot), or renames one this
     * panel defined, and returns its handle. Each project's blocks are its
     * own; its toolbox section shows them.
     */
    defineProject: async (project: BlockProjectDefinition, panelId?: string): Promise<BlocksProjectHandle> => {
        const pid = resolvePanel(panelId);
        const define = (p: BlockProjectDefinition) => getTransport().defineBlocksProject(pid, { id: p.id, name: p.name, ...(p.icon ? { icon: p.icon } : {}), ...(p.image ? { image: p.image } : {}) });
        await define(project);
        return projectHandle(pid, project, processRegistered, daemon, define, () => getTransport().removeBlocksProject(pid, project.id));
    },

    /** Runs a command, for as long as it takes; its inputs and result are checked by the panel that owns it. */
    run: <T = unknown>(panelId: string, command: string, inputs?: Record<string, unknown>, options?: BlockRunOptions): Promise<T> =>
        callEntry<T>(panelId, blockEntry("command", command, options?.project), { inputs: inputs ?? {} }, { ...options, timeoutMs: options?.timeoutMs ?? null }),

    /** Reads a value's current state, for as long as that takes. */
    read: <T = unknown>(panelId: string, value: string, inputs?: Record<string, unknown>, options?: BlockRunOptions): Promise<T> =>
        callEntry<T>(panelId, blockEntry("value", value, options?.project), { inputs: inputs ?? {} }, { ...options, timeoutMs: options?.timeoutMs ?? null }),

    /**
     * Reads one field of a value of a type, as the type's panel answers it.
     * A per-project field needs the project it's read in.
     */
    property: async <T = unknown>(typeRef: string, field: string, value: unknown, options?: BlockCallOptions & Pick<BlockRunOptions, "project">): Promise<T> => {
        const { panelId, entry } = splitTypeRef(typeRef, "property");
        return callEntry<T>(panelId, entry, { field, value, ...(options?.project ? { project: options.project } : {}) }, { ...options, timeoutMs: options?.timeoutMs ?? null });
    },

    /** Calls back each time a panel's event fires, with its payload. */
    onEvent: (panelId: string, event: string, callback: (payload: Record<string, unknown>) => void, project?: string, computer?: string): (() => void) => {
        const source = `blocks:${panelId}:${blockEntry("event", event, project)}`;
        // an event fires with its values, which the panel that fired it checked
        return subscribe(source, (payload) => {
            if (typeof payload !== "object" || payload === null || Array.isArray(payload)) throw new Error(`${source} fired without its values: ${JSON.stringify(payload)}`);
            callback({ ...payload });
        }, computer);
    },

    /** Calls back each time a panel says one of its values changed. */
    onChange: (panelId: string, value: string, callback: () => void, project?: string): (() => void) =>
        subscribe(`blocks:${panelId}:${blockEntry("value", value, project)}`, () => callback()),

};

export const blocks = blocksApi;

/**
 * Blocks a host keeps in its own process, as Paperboard's daemon keeps its
 * own: the same handlers and checks as blocksApi's, registered with and
 * answered by `host` instead of over a socket.
 */
export function hostedBlocks(panelId: string, host: BlocksHost): BlocksHandle {
    return handleFor(panelId, undefined, newRegistered(), host);
}

// ─── In memory, for a panel's tests ─────────────────────────────────────────

/** What a test hears from the blocks it registered in memory. */
export interface MemoryBlocksListeners {
    /** an event fired, after its payload was checked */
    fired?(event: string, payload: Record<string, unknown>, project?: string): void;
    /** a value said it changed */
    changed?(value: string, project?: string): void;
}

/** A Blocks registry kept in memory: the same checks as the daemon's, with no daemon. */
export interface MemoryBlocks {
    /** the panel's own handle, as blocksApi.panel() gives it */
    readonly panel: BlocksHandle;
    defineProject(project: BlockProjectDefinition): Promise<BlocksProjectHandle>;
    /** every block registered, as blocksApi.list() lists them: internal ones and templates left out */
    list(): BlockInfo[];
    /** the templates registered, as blocksApi.templates() lists them */
    templates(): BlockTemplateInfo[];
    run<T = unknown>(command: string, inputs?: Record<string, unknown>, options?: Pick<BlockRunOptions, "project" | "onProgress" | "signal">): Promise<T>;
    read<T = unknown>(value: string, inputs?: Record<string, unknown>, options?: Pick<BlockRunOptions, "project" | "onProgress" | "signal">): Promise<T>;
    /** `type` is the type's id in this panel */
    property<T = unknown>(type: string, field: string, value: unknown, options?: { project?: string }): Promise<T>;
    choices(entry: string, input: string, inputs?: Record<string, unknown>): Promise<BlockChoice[]>;
    /** `type` is the type's id in this panel */
    typeChoices(type: string, options?: { project?: string }): Promise<BlockChoice[]>;
    /** a switched-on flow starts listening for the event, as the Blocks panel's would, until the stop it returns */
    listen(event: string, options?: { project?: string }): () => void;
}


/**
 * A Blocks registry in memory for a panel's tests. Blocks register and run
 * through the same handlers and checks as blocksApi's, and every request
 * and answer goes through JSON as it would over the wire.
 */
export function memoryBlocks(panelId: string, listeners: MemoryBlocksListeners = {}): MemoryBlocks {
    const registered = newRegistered();
    const entries = new Map<string, { handler: HostedBlock["handler"]; schema: BlockSchema | BlockTemplateSchema }>();
    const backend: BlocksHost = {
        register: async (_panel, blocks) => {
            for (const { entry, handler, schema } of blocks) entries.set(entry, { handler, schema: overTheWire(schema) });
        },
        unregister: async (_panel, entry) => {
            if (!entries.delete(entry)) throw new Error(`"${entry}" is not registered`);
        },
        emit: async (_panel, entry, payload) => {
            const slash = entry.indexOf("/");
            const project = slash === -1 ? undefined : entry.slice(0, slash);
            const [kind, ...id] = entry.slice(slash + 1).split(".");
            if (kind === "event") listeners.fired?.(id.join("."), overTheWire(payload ?? {}), project);
            else listeners.changed?.(id.join("."), project);
        },
        listened: (_panel, heard) => {
            hearers.add(heard);
            heard(listenedNow());
            return () => void hearers.delete(heard);
        },
    };
    // the flows listening, by the entry they start from: as many as listen for one entry, as the daemon counts sockets
    const flows = new Map<string, number>();
    const hearers = new Set<(entries: readonly string[]) => void>();
    const listenedNow = () => [...flows.keys()].sort();
    const tellListened = () => {
        for (const heard of [...hearers]) heard(listenedNow());
    };
    // every progress a block says is heard at once, so a test sees each one in order
    // a block's signal aborts with the caller's, as a cancel reaches it through the daemon
    const call = async <T>(entry: string, request: unknown, onProgress?: (done: number) => void, signal: AbortSignal = new AbortController().signal): Promise<T> => {
        const found = entries.get(entry);
        if (!found) throw new Error(`"${entry}" is not registered or unavailable`);
        let settled = false;
        const progress = (done: number) => {
            checkedProgress(done);
            if (!settled) onProgress?.(done);
        };
        try {
            return overTheWire((await found.handler(overTheWire(request), { progress, signal })) as T);
        } finally {
            settled = true;
        }
    };
    return {
        panel: handleFor(panelId, undefined, registered, backend),
        defineProject: async (project) => projectHandle(panelId, project, registered, backend, async () => {}, async () => {
            for (const entry of [...entries.keys()]) if (entry.startsWith(`${project.id}/`)) entries.delete(entry);
        }),
        list: () =>
            [...entries].flatMap(([entry, { schema }]) => {
                if (schema.kind === "template" || (schema as { internal?: boolean }).internal === true) return [];
                const slash = entry.indexOf("/");
                return [{ panelId, entry, ...(slash === -1 ? {} : { project: entry.slice(0, slash) }), schema }];
            }),
        templates: () => [...entries.values()].flatMap(({ schema }) => (schema.kind === "template" ? [{ panelId, template: templateOf(schema) }] : [])),
        run: (command, inputs, options) => call(blockEntry("command", command, options?.project), { inputs: inputs ?? {} }, options?.onProgress, options?.signal),
        read: (value, inputs, options) => call(blockEntry("value", value, options?.project), { inputs: inputs ?? {} }, options?.onProgress, options?.signal),
        property: (type, field, value, options) => call(blockEntry("type", type), { field, value, ...(options?.project ? { project: options.project } : {}) }),
        choices: (entry, input, inputs) => call(entry, { choices: input, ...(inputs ? { inputs } : {}) }),
        typeChoices: (type, options) => call(blockEntry("type", type), { choices: true, ...(options?.project ? { project: options.project } : {}) }),
        listen: (event, options) => {
            const entry = blockEntry("event", event, options?.project);
            flows.set(entry, (flows.get(entry) ?? 0) + 1);
            tellListened();
            let stopped = false;
            return () => {
                if (stopped) return;
                stopped = true;
                const left = flows.get(entry)! - 1;
                if (left === 0) flows.delete(entry);
                else flows.set(entry, left);
                tellListened();
            };
        },
    };
}
