// What a panel declares beyond a plain block: choices worked out on demand
// and fields read in a project. Each goes through a real (headless) Blockly
// load and save, and through the interpreter, so what the editor shows is what runs.
import { beforeAll, describe, expect, test } from "bun:test";
import * as Blockly from "blockly";
import type { BlockInfo } from "@mileniumhq/paperapi";
import { builtinBlocks, choicesSources, propertiesCategory, registryDefinitions } from "../src/lib/blockDefs";
import { followInputs, refreshChoices, registerChoicesField } from "../src/lib/choicesField";
import { runHat, type Host } from "../src/lib/interpreter";
import { BUILTIN, propertyBlockType, registryBlockType } from "../src/lib/names";
import { block, saved, steps, top } from "./helpers/workspace";
import { memoryData } from "./helpers/data";

const GAME = "dev.test.extras";
const PLAYER = `${GAME}:player`;

const ENTRIES = [
    {
        panelId: GAME,
        entry: "type.player",
        schema: {
            kind: "type",
            id: "player",
            name: "Player",
            base: "text",
            fields: { name: { type: "text", name: "Name", resolved: true }, online: { type: "boolean", name: "Online", resolved: true, perProject: true } },
        },
    },
    { panelId: GAME, entry: "type.world", schema: { kind: "type", id: "world", name: "World", base: "object", fields: { name: { type: "text", name: "Name" } } } },
    {
        panelId: GAME,
        entry: "s1/command.warp",
        project: "s1",
        schema: {
            kind: "command",
            id: "warp",
            name: "Warp",
            text: "Warp to {world} {times} times, {mode}",
            inputs: {
                world: { type: "text", name: "World", dynamicChoices: true },
                times: { type: "number", name: "Times", default: 3 },
                mode: { type: "text", name: "Mode", default: "fast", choices: [{ label: "Slow", value: "slow" }, { label: "Fast", value: "fast" }] },
            },
        },
    },
] as BlockInfo[];
const PROJECTS = [
    { panelId: GAME, id: "s1", name: "Survival" },
    { panelId: GAME, id: "s2", name: "Creative" },
];

const WARP = registryBlockType({ kind: "command", panelId: GAME, entry: "s1/command.warp" });
const WARP_WORLD = registryBlockType({ kind: "choices", panelId: GAME, entry: "s1/command.warp", key: "world" });
const WARP_MODE = registryBlockType({ kind: "choices", panelId: GAME, entry: "s1/command.warp", key: "mode" });
const pick = (type: string, value: string) => ({ shadow: { type, fields: { VALUE: value } } });

let worlds = [{ label: "Overworld", value: "world" }];
const defs = registryDefinitions(ENTRIES, PROJECTS);

beforeAll(() => {
    registerChoicesField({ fetch: async () => worlds, report: (message) => { throw new Error(message); }, prompt: () => { throw new Error("nothing asks here"); } });
    // the built-ins may already be defined by another test file
    Blockly.common.defineBlocksWithJsonArray([...builtinBlocks().filter((b) => !Blockly.Blocks[b.type as string]), ...defs.blocks]);
});

function host(calls: unknown[][], logs: string[]): Host {
    return {
        signal: new AbortController().signal,
        run: async (_panelId, entry, inputs) => void calls.push(["run", entry, inputs]),
        read: async () => null,
        property: async (typeRef, field, value, project) => {
            calls.push(["property", typeRef, field, value, project]);
            return field === "online" ? true : String(value);
        },
        log: (message) => void logs.push(message),
        release: async () => undefined,
        secret: async () => {
            throw new Error("no secrets here");
        },
        readSecret: async () => {
            throw new Error("no secrets here");
        },
        data: memoryData(),
    };
}

describe("choices worked out on demand", () => {
    test("the dropdown offers what the panel answers, and a saved choice it no longer offers stays as saved", async () => {
        expect(choicesSources(ENTRIES)).toEqual([{ panelId: GAME, entry: "s1/command.warp", input: "world" }]);
        await refreshChoices(choicesSources(ENTRIES)[0]!);
        const ws = new Blockly.Workspace();
        try {
            const world = Blockly.serialization.blocks.append({ type: WARP_WORLD, fields: { VALUE: '"world"' } }, ws);
            const field = world.getField("VALUE") as Blockly.FieldDropdown;
            expect(field.getOptions(false)).toEqual([["Overworld", '"world"']]);
            // the panel lost the world: a flow that picked it keeps it, and running says it's gone
            worlds = [{ label: "Nether", value: "nether" }];
            await refreshChoices(choicesSources(ENTRIES)[0]!);
            const kept = Blockly.serialization.blocks.append({ type: WARP_WORLD, fields: { VALUE: '"world"' } }, ws);
            expect(kept.getFieldValue("VALUE")).toBe('"world"');
            expect((kept.getField("VALUE") as Blockly.FieldDropdown).getOptions(false)).toEqual([["Nether", '"nether"'], ["world", '"world"']]);
        } finally {
            ws.dispose();
        }
    });

    test("the run gets the choice as its value; an input with no block is left for the panel to default", async () => {
        const ws = saved([{ type: BUILTIN.onRun, inputs: { DO: steps({ type: WARP, inputs: { world: pick(WARP_WORLD, '"nether"'), mode: pick(WARP_MODE, '"slow"') } }) } }]);
        const calls: unknown[][] = [];
        await runHat(top(ws, BUILTIN.onRun), null, ws, host(calls, []));
        expect(calls).toEqual([["run", "s1/command.warp", { world: "nether", mode: "slow" }]]);
    });
});

describe("fields read in a project", () => {
    test("each project gets its own property block for them; the panel's keeps the rest, named by type", () => {
        const panelBlock = defs.blocks.find((b) => b.type === propertyBlockType(PLAYER))!;
        expect(panelBlock.message0).toBe("%1 of Player %2");
        expect((panelBlock.args0 as { options?: unknown }[])[0]!.options).toEqual([["Name", "name"]]);
        for (const project of ["s1", "s2"]) {
            const projectBlock = defs.blocks.find((b) => b.type === propertyBlockType(PLAYER, project))!;
            expect((projectBlock.args0 as { options?: unknown }[])[0]!.options).toEqual([["Online", "online"]]);
            expect(defs.sections.find((s) => s.project === project && s.category === propertiesCategory())!.contents).toContainEqual({ kind: "block", type: propertyBlockType(PLAYER, project) });
        }
        // a type with no per-project field gets no project blocks
        expect(defs.blocks.some((b) => String(b.type).startsWith(`${propertyBlockType(`${GAME}:world`)}|`))).toBe(false);
    });

    test("the run asks in the block's project", async () => {
        const ws = saved([
            {
                type: BUILTIN.onRun,
                inputs: {
                    DO: steps({ type: BUILTIN.log, inputs: { TEXT: block(propertyBlockType(PLAYER, "s2"), { fields: { FIELD: "online" }, inputs: { VALUE: { shadow: { type: "text", fields: { TEXT: "ashsmirks" } } } } }) } }),
                },
            },
        ]);
        const calls: unknown[][] = [];
        const logs: string[] = [];
        await runHat(top(ws, BUILTIN.onRun), null, ws, host(calls, logs));
        expect(calls).toEqual([["property", PLAYER, "online", "ashsmirks", "s2"]]);
        expect(logs).toEqual(["true"]);
    });
});

describe("a dropdown that follows the block's other inputs, or only suggests", () => {
    const INSTALL = registryBlockType({ kind: "command", panelId: GAME, entry: "command.install" });
    const SOFTWARE = registryBlockType({ kind: "choices", panelId: GAME, entry: "command.install", key: "software" });
    const VERSION = registryBlockType({ kind: "choices", panelId: GAME, entry: "command.install", key: "version" });
    const MAP = registryBlockType({ kind: "choices", panelId: GAME, entry: "command.install", key: "map" });
    const BUILD = registryBlockType({ kind: "choices", panelId: GAME, entry: "command.install", key: "build" });
    const entries = [{
        panelId: GAME,
        entry: "command.install",
        schema: {
            kind: "command",
            id: "install",
            name: "Install",
            text: "Install {software} {version} on {map} build {build}",
            inputs: {
                software: { type: "text", name: "Software", choices: [{ label: "Paper", value: "paper" }, { label: "Fabric", value: "fabric" }] },
                version: { type: "text", name: "Version", dynamicChoices: true, follows: ["software"] },
                map: { type: "text", name: "Map", anyValue: true, choices: [{ label: "Dust", value: "de_dust2" }] },
                build: { type: "text", name: "Build", optional: true, dynamicChoices: true },
            },
        },
    }] as BlockInfo[];

    test("the dropdown asks beside what the block's other inputs hold, and suggestions end in other…", async () => {
        const asked: unknown[] = [];
        registerChoicesField({
            fetch: async (source) => {
                asked.push(source);
                const software = "inputs" in source ? source.inputs?.software : undefined;
                return software === "paper" ? [{ label: "1.21.4", value: "1.21.4" }] : [];
            },
            report: (message) => { throw new Error(message); },
            prompt: () => { throw new Error("nothing asks here"); },
        });
        Blockly.common.defineBlocksWithJsonArray(registryDefinitions(entries).blocks);
        const ws = new Blockly.Workspace();
        try {
            const install = Blockly.serialization.blocks.append({
                type: INSTALL,
                inputs: { software: pick(SOFTWARE, '"paper"'), version: pick(VERSION, '""'), map: pick(MAP, '"de_dust2"') },
            }, ws);
            const source = { panelId: GAME, entry: "command.install", input: "version", inputs: { software: "paper", map: "de_dust2" } };
            await refreshChoices(source);
            expect(asked).toEqual([source]);
            const version = install.getInput("version")!.connection!.targetBlock()!.getField("VALUE") as Blockly.FieldDropdown;
            // nothing picked yet reads "none", before what the software has
            expect(version.getOptions(false)).toEqual([["none", '""'], ["1.21.4", '"1.21.4"']]);
            const map = install.getInput("map")!.connection!.targetBlock()!.getField("VALUE") as Blockly.FieldDropdown;
            expect(map.getOptions(false).map(([label]) => label)).toEqual(["Dust", "other…"]);
            // a new dropdown with nothing to offer yet starts on "none", never on "other…"
            const fresh = Blockly.serialization.blocks.append({ type: VERSION }, ws).getField("VALUE") as Blockly.FieldDropdown;
            expect(fresh.getValue()).toBe('""');
            // an optional dropdown's one "none" is leaving it out, even when it was saved as nothing picked
            const build = Blockly.serialization.blocks.append({ type: BUILD, fields: { VALUE: '""' } }, ws).getField("VALUE") as Blockly.FieldDropdown;
            expect(build.getValue()).toBe("null");
            expect(build.getOptions(false)).toEqual([["none", "null"]]);
        } finally {
            ws.dispose();
        }
    });

    test("changing what a dropdown follows moves it to a choice the new inputs offer; loading never does", async () => {
        const VERSIONS: Record<string, string[]> = { paper: ["1.21.4"], fabric: ["0.16.9", "0.16.8"] };
        registerChoicesField({
            fetch: async (source) => {
                const software = "inputs" in source ? source.inputs?.software : undefined;
                return (VERSIONS[String(software)] ?? []).map((v) => ({ label: v, value: v }));
            },
            report: (message) => { throw new Error(message); },
            prompt: () => { throw new Error("nothing asks here"); },
        });
        Blockly.common.defineBlocksWithJsonArray(registryDefinitions(entries).blocks);
        const ws = new Blockly.Workspace();
        const following: Promise<void>[] = [];
        ws.addChangeListener((event: Blockly.Events.Abstract) => following.push(followInputs(event)));
        // Blockly fires a change's events once the change is done
        const settled = async () => {
            await new Promise((done) => setTimeout(done, 0)); // quiet: one tick, when Blockly fires what it queued
            await Promise.all(following.splice(0));
        };
        try {
            const install = Blockly.serialization.blocks.append({
                type: INSTALL,
                inputs: { software: pick(SOFTWARE, '"paper"'), version: pick(VERSION, '"1.20.1"'), map: pick(MAP, '"de_dust2"'), build: pick(BUILD, "null") },
            }, ws);
            const field = (key: string) => install.getInput(key)!.connection!.targetBlock()!.getField("VALUE") as Blockly.FieldDropdown;
            await settled();
            // a version no longer offered stays as it was saved: running says it's gone
            expect(field("version").getValue()).toBe('"1.20.1"');
            // and stays through an edit to an input it doesn't follow
            field("map").setValue('"de_inferno"');
            await settled();
            expect(field("version").getValue()).toBe('"1.20.1"');

            field("software").setValue('"fabric"');
            await settled();
            expect(field("version").getValue()).toBe('"0.16.9"');
            // an optional input left out stays out
            expect(field("build").getValue()).toBe("null");

            // a version the new software also offers stays
            VERSIONS.paper = ["0.16.9"];
            field("software").setValue('"paper"');
            await settled();
            expect(field("version").getValue()).toBe('"0.16.9"');

            // software with nothing to offer leaves nothing picked, which running names
            VERSIONS.fabric = [];
            field("software").setValue('"fabric"');
            await settled();
            expect(field("version").getValue()).toBe('""');
        } finally {
            ws.dispose();
        }
    });
});

describe("toolbox order", () => {
    test("hats sit above a section's other blocks, in the order the panel declares them", () => {
        const DISK = "dev.test.disks";
        const entries = [
            { panelId: DISK, entry: "command.eject", schema: { kind: "command", id: "eject", name: "Eject" } },
            { panelId: DISK, entry: "event.plugged", schema: { kind: "event", id: "plugged", name: "Disk Plugged In" } },
            { panelId: DISK, entry: "value.space", schema: { kind: "value", id: "space", name: "Free Space", type: "number", changes: true } },
            { panelId: DISK, entry: "event.unplugged", schema: { kind: "event", id: "unplugged", name: "Disk Unplugged" } },
        ] as BlockInfo[];
        const order = registryDefinitions(entries).sections[0]!.contents.map((b) => b.type);
        expect(order).toEqual([
            registryBlockType({ kind: "event", panelId: DISK, entry: "event.plugged" }),
            registryBlockType({ kind: "changes", panelId: DISK, entry: "value.space" }),
            registryBlockType({ kind: "event", panelId: DISK, entry: "event.unplugged" }),
            registryBlockType({ kind: "command", panelId: DISK, entry: "command.eject" }),
            registryBlockType({ kind: "value", panelId: DISK, entry: "value.space" }),
        ]);
    });
});
