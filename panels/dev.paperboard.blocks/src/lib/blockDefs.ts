// What the registry offers, as Blockly blocks and a toolbox. Types become
// Blockly connection checks, so a socket only takes a value that fits it.
// Each block names its style (blockStyles.ts): a colour, and an icon.
import type { BlockInfo, BlockInputSchema, BlockProjectInfo, BlockSchema } from "@mileniumhq/paperapi";
import { blockEntry, parseTypeRef } from "@mileniumhq/paperapi";
import { CHOICES_FIELD, choiceValue, type ChoicesSource, type EmptyChoice } from "./choicesField";
import { panelStyle, type BlockStyleName } from "./blockStyles";
import { textBlock } from "./textField";
import { secretBlock } from "./secretField";
import { RESULT_SOURCE, RESULTS_GEAR } from "./results";
import { BUILTIN, choiceBlockType, panelOn, parseEntry, propertyBlockType, registryBlockType, splitTypeRef, typeRefOn } from "./names";
import { NEXT_RUN_FIELD, NEXT_RUN_ROW, SCHEDULE_EXTENSION } from "./scheduleFields";
import { t } from "../lang";

type Json = Record<string, unknown>;
type Schema<K extends BlockSchema["kind"]> = Extract<BlockSchema, { kind: K }>;
type Inputs = Record<string, BlockInputSchema>;

/** A custom type's base, by "panel:type". */
export type TypeBases = Map<string, "text" | "number" | "boolean" | "object">;

/**
 * The Blockly checks a type allows: core types use Blockly's own names, so
 * its built-in blocks fit; a custom type is also its base, so text can be
 * typed into a Player socket and a Player reads as text. null takes anything.
 */
export function checksFor(typeRef: string, bases: TypeBases): string[] | null {
    // a type of another computer's panel is a kind of its own, as it's named
    const ref = parseTypeRef(splitTypeRef(typeRef).typeRef);
    if (ref.kind === "list") return ["Array"];
    if (ref.kind === "core") {
        if (ref.name === "any") return null;
        if (ref.name === "number" || ref.name === "timestamp" || ref.name === "duration") return ["Number"];
        if (ref.name === "boolean") return ["Boolean"];
        // an image is a file, and a file may be an image: the panel that takes one checks which
        if (ref.name === "file" || ref.name === "image") return ["File"];
        // a secret gives its text where text goes; its own socket takes only a secret (socketChecksFor)
        if (ref.name === "secret") return ["Secret", "String"];
        return ["String"];
    }
    const base = bases.get(typeRef);
    if (base === "text") return [typeRef, "String"];
    if (base === "number") return [typeRef, "Number"];
    if (base === "boolean") return [typeRef, "Boolean"];
    return [typeRef];
}

/**
 * What a block's socket for this type takes: a secret's takes only a Secret
 * block (or a variable), so a Text block doesn't put a token on the canvas.
 */
function socketChecksFor(typeRef: string, bases: TypeBases): string[] | null {
    const checks = checksFor(typeRef, bases);
    return checks?.includes("Secret") ? ["Secret"] : checks;
}

/**
 * The editable block an empty socket of this type holds, if any: a dropdown
 * of the values its type lists, or the input's default, or an empty one.
 */
function shadowFor(input: BlockInputSchema, bases: TypeBases, listed: Set<string>, empty: EmptyChoice): Json | undefined {
    if (listed.has(input.type)) return { shadow: { type: choiceBlockType(input.type, input.optional ? empty : undefined) } };
    const checks = checksFor(input.type, bases);
    const given = input.default;
    if (!checks) {
        // "any": a default says which editable block fits it
        if (typeof given === "number") return { shadow: { type: "math_number", fields: { NUM: given } } };
        if (typeof given === "boolean") return { shadow: { type: "logic_boolean", fields: { BOOL: given ? "TRUE" : "FALSE" } } };
        if (typeof given === "string") return { shadow: { type: "text", fields: { TEXT: given } } };
        return undefined;
    }
    if (checks.includes("Number")) return { shadow: { type: "math_number", fields: { NUM: typeof given === "number" ? given : 0 } } };
    if (checks.includes("Boolean")) return { shadow: { type: "logic_boolean", fields: { BOOL: given === false ? "FALSE" : "TRUE" } } };
    if (checks.includes("Secret")) return { shadow: { type: BUILTIN.secret, fields: { SECRET: "" } } };
    if (checks.includes("String")) return { shadow: { type: "text", fields: { TEXT: given === undefined ? "" : String(given) } } };
    return undefined;
}

/** Every dropdown whose choices its panel works out, to ask for them up front: a type's in each of its panel's projects too. */
export function choicesSources(entries: BlockInfo[], projects: BlockProjectInfo[] = []): ChoicesSource[] {
    const out: ChoicesSource[] = [];
    for (const { panelId, entry, schema } of entries) {
        if (schema.kind === "type") {
            if (!schema.dynamicChoices || parseEntry(entry).project) continue;
            const typeRef = `${panelId}:${schema.id}`;
            out.push({ typeRef }, ...projects.filter((p) => p.panelId === panelId).map((p) => ({ typeRef, project: p.id })));
            continue;
        }
        if (!("inputs" in schema)) continue;
        for (const [input, def] of Object.entries(schema.inputs ?? {})) if (def.dynamicChoices) out.push({ panelId, entry, input });
    }
    return out;
}

/**
 * Another computer's commands and values, and the types they use, as a project here offers them: each
 * named with that computer (names.ts), as are its projects. A flow here can't start from that computer's
 * events or values changing, so its events and its values' "when it changes" aren't offered.
 */
export function fromComputer(entries: BlockInfo[], projects: BlockProjectInfo[], computer: string): { entries: BlockInfo[]; projects: BlockProjectInfo[] } {
    const on = (typeRef: string) => typeRefOn(typeRef, computer);
    const typed = <T extends { type: string }>(defs: Record<string, T> | undefined) =>
        defs ? Object.fromEntries(Object.entries(defs).map(([key, def]) => [key, { ...def, type: on(def.type) }])) : undefined;
    const withInputs = (inputs: Inputs | undefined) => (inputs ? { inputs: typed(inputs) } : {});
    const offered = entries.flatMap(({ panelId, entry, project, schema }): BlockInfo[] => {
        let made: BlockSchema;
        if (schema.kind === "event") return [];
        if (schema.kind === "type") made = { ...schema, ...(schema.fields ? { fields: typed(schema.fields) } : {}) };
        else if (schema.kind === "command") made = { ...schema, ...withInputs(schema.inputs), ...(schema.output ? { output: on(schema.output) } : {}) };
        else {
            const { changes: _changes, ...value } = schema;
            made = { ...value, type: on(value.type), ...withInputs(value.inputs) };
        }
        return [{ panelId: panelOn(panelId, computer), entry, ...(project !== undefined ? { project } : {}), schema: made }];
    });
    return { entries: offered, projects: projects.map((p) => ({ ...p, panelId: panelOn(p.panelId, computer) })) };
}

/** More sockets than this and a block lists them a row each, so it stays narrow enough to read. */
const MOST_INLINE_SOCKETS = 3;

/** A block's line: its text with each input's socket where its braces were. */
function message(
    name: string,
    text: string | undefined,
    inputs: Inputs,
    bases: TypeBases,
): { message0: string; args0: Json[]; inputsInline?: false } {
    const args: Json[] = [];
    // every input is a socket, so a variable or any block fits it; one with choices holds their dropdown (inputChoiceBlocks)
    const arg = (key: string): Json => ({ type: "input_value", name: key, check: socketChecksFor(inputs[key]!.type, bases) });
    const keys = Object.keys(inputs);
    const message0 = text
        ? text.replace(/\{([^}]+)\}/g, (_m, key: string) => {
              args.push(arg(key));
              return `%${args.length}`;
          })
        : [name, ...keys.map((key) => (args.push(arg(key)), `%${args.length}`))].join(" ");
    // a dropdown reads as a word, so it doesn't count towards the sockets that stack a block's inputs
    const sockets = args.filter((a) => a.type === "input_value" && !inputs[a.name as string]!.choices && !inputs[a.name as string]!.dynamicChoices).length;
    return { message0, args0: args, ...(sockets > MOST_INLINE_SOCKETS ? { inputsInline: false as const } : {}) };
}

/**
 * The dropdown each input with choices starts as: a block in the input's
 * socket, so a variable or any block can take its place.
 */
function inputChoiceBlocks(inputs: Inputs, bases: TypeBases, owner: { panelId: string; entry: string }, style: string): Json[] {
    return Object.entries(inputs)
        .filter(([, input]) => input.choices || input.dynamicChoices)
        .map(([key, input]) => {
            let field: Json;
            const checks = checksFor(input.type, bases);
            // choices that are only suggestions end in "other…", which asks for any value
            const other = input.anyValue ? { other: { kind: checks?.includes("Number") ? "number" : "text", name: input.name } } : {};
            // an optional input's worked-out choices start with leaving it out
            const empty = input.optional ? { empty: "none" } : {};
            // a choice moves only when what it follows changes
            const follows = input.follows ? { follows: input.follows } : {};
            if (input.dynamicChoices) field = { type: CHOICES_FIELD, name: "VALUE", panelId: owner.panelId, entry: owner.entry, input: key, ...other, ...empty, ...follows };
            else {
                // the default first, so a new block starts on it
                const choices = [...input.choices!].sort((a, b) => Number(b.value === input.default) - Number(a.value === input.default));
                const options = choices.map((c) => [c.label, choiceValue(c.value)]);
                field = input.anyValue
                    ? { type: CHOICES_FIELD, name: "VALUE", panelId: owner.panelId, entry: owner.entry, input: key, options, ...other, ...empty }
                    : { type: "field_dropdown", name: "VALUE", options };
            }
            return {
                type: registryBlockType({ kind: "choices", panelId: owner.panelId, entry: owner.entry, key }),
                message0: "%1",
                args0: [field],
                output: checksFor(input.type, bases),
                style,
                tooltip: t("registry.choiceTooltip", { name: input.name }),
            };
        });
}

function hat(type: string, title: ReturnType<typeof message>, tooltip: string, style: string): Json {
    return {
        type,
        message0: title.message0,
        args0: title.args0,
        ...(title.inputsInline === false ? { inputsInline: false } : {}),
        message1: "%1",
        args1: [{ type: "input_statement", name: "DO" }],
        style,
        tooltip,
    };
}

/** The heading over a panel's property blocks. */
export const propertiesCategory = () => t("registry.properties");

/** Where a type's schema is kept with the flows, so a result block's fields outlive its panel being away. */
export function typeSchemaKey(typeRef: string): string {
    return `pb.type|${typeRef}`;
}

/** A name as it reads inside a block's text: lowercase, but "ID" and "URL" stay as they are. */
export function inText(name: string): string {
    return name
        .split(" ")
        .map((word) => (word.length > 1 && word === word.toUpperCase() ? word : word.toLowerCase()))
        .join(" ");
}

/** A type a panel didn't send, called by its id: "dev.x:poll-answer" is "Poll Answer". */
function nameFromRef(typeRef: string): string {
    const id = typeRef.slice(typeRef.indexOf(":") + 1);
    return id.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

export interface Definitions {
    blocks: Json[];
    /** each block's schema, saved with the flows */
    schemas: Record<string, { panelId: string; entry: string; schema: BlockSchema }>;
    /** toolbox entries per section: a panel or project, and a block's category in it */
    sections: { key: string; panelId: string; project?: string; category?: string; categoryIcon?: string; contents: Json[] }[];
    /** each gear: the result blocks a command holds, the whole value first, or the values an event fires with */
    results: Record<string, string[]>;
    /** the other schemas a block needs saved with it, so it can be drawn while its panel is away */
    uses: Record<string, string[]>;
}

/** What defining one registry entry adds to, and what it is. */
interface EntryContext {
    out: Definitions;
    bases: TypeBases;
    /** the types each panel offers, by "panel:type" */
    types: Map<string, BlockInfo>;
    panelId: string;
    entry: string;
    project: string | undefined;
    /** the toolbox section its blocks go in */
    contents: Json[];
    /** the section's hats, in declared order, which go above its other blocks */
    hats: Json[];
    /** keeps the schema a block type was defined from */
    record(type: string): void;
    /** defines the dropdowns its inputs with choices start as, saved with `owner` */
    choiceBlocks(owner: string, inputs: Inputs | undefined): void;
    /** the block as the toolbox lists it, its inputs filled with what they start as */
    toolboxBlock(type: string, inputs: Inputs | undefined, empty?: EmptyChoice): Json;
}

function defineType(c: EntryContext, schema: Schema<"type">): void {
    const { out, bases, panelId, entry, project, contents, record } = c;
    if (!project) out.schemas[typeSchemaKey(`${panelId}:${schema.id}`)] = { panelId, entry, schema };
    if (!project && schema.dynamicChoices) {
        // the dropdown an input of the type starts as; an optional one's first choice leaves it out
        const typeRef = `${panelId}:${schema.id}`;
        for (const empty of [undefined, "none", "any"] as const) {
            const choice = choiceBlockType(typeRef, empty);
            record(choice);
            out.blocks.push({
                type: choice,
                message0: "%1",
                args0: [{ type: CHOICES_FIELD, name: "VALUE", typeRef, ...(empty ? { empty } : {}) }],
                output: checksFor(typeRef, bases),
                style: panelStyle(panelId),
                tooltip: t("registry.typeTooltip", { name: schema.name }),
            });
        }
    }
    // the panel's block reads what needs no project; each project's, what does
    const fields = Object.entries(schema.fields ?? {}).filter(([, f]) => Boolean(f.perProject) === Boolean(project));
    if (!fields.length) return;
    const typeRef = `${panelId}:${schema.id}`;
    const type = propertyBlockType(typeRef, project);
    record(type);
    out.blocks.push({
        type,
        // the type named, so two types' "Name of" read apart
        message0: t("registry.propertyMessage", { type: schema.name }),
        args0: [
            { type: "field_dropdown", name: "FIELD", options: fields.map(([key, f]) => [f.name, key]) },
            { type: "input_value", name: "VALUE", check: checksFor(typeRef, bases) },
        ],
        output: null,
        style: panelStyle(panelId),
        tooltip: t("registry.propertyTooltip", { type: schema.name }),
    });
    contents.push({ kind: "block", type });
}

function defineCommand(c: EntryContext, s: Schema<"command">): void {
    const { out, bases, types, panelId, entry, project, contents, record } = c;
        const type = registryBlockType({ kind: "command", panelId, entry });
    record(type);
    // a command does something, so it's a step; what it gives back is in its gear
    out.blocks.push({
        type,
        ...message(s.name, s.text, (s.inputs ?? {}) as Inputs, bases),
        previousStatement: null,
        nextStatement: null,
        ...(s.output ? { extensions: [RESULTS_GEAR] } : {}),
        style: panelStyle(panelId),
        tooltip: s.dangerous ? t("registry.dangerous", { description: s.description ?? s.name }) : (s.description ?? s.name),
    });
    contents.push(c.toolboxBlock(type, s.inputs as Inputs));
    c.choiceBlocks(type, s.inputs as Inputs);
    if (s.output) {
        const typeInfo = types.get(s.output);
        const typeSchema = typeInfo?.schema as Schema<"type"> | undefined;
        const called = inText(s.outputName ?? typeSchema?.name ?? nameFromRef(s.output));
        const needs = typeInfo ? [typeSchemaKey(s.output)] : [];
        const whole = registryBlockType({ kind: "result", panelId, entry });
        record(whole);
        out.uses[type] = needs;
        out.uses[whole] = [type, ...needs];
        out.blocks.push({
            type: whole,
            message0: called,
            output: checksFor(s.output, bases),
            mutator: RESULT_SOURCE,
            style: panelStyle(panelId),
            tooltip: s.outputOptional ? t("registry.resultMaybeNone", { name: s.name }) : t("registry.result", { name: s.name }),
        });
        const tray = [whole];
        // a field read per project is offered when the command is in one of its type's panel's projects, and read in it
        for (const [key, f] of Object.entries(typeSchema?.fields ?? {})) {
            if (f.perProject && (!project || typeInfo!.panelId !== panelId)) continue;
            const one = registryBlockType({ kind: "result", panelId, entry, key, typeRef: s.output });
            record(one);
            out.uses[one] = [type, ...needs];
            out.blocks.push({
                type: one,
                message0: t("registry.resultField", { result: called, field: inText(f.name) }),
                output: checksFor(f.type, bases),
                mutator: RESULT_SOURCE,
                style: panelStyle(panelId),
                tooltip: t("registry.resultFieldTooltip", { field: f.name, name: s.name }),
            });
            tray.push(one);
        }
        out.results[type] = tray;
    }
}

function defineValue(c: EntryContext, s: Schema<"value">): void {
    const { out, bases, panelId, entry, contents, record } = c;
        const type = registryBlockType({ kind: "value", panelId, entry });
    record(type);
    out.blocks.push({
        type,
        ...message(s.name, s.text, (s.inputs ?? {}) as Inputs, bases),
        output: checksFor(s.type, bases),
        style: panelStyle(panelId),
        tooltip: s.optional ? t("registry.maybeNone", { description: s.description ?? s.name }) : (s.description ?? s.name),
    });
    contents.push(c.toolboxBlock(type, s.inputs as Inputs));
    c.choiceBlocks(type, s.inputs as Inputs);
    if (s.changes) {
        const changes = registryBlockType({ kind: "changes", panelId, entry });
        record(changes);
        out.blocks.push(hat(changes, { message0: t("registry.changes", { name: s.name }), args0: [] }, t("registry.changesTooltip", { name: s.name }), panelStyle(panelId)));
        c.hats.push({ kind: "block", type: changes });
    }
}

function defineEvent(c: EntryContext, s: Schema<"event">): void {
    const { out, bases, panelId, entry, record } = c;
        const type = registryBlockType({ kind: "event", panelId, entry });
    record(type);
    // what it fires with is in its gear, as a command's results are
    const values = Object.entries(s.values ?? {});
    out.blocks.push({
        ...hat(type, message(s.name, s.text, (s.inputs ?? {}) as Inputs, bases), s.description ?? s.name, panelStyle(panelId)),
        ...(values.length ? { extensions: [RESULTS_GEAR] } : {}),
    });
    const tray: string[] = [];
    for (const [key, v] of values) {
        const valueType = registryBlockType({ kind: "event-value", panelId, entry, key });
        record(valueType);
        const said = v.description ?? t("registry.eventValue", { name: v.name, event: s.name });
        out.blocks.push({
            type: valueType,
            message0: v.name,
            output: checksFor(v.type, bases),
            style: panelStyle(panelId),
            tooltip: v.optional ? t("registry.maybeNone", { description: said }) : said,
        });
        tray.push(valueType);
    }
    if (tray.length) out.results[type] = tray;
    c.hats.push(c.toolboxBlock(type, s.inputs as Inputs, "any"));
    c.choiceBlocks(type, s.inputs as Inputs);
}

/**
 * Blockly definitions and toolbox sections for every registry entry. A
 * type with fields read per project gets a property block in each of its
 * panel's `projects` too.
 */
export function registryDefinitions(listed: BlockInfo[], projects: BlockProjectInfo[] = []): Definitions {
    const bases: TypeBases = new Map();
    const types = new Map<string, BlockInfo>();
    // the types whose values their panel lists: an input of one starts as a dropdown of them
    const listing = new Set<string>();
    const entries = [...listed];
    for (const e of listed) {
        if (e.schema.kind !== "type") continue;
        bases.set(`${e.panelId}:${e.schema.id}`, e.schema.base);
        if (!parseEntry(e.entry).project) types.set(`${e.panelId}:${e.schema.id}`, e);
        if (e.schema.dynamicChoices) listing.add(`${e.panelId}:${e.schema.id}`);
        if (parseEntry(e.entry).project || !Object.values(e.schema.fields ?? {}).some((f) => f.perProject)) continue;
        for (const p of projects.filter((p) => p.panelId === e.panelId)) entries.push({ ...e, entry: blockEntry("type", e.schema.id, p.id), project: p.id });
    }
    const out: Definitions = { blocks: [], schemas: {}, sections: [], results: {}, uses: {} };
    const hats = new Map<string, Json[]>();
    const section = (panelId: string, project?: string, category?: string, categoryIcon?: string) => {
        const key = [panelId, project ?? "", category ?? ""].join("\u0000");
        let found = out.sections.find((s) => s.key === key);
        if (!found) {
            found = { key, panelId, ...(project ? { project } : {}), ...(category ? { category } : {}), contents: [] };
            out.sections.push(found);
        }
        // the symbol the panel declared for the category, from any of its blocks
        if (categoryIcon && !found.categoryIcon) found.categoryIcon = categoryIcon;
        if (!hats.has(key)) hats.set(key, []);
        return { contents: found.contents, hats: hats.get(key)! };
    };

    for (const { panelId, entry, schema } of entries) {
        const { project } = parseEntry(entry);
        const c: EntryContext = {
            out,
            bases,
            types,
            panelId,
            entry,
            project,
            // a type's property block sits under Properties, after the panel's own categories, unless the type names its category
            ...section(panelId, project, schema.kind === "type" ? (schema.category ?? propertiesCategory()) : schema.category, schema.categoryIcon),
            record: (type) => {
                out.schemas[type] = { panelId, entry, schema };
            },
            choiceBlocks: (owner, inputs) => {
                for (const block of inputChoiceBlocks(inputs ?? {}, bases, { panelId, entry }, panelStyle(panelId))) {
                    c.record(block.type as string);
                    out.uses[block.type as string] = [owner];
                    out.blocks.push(block);
                }
            },
            toolboxBlock: (type, inputs, empty = "none") => {
                const shadows: Json = {};
                for (const [key, input] of Object.entries(inputs ?? {})) {
                    if (input.choices || input.dynamicChoices) {
                        const choice = registryBlockType({ kind: "choices", panelId, entry, key });
                        shadows[key] = { shadow: { type: choice, ...(input.default !== undefined ? { fields: { VALUE: choiceValue(input.default) } } : {}) } };
                        continue;
                    }
                    const shadow = shadowFor(input, bases, listing, empty);
                    if (shadow) shadows[key] = shadow;
                }
                return { kind: "block", type, ...(Object.keys(shadows).length ? { inputs: shadows } : {}) };
            },
        };
        if (schema.kind === "type") defineType(c, schema);
        else if (schema.kind === "command") defineCommand(c, schema);
        else if (schema.kind === "value") defineValue(c, schema);
        else defineEvent(c, schema);
    }
    for (const s of out.sections) s.contents.unshift(...hats.get(s.key)!);
    return out;
}

const statement = (type: string, message0: string, args0: Json[], tooltip: string, style: BlockStyleName = "loop_blocks"): Json => ({
    type,
    message0,
    args0,
    previousStatement: null,
    nextStatement: null,
    style,
    tooltip,
});
const reporter = (type: string, message0: string, args0: Json[], output: string | null, tooltip: string, style: BlockStyleName): Json => ({
    type,
    message0,
    args0,
    output,
    style,
    tooltip,
    inputsInline: true,
});
const socket = (name: string, check?: string): Json => ({ type: "input_value", name, ...(check ? { check } : {}) });
const dropdown = (name: string, options: [string, string][]): Json => ({ type: "field_dropdown", name, options });
const timeField: Json = { type: "field_input", name: "TIME", text: "00:00", spellcheck: false };

/** A hat that starts on a schedule: its time, a row that says when it next runs, and its steps. */
const scheduleHat = (type: string, message0: string, args0: Json[], tooltip: string): Json => ({
    type,
    message0,
    args0,
    message1: "%1 %2",
    args1: [{ type: "field_label", name: NEXT_RUN_FIELD, text: "" }, { type: "input_dummy", name: NEXT_RUN_ROW }],
    message2: "%1",
    args2: [{ type: "input_statement", name: "DO" }],
    style: "event_blocks",
    tooltip,
    extensions: [SCHEDULE_EXTENSION],
});


/** This panel's own blocks, beside Blockly's. */
export const builtinBlocks = (): Json[] => [
    textBlock(),
    secretBlock(),
    hat(BUILTIN.onRun, { message0: t("builtins.onRun.message"), args0: [] }, t("builtins.onRun.tooltip"), "event_blocks"),
    scheduleHat(
        BUILTIN.every,
        t("builtins.every.message"),
        [
            { type: "field_number", name: "EVERY", value: 5, min: 1, precision: 1 },
            dropdown("UNIT", [
                [t("builtins.every.minutes"), "MINUTES"],
                [t("builtins.every.hours"), "HOURS"],
                [t("builtins.every.seconds"), "SECONDS"],
            ]),
        ],
        t("builtins.every.tooltip"),
    ),
    scheduleHat(BUILTIN.everyDay, t("builtins.everyDay.message"), [timeField], t("builtins.everyDay.tooltip")),
    scheduleHat(
        BUILTIN.onDays,
        t("builtins.onDays.message"),
        [
            dropdown("DAYS", [
                [t("builtins.onDays.weekdays"), "WEEKDAYS"],
                [t("builtins.onDays.weekends"), "WEEKENDS"],
                [t("builtins.onDays.mondays"), "MON"],
                [t("builtins.onDays.tuesdays"), "TUE"],
                [t("builtins.onDays.wednesdays"), "WED"],
                [t("builtins.onDays.thursdays"), "THU"],
                [t("builtins.onDays.fridays"), "FRI"],
                [t("builtins.onDays.saturdays"), "SAT"],
                [t("builtins.onDays.sundays"), "SUN"],
            ]),
            timeField,
        ],
        t("builtins.onDays.tooltip"),
    ),
    {
        type: BUILTIN.forEachAt,
        message0: t("builtins.forEachAt.message"),
        args0: [
            { type: "field_variable", name: "ITEM", variable: t("builtins.forEachAt.item") },
            { type: "field_variable", name: "AT", variable: t("builtins.forEachAt.position") },
            socket("LIST", "Array"),
        ],
        message1: "%1",
        args1: [{ type: "input_statement", name: "DO" }],
        previousStatement: null,
        nextStatement: null,
        style: "loop_blocks",
        tooltip: t("builtins.forEachAt.tooltip"),
    },
    statement(BUILTIN.wait, t("builtins.wait.message"), [socket("SECONDS", "Number")], t("builtins.wait.tooltip")),
    statement(BUILTIN.waitUntil, t("builtins.waitUntil.message"), [socket("BOOL", "Boolean")], t("builtins.waitUntil.tooltip")),
    statement(BUILTIN.log, t("builtins.log.message"), [socket("TEXT")], t("builtins.log.tooltip")),
    statement(BUILTIN.stop, t("builtins.stop.message"), [], t("builtins.stop.tooltip")),
    statement(BUILTIN.fail, t("builtins.fail.message"), [socket("MESSAGE", "String")], t("builtins.fail.tooltip")),
    {
        type: BUILTIN.attempt,
        message0: t("builtins.attempt.try"),
        args0: [{ type: "input_dummy" }],
        message1: "%1",
        args1: [{ type: "input_statement", name: "DO" }],
        message2: t("builtins.attempt.ifFails"),
        args2: [{ type: "input_dummy" }],
        message3: "%1",
        args3: [{ type: "input_statement", name: "CATCH" }],
        previousStatement: null,
        nextStatement: null,
        style: "loop_blocks",
        tooltip: t("builtins.attempt.tooltip"),
    },
    reporter(BUILTIN.errorMessage, t("builtins.errorMessage.message"), [], "String", t("builtins.errorMessage.tooltip"), "loop_blocks"),
    reporter(BUILTIN.hasValue, t("builtins.hasValue.message"), [socket("VALUE")], "Boolean", t("builtins.hasValue.tooltip"), "logic_blocks"),
    reporter(
        BUILTIN.textTest,
        t("builtins.textTest.message"),
        [
            socket("TEXT", "String"),
            dropdown("OP", [
                [t("builtins.textTest.contains"), "CONTAINS"],
                [t("builtins.textTest.startsWith"), "STARTS"],
                [t("builtins.textTest.endsWith"), "ENDS"],
            ]),
            socket("PART", "String"),
        ],
        "Boolean",
        t("builtins.textTest.tooltip"),
        "text_blocks",
    ),
    reporter(BUILTIN.regexTest, t("builtins.regexTest.message"), [socket("TEXT", "String"), socket("PATTERN", "String")], "Boolean", t("builtins.regexTest.tooltip"), "text_blocks"),
    reporter(BUILTIN.regexFind, t("builtins.regexFind.message"), [socket("PATTERN", "String"), socket("TEXT", "String")], "String", t("builtins.regexFind.tooltip"), "text_blocks"),
    reporter(BUILTIN.toNumber, t("builtins.toNumber.message"), [socket("TEXT", "String")], "Number", t("builtins.toNumber.tooltip"), "text_blocks"),
    reporter(
        BUILTIN.base64,
        t("builtins.base64.message"),
        [
            dropdown("MODE", [
                [t("builtins.base64.encode"), "ENCODE"],
                [t("builtins.base64.decode"), "DECODE"],
            ]),
            socket("TEXT", "String"),
        ],
        "String",
        t("builtins.base64.tooltip"),
        "text_blocks",
    ),
    reporter(BUILTIN.randomId, t("builtins.randomId.message"), [], "String", t("builtins.randomId.tooltip"), "math_blocks"),
    reporter(BUILTIN.jsonParse, t("builtins.jsonParse.message"), [socket("TEXT", "String")], null, t("builtins.jsonParse.tooltip"), "web_blocks"),
    reporter(BUILTIN.jsonText, t("builtins.jsonText.message"), [socket("VALUE")], "String", t("builtins.jsonText.tooltip"), "web_blocks"),
    reporter(BUILTIN.getKey, t("builtins.getKey.message"), [socket("KEY", "String"), socket("OBJECT")], null, t("builtins.getKey.tooltip"), "web_blocks"),
    reporter(BUILTIN.now, t("builtins.now.message"), [], "Number", t("builtins.now.tooltip"), "time_blocks"),
    reporter(
        BUILTIN.timeFormat,
        t("builtins.timeFormat.message"),
        [
            socket("TIME", "Number"),
            dropdown("FORMAT", [
                [t("builtins.timeFormat.dateTime"), "DATETIME"],
                [t("builtins.timeFormat.date"), "DATE"],
                [t("builtins.timeFormat.time"), "TIME"],
                [t("builtins.timeFormat.weekday"), "WEEKDAY"],
                [t("builtins.timeFormat.iso"), "ISO"],
            ]),
        ],
        "String",
        t("builtins.timeFormat.tooltip"),
        "time_blocks",
    ),
    reporter(
        BUILTIN.timePart,
        t("builtins.timePart.message"),
        [
            dropdown("PART", [
                [t("builtins.timePart.year"), "YEAR"],
                [t("builtins.timePart.month"), "MONTH"],
                [t("builtins.timePart.day"), "DAY"],
                [t("builtins.timePart.hour"), "HOUR"],
                [t("builtins.timePart.minute"), "MINUTE"],
                [t("builtins.timePart.second"), "SECOND"],
            ]),
            socket("TIME", "Number"),
        ],
        "Number",
        t("builtins.timePart.tooltip"),
        "time_blocks",
    ),
    reporter(
        BUILTIN.timeAdd,
        t("builtins.timeAdd.message"),
        [
            socket("AMOUNT", "Number"),
            dropdown("UNIT", [
                [t("builtins.timeAdd.seconds"), "SECONDS"],
                [t("builtins.timeAdd.minutes"), "MINUTES"],
                [t("builtins.timeAdd.hours"), "HOURS"],
                [t("builtins.timeAdd.days"), "DAYS"],
            ]),
            socket("TIME", "Number"),
        ],
        "Number",
        t("builtins.timeAdd.tooltip"),
        "time_blocks",
    ),
    reporter(
        BUILTIN.webGet,
        t("builtins.webGet.message"),
        [
            socket("URL", "String"),
            dropdown("AS", [
                [t("builtins.webGet.text"), "TEXT"],
                [t("builtins.webGet.json"), "JSON"],
                [t("builtins.webGet.file"), "FILE"],
            ]),
        ],
        null,
        t("builtins.webGet.tooltip"),
        "web_blocks",
    ),
    reporter(
        BUILTIN.webPost,
        t("builtins.webPost.message"),
        [
            socket("BODY"),
            socket("URL", "String"),
            dropdown("AS", [
                [t("builtins.webPost.json"), "JSON"],
                [t("builtins.webPost.text"), "TEXT"],
            ]),
        ],
        null,
        t("builtins.webPost.tooltip"),
        "web_blocks",
    ),
    reporter(
        BUILTIN.textPad,
        t("builtins.textPad.message"),
        [
            socket("TEXT", "String"),
            socket("LENGTH", "Number"),
            dropdown("SIDE", [
                [t("builtins.textPad.start"), "START"],
                [t("builtins.textPad.end"), "END"],
            ]),
            socket("WITH", "String"),
        ],
        "String",
        t("builtins.textPad.tooltip"),
        "text_blocks",
    ),
    reporter(
        BUILTIN.numberFormat,
        t("builtins.numberFormat.message"),
        [
            socket("NUMBER", "Number"),
            socket("DECIMALS", "Number"),
            dropdown("GROUPING", [
                [t("builtins.numberFormat.grouped"), "GROUPED"],
                [t("builtins.numberFormat.plain"), "PLAIN"],
            ]),
        ],
        "String",
        t("builtins.numberFormat.tooltip"),
        "text_blocks",
    ),
    { ...statement(BUILTIN.dataSet, t("builtins.dataSet.message"), [socket("KEY", "String"), socket("VALUE")], t("builtins.dataSet.tooltip"), "data_blocks"), inputsInline: true },
    reporter(BUILTIN.dataGet, t("builtins.dataGet.message"), [socket("KEY", "String"), socket("DEFAULT")], null, t("builtins.dataGet.tooltip"), "data_blocks"),
    { ...statement(BUILTIN.dataChange, t("builtins.dataChange.message"), [socket("KEY", "String"), socket("BY", "Number")], t("builtins.dataChange.tooltip"), "data_blocks"), inputsInline: true },
    reporter(BUILTIN.dataHas, t("builtins.dataHas.message"), [socket("KEY", "String")], "Boolean", t("builtins.dataHas.tooltip"), "data_blocks"),
    statement(BUILTIN.dataDelete, t("builtins.dataDelete.message"), [socket("KEY", "String")], t("builtins.dataDelete.tooltip"), "data_blocks"),
    reporter(BUILTIN.dataKeys, t("builtins.dataKeys.message"), [], "Array", t("builtins.dataKeys.tooltip"), "data_blocks"),
];

/** What an empty text socket of a built-in block says goes in it: its type. */
export function builtinPlaceholder(input: string | null): string {
    switch (input) {
        case "URL":
            return t("builtins.placeholders.url");
        case "PATTERN":
            return t("builtins.placeholders.pattern");
        case "KEY":
            return t("builtins.placeholders.key");
        case "DELIM":
            return t("builtins.placeholders.separator");
        default:
            return t("builtins.placeholders.text");
    }
}

const num = (n: number) => ({ shadow: { type: "math_number", fields: { NUM: n } } });
const txt = (words: string) => ({ shadow: { type: "text", fields: { TEXT: words } } });
const b = (type: string, inputs?: Json, extra: Json = {}): Json => ({ kind: "block", type, ...(inputs ? { inputs } : {}), ...extra });

/** The Library's built-in sections, by the name the block styles know them by (blockStyles.ts). */
export type BuiltinSection = "Flow" | "Logic" | "Math" | "Text" | "Lists" | "Data" | "Time" | "Web" | "Variables" | "Functions";

/** What a built-in section is called in the Library. */
export function builtinSectionName(id: BuiltinSection): string {
    switch (id) {
        case "Flow":
            return t("builtins.sections.flow");
        case "Logic":
            return t("builtins.sections.logic");
        case "Math":
            return t("builtins.sections.math");
        case "Text":
            return t("builtins.sections.text");
        case "Lists":
            return t("builtins.sections.lists");
        case "Data":
            return t("builtins.sections.data");
        case "Time":
            return t("builtins.sections.time");
        case "Web":
            return t("builtins.sections.web");
        case "Variables":
            return t("builtins.sections.variables");
        case "Functions":
            return t("builtins.sections.functions");
    }
}

/** The built-in blocks the interpreter runs, by section. */
export const BUILTIN_SECTIONS: { id: BuiltinSection; icon: string; contents: Json[]; custom?: string }[] = [
    {
        id: "Flow",
        icon: "alt_route",
        contents: [
            b(BUILTIN.onRun),
            b(BUILTIN.wait, { SECONDS: num(1) }),
            b(BUILTIN.waitUntil),
            b(BUILTIN.log, { TEXT: txt("") }),
            b("controls_if"),
            b("controls_repeat_ext", { TIMES: num(10) }),
            b("controls_whileUntil"),
            b("controls_forEach"),
            b(BUILTIN.forEachAt),
            b("controls_flow_statements"),
            b(BUILTIN.attempt),
            b(BUILTIN.errorMessage),
            b(BUILTIN.fail, { MESSAGE: txt("") }),
            b(BUILTIN.stop),
        ],
    },
    {
        id: "Logic",
        icon: "rule",
        contents: [...["logic_compare", "logic_operation", "logic_negate", "logic_boolean", "logic_ternary"].map((type) => b(type)), b(BUILTIN.hasValue)],
    },
    {
        id: "Math",
        icon: "calculate",
        contents: [
            b("math_number", undefined, { fields: { NUM: 0 } }),
            b("math_arithmetic", { A: num(1), B: num(1) }),
            b("math_single", { NUM: num(9) }),
            b("math_round", { NUM: num(3.1) }),
            b("math_modulo", { DIVIDEND: num(64), DIVISOR: num(10) }),
            b("math_constrain", { VALUE: num(50), LOW: num(1), HIGH: num(100) }),
            b("math_number_property", { NUMBER_TO_CHECK: num(0) }),
            b("math_on_list"),
            b("math_random_int", { FROM: num(1), TO: num(100) }),
            b("math_random_float"),
            b(BUILTIN.randomId),
        ],
    },
    {
        id: "Text",
        icon: "format_quote",
        contents: [
            b("text"),
            b(BUILTIN.secret),
            b("text_join"),
            b("text_length", { VALUE: txt("") }),
            b("text_isEmpty", { VALUE: txt("") }),
            b(BUILTIN.textTest, { TEXT: txt(""), PART: txt("") }),
            b("text_indexOf", { FIND: txt("") }),
            b("text_charAt"),
            b("text_getSubstring"),
            b("text_changeCase", { TEXT: txt("") }),
            b("text_trim", { TEXT: txt("") }),
            b("text_replace", { FROM: txt(""), TO: txt(""), TEXT: txt("") }),
            b("text_count", { SUB: txt(""), TEXT: txt("") }),
            b("text_reverse", { TEXT: txt("") }),
            b(BUILTIN.toNumber, { TEXT: txt("") }),
            b(BUILTIN.textPad, { TEXT: txt(""), LENGTH: num(3), WITH: txt("0") }),
            b(BUILTIN.numberFormat, { NUMBER: num(1234.5), DECIMALS: num(2) }),
            b(BUILTIN.regexTest, { TEXT: txt(""), PATTERN: txt("") }),
            b(BUILTIN.regexFind, { PATTERN: txt(""), TEXT: txt("") }),
            b(BUILTIN.base64, { TEXT: txt("") }),
        ],
    },
    {
        id: "Lists",
        icon: "format_list_bulleted",
        contents: [
            b("lists_create_empty"),
            b("lists_create_with"),
            b("lists_repeat", { NUM: num(5) }),
            b("lists_length"),
            b("lists_isEmpty"),
            b("lists_indexOf"),
            b("lists_getIndex"),
            b("lists_setIndex"),
            b("lists_getSublist"),
            b("lists_split", { DELIM: txt(",") }),
            b("lists_sort"),
            b("lists_reverse"),
        ],
    },
    {
        id: "Data",
        icon: "database",
        contents: [
            b(BUILTIN.dataSet, { KEY: txt(""), VALUE: txt("") }),
            b(BUILTIN.dataGet, { KEY: txt(""), DEFAULT: num(0) }),
            b(BUILTIN.dataChange, { KEY: txt(""), BY: num(1) }),
            b(BUILTIN.dataHas, { KEY: txt("") }),
            b(BUILTIN.dataDelete, { KEY: txt("") }),
            b(BUILTIN.dataKeys),
        ],
    },
    {
        id: "Time",
        icon: "schedule",
        contents: [
            b(BUILTIN.every),
            b(BUILTIN.everyDay),
            b(BUILTIN.onDays),
            b(BUILTIN.now),
            b(BUILTIN.timeFormat, { TIME: { block: { type: BUILTIN.now } } }),
            b(BUILTIN.timePart, { TIME: { block: { type: BUILTIN.now } } }),
            b(BUILTIN.timeAdd, { AMOUNT: num(1), TIME: { block: { type: BUILTIN.now } } }),
        ],
    },
    {
        id: "Web",
        icon: "language",
        contents: [
            b(BUILTIN.webGet, { URL: txt("") }),
            b(BUILTIN.webPost, { URL: txt("") }),
            b(BUILTIN.jsonParse, { TEXT: txt("") }),
            b(BUILTIN.jsonText),
            b(BUILTIN.getKey, { KEY: txt("") }),
        ],
    },
    { id: "Variables", icon: "data_object", contents: [], custom: "VARIABLE" },
    { id: "Functions", icon: "function", contents: [], custom: "PROCEDURE" },
];
