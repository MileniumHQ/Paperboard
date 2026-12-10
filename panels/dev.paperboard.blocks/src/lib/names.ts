// How a registry entry becomes a Blockly block type, and back. The page
// defines blocks under these names and the service runs them by the same
// names, so nothing else has to be stored to know what a block is.
//
//   pb.command|<panel>|<entry>         a command: a step
//   pb.result|<panel>|<entry>          what a command gave back, from its gear
//   pb.result|<panel>|<entry>|<field>|<panel>:<type>  one field of it: the type it gave back, named
//   pb.value|<panel>|<entry>           a value
//   pb.changes|<panel>|<entry>         "when <value> changes": the entry is the value's
//   pb.event|<panel>|<entry>           an event's hat
//   pb.event-value|<panel>|<entry>|<key>  one value an event fires with
//   pb.choices|<panel>|<entry>|<input>  the dropdown an input with choices starts as
//   pb.property|<panel>:<type>         "[field] of [value]" for a type
//   pb.property|<panel>:<type>|<project>  the same, for the fields read in a project
//   pb.choice|<panel>:<type>           a dropdown of the values a type lists
//   pb.choice|<panel>:<type>|<none|any>  the same, for an optional input
//
// An entry is "kind.id" or "project/kind.id" (PaperAPI's blockEntry).
//
// A project runs on one computer, and a block of a panel there names the
// panel by its id. A command or value of another paired computer names it
// with that computer too, "<panel>@<computer>", in the block's type and in
// every type it reads or gives ("<panel>@<computer>:<type>"): a value from
// there only fits a socket that runs there. The computer is split back off
// only where a block is called, drawn or asked for its choices.

export type RegistryBlockKind = "command" | "result" | "value" | "changes" | "event" | "event-value" | "choices";

export interface RegistryBlockName {
    kind: RegistryBlockKind;
    panelId: string;
    entry: string;
    /** event-value: which value; result: which field, if one; choices: which input */
    key?: string;
    /** result with a key: the type ("panel:type") the command gave back, which has the field */
    typeRef?: string;
}

const PREFIX = "pb.";

export function registryBlockType(name: RegistryBlockName): string {
    return [`${PREFIX}${name.kind}`, name.panelId, name.entry, ...(name.key !== undefined ? [name.key] : []), ...(name.typeRef !== undefined ? [name.typeRef] : [])].join("|");
}

export function propertyBlockType(typeRef: string, project?: string): string {
    return [`${PREFIX}property`, typeRef, ...(project ? [project] : [])].join("|");
}

/** The registry block a type names, or null for a built-in or property block. */
export function parseRegistryBlockType(type: string): RegistryBlockName | null {
    if (!type.startsWith(PREFIX)) return null;
    const [head, panelId, entry, key, typeRef, ...rest] = type.split("|");
    const kind = head!.slice(PREFIX.length);
    if (!["command", "result", "value", "changes", "event", "event-value", "choices"].includes(kind) || !panelId || !entry || rest.length) return null;
    if (kind === "result") {
        // a field names the type that has it; the whole value names neither
        if ((key === undefined) !== (typeRef === undefined) || key === "" || typeRef === "") return null;
    } else if ((kind === "event-value" || kind === "choices") !== (key !== undefined) || key === "" || typeRef !== undefined) return null;
    return { kind: kind as RegistryBlockKind, panelId, entry, ...(key !== undefined ? { key } : {}), ...(typeRef !== undefined ? { typeRef } : {}) };
}

export function choiceBlockType(typeRef: string, empty?: "none" | "any"): string {
    return [`${PREFIX}choice`, typeRef, ...(empty ? [empty] : [])].join("|");
}

/** The type a dropdown block lists the values of, and what it says for none, or null. */
export function parseChoiceBlockType(type: string): { typeRef: string; empty?: "none" | "any" } | null {
    const [head, typeRef, empty, ...rest] = type.split("|");
    if (head !== `${PREFIX}choice` || !typeRef || rest.length || (empty !== undefined && empty !== "none" && empty !== "any")) return null;
    return { typeRef, ...(empty ? { empty } : {}) };
}

/** The type ("panel:type") a property block reads, and the project it reads in, or null. */
export function parsePropertyBlockType(type: string): { typeRef: string; project?: string } | null {
    const [head, typeRef, project, ...rest] = type.split("|");
    if (head !== `${PREFIX}property` || !typeRef || rest.length || project === "") return null;
    return { typeRef, ...(project ? { project } : {}) };
}

/** What an entry is: its project, kind and id. */
export function parseEntry(entry: string): { project?: string; kind: string; id: string } {
    const slash = entry.indexOf("/");
    const project = slash === -1 ? undefined : entry.slice(0, slash);
    const rest = slash === -1 ? entry : entry.slice(slash + 1);
    const dot = rest.indexOf(".");
    return { ...(project ? { project } : {}), kind: rest.slice(0, dot), id: rest.slice(dot + 1) };
}

const ON = "@";
// what a computer's id never holds: the marks names are put together with, and spaces
const NOT_IN_COMPUTER = /[@|:<>/\s]/;

function checkComputer(computer: string, named: string): string {
    if (!computer || NOT_IN_COMPUTER.test(computer)) throw new Error(`${named} doesn't name a computer it can be run on`);
    return computer;
}

/** A panel as a block names it: with its computer when that isn't the project's. */
export function panelOn(panelId: string, computer: string | undefined): string {
    if (panelId.includes(ON)) throw new Error(`${panelId} already names its computer`);
    return computer ? `${panelId}${ON}${checkComputer(computer, `${panelId}${ON}${computer}`)}` : panelId;
}

/** A panel a block names, and the computer it is on when that isn't the project's. */
export function splitPanel(named: string): { panelId: string; computer?: string } {
    const at = named.indexOf(ON);
    if (at === -1) return { panelId: named };
    if (at === 0) throw new Error(`${named} names no panel before its "${ON}"`);
    return { panelId: named.slice(0, at), computer: checkComputer(named.slice(at + 1), named) };
}

// a custom type's panel, in a type ("panel:type", or a list of one), and the computer it names
const TYPE_PANEL = /([a-z0-9][a-z0-9.-]*)(@[^:<>|]*)?:/g;

/** A type as a block on that computer names it: every custom type in it with its panel's computer. */
export function typeRefOn(typeRef: string, computer: string | undefined): string {
    if (!computer) return typeRef;
    return typeRef.replace(TYPE_PANEL, (_all, panelId: string, named: string | undefined) => {
        if (named !== undefined) throw new Error(`${typeRef} already names its computer`);
        return `${panelOn(panelId, computer)}:`;
    });
}

/** A type as its panel names it, and the computer it is on when that isn't the project's. */
export function splitTypeRef(typeRef: string): { typeRef: string; computer?: string } {
    let computer: string | undefined;
    const plain = typeRef.replace(TYPE_PANEL, (_all, panelId: string, named: string | undefined) => {
        if (named !== undefined) {
            const on = checkComputer(named.slice(ON.length), typeRef);
            if (computer !== undefined && computer !== on) throw new Error(`${typeRef} names two computers`);
            computer = on;
        }
        return `${panelId}:`;
    });
    if (plain.includes(ON)) throw new Error(`${typeRef} doesn't name a computer it can be run on`);
    return { typeRef: plain, ...(computer ? { computer } : {}) };
}

// where saved flows name a panel or a type: a block's type, and a schema's panel and the types it takes and gives
const NAMING_KEYS = new Set(["type", "output", "panelId"]);

/**
 * Flows as a project on `computer` holds them: a block that names that computer (a flow made on
 * another one, then restored or imported here) is one of its own, and named as one. Only names
 * are changed, never what a person typed.
 */
export function onItsComputer<T extends { workspace: unknown; schemas: Record<string, unknown> }>(flows: T, computer: string): T {
    checkComputer(computer, computer);
    const own = new RegExp(`(?<=[a-z0-9])${ON}${computer.replace(/[.*+?^${}()[\]\\-]/g, "\\$&")}(?=[:|]|$)`, "g");
    const named = (value: unknown, key?: string): unknown => {
        if (typeof value === "string") return key !== undefined && NAMING_KEYS.has(key) ? value.replace(own, "") : value;
        if (Array.isArray(value)) return value.map((inner) => named(inner));
        if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([inner, held]) => [inner, named(held, inner)]));
        return value;
    };
    return {
        ...flows,
        workspace: named(flows.workspace),
        schemas: Object.fromEntries(Object.entries(flows.schemas).map(([type, saved]) => [type.replace(own, ""), named(saved)])),
    };
}

/** The computer a block runs on when that isn't the project's: a panel's block of another computer, or undefined. */
export function computerOfBlock(type: string): string | undefined {
    const registry = parseRegistryBlockType(type);
    if (registry) return splitPanel(registry.panelId).computer;
    const typed = parsePropertyBlockType(type) ?? parseChoiceBlockType(type);
    return typed ? splitTypeRef(typed.typeRef).computer : undefined;
}

/** Built-in blocks this panel adds beside Blockly's own. */
export const BUILTIN = {
    onRun: "pb_on_run",
    wait: "pb_wait",
    log: "pb_log",
    waitUntil: "pb_wait_until",
    stop: "pb_stop",
    fail: "pb_fail",
    attempt: "pb_try",
    errorMessage: "pb_error_message",
    hasValue: "pb_has_value",
    textTest: "pb_text_test",
    regexTest: "pb_regex_test",
    regexFind: "pb_regex_find",
    toNumber: "pb_to_number",
    base64: "pb_base64",
    randomId: "pb_random_id",
    jsonParse: "pb_json_parse",
    jsonText: "pb_json_text",
    getKey: "pb_get_key",
    now: "pb_now",
    timeFormat: "pb_time_format",
    timePart: "pb_time_part",
    timeAdd: "pb_time_add",
    webGet: "pb_web_get",
    webPost: "pb_web_post",
    every: "pb_every",
    everyDay: "pb_every_day",
    onDays: "pb_on_days",
    dataSet: "pb_data_set",
    dataGet: "pb_data_get",
    dataDelete: "pb_data_delete",
    dataHas: "pb_data_has",
    dataKeys: "pb_data_keys",
    dataChange: "pb_data_change",
    textPad: "pb_text_pad",
    numberFormat: "pb_number_format",
    forEachAt: "pb_for_each_at",
    secret: "pb_secret",
} as const;
