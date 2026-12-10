// The contract between the editor and the service: what Blockly saves for
// this panel's block definitions is what the interpreter runs. Every
// workspace here goes through a real (headless) Blockly load and save, so
// the shapes are Blockly's own, not hand-written ones. The registry's side
// (blocksApi.run/read through the daemon) is covered in PaperAPI's
// blocks.test.ts; here the host records what a flow asked of it.
import { beforeAll, describe, expect, test } from "bun:test";
import * as Blockly from "blockly";
import { block, find, num, saved, steps, text, top, type Json } from "./helpers/workspace";
import type { BlockFile, BlockInfo, BlockSecret } from "@mileniumhq/paperapi";
import { BUILTIN_BLOCKS, registryDefinitions } from "../src/lib/blockDefs";
import { readFlows } from "../src/lib/flows";
import { registerChoicesField } from "../src/lib/choicesField";
import { BlockError, runHat, type Host } from "../src/lib/interpreter";
import { BUILTIN, propertyBlockType, registryBlockType } from "../src/lib/names";
import { memoryData } from "./helpers/data";

const GAME = "dev.test.game";
const PLAYER = `${GAME}:player`;

const ENTRIES: BlockInfo[] = [
    { panelId: GAME, entry: "type.player", schema: { kind: "type", id: "player", name: "Player", base: "text", fields: { name: { type: "text", name: "Name", resolved: true } } } },
    {
        panelId: GAME,
        entry: "s1/command.kick",
        project: "s1",
        schema: {
            kind: "command",
            id: "kick",
            name: "Kick Player",
            text: "Kick {player} because {reason} {how}",
            inputs: {
                player: { type: PLAYER, name: "Player" },
                reason: { type: "text", name: "Reason" },
                how: { type: "any", name: "How", choices: [{ label: "Softly", value: "soft" }, { label: "With a ban", value: { ban: true } }] },
            },
        },
    },
    { panelId: GAME, entry: "s1/command.count-kicks", project: "s1", schema: { kind: "command", id: "count-kicks", name: "Count Kicks", output: "number", outputName: "Kicks" } },
    { panelId: GAME, entry: "s1/command.pick", project: "s1", schema: { kind: "command", id: "pick", name: "Pick a Player", output: PLAYER } },
    { panelId: GAME, entry: "s1/value.online", project: "s1", schema: { kind: "value", id: "online", name: "Online Players", type: `list<${PLAYER}>`, changes: true } },
    { panelId: GAME, entry: "s1/value.count", project: "s1", schema: { kind: "value", id: "count", name: "Player Count", type: "number" } },
    { panelId: GAME, entry: "s1/value.icon", project: "s1", schema: { kind: "value", id: "icon", name: "Server Icon", type: "image" } },
] as BlockInfo[];

const KICK = registryBlockType({ kind: "command", panelId: GAME, entry: "s1/command.kick" });
const COUNT_KICKS = registryBlockType({ kind: "command", panelId: GAME, entry: "s1/command.count-kicks" });
const KICKS = registryBlockType({ kind: "result", panelId: GAME, entry: "s1/command.count-kicks" });
const PICK = registryBlockType({ kind: "command", panelId: GAME, entry: "s1/command.pick" });
const PICKED = registryBlockType({ kind: "result", panelId: GAME, entry: "s1/command.pick" });
const PICKED_NAME = registryBlockType({ kind: "result", panelId: GAME, entry: "s1/command.pick", key: "name", typeRef: PLAYER });
const ONLINE = registryBlockType({ kind: "value", panelId: GAME, entry: "s1/value.online" });
const COUNT = registryBlockType({ kind: "value", panelId: GAME, entry: "s1/value.count" });
const ICON = registryBlockType({ kind: "value", panelId: GAME, entry: "s1/value.icon" });
const PLAYER_FIELD = propertyBlockType(PLAYER);
const KICK_HOW = registryBlockType({ kind: "choices", panelId: GAME, entry: "s1/command.kick", key: "how" });

beforeAll(() => {
    // the dropdowns' choices aren't asked for here: a saved choice stands as it was saved
    registerChoicesField({ fetch: async () => [], report: (message) => { throw new Error(message); }, prompt: () => { throw new Error("nothing asks here"); } });
    Blockly.common.defineBlocksWithJsonArray([...BUILTIN_BLOCKS, ...registryDefinitions(ENTRIES).blocks]);
});


interface Recorded {
    host: Host;
    calls: { panelId: string; entry: string; inputs: Record<string, unknown> }[];
    logs: string[];
    /** each time the run let go of files, which */
    released: BlockFile[][];
    /** each time the run let go of secrets, which */
    releasedSecrets: BlockSecret[][];
    stop(): void;
}

function recorder(
    answers: { read?: Record<string, unknown>; run?: (entry: string, inputs: Record<string, unknown>) => unknown; vault?: Record<string, string> } = {},
): Recorded {
    const controller = new AbortController();
    const calls: Recorded["calls"] = [];
    const logs: string[] = [];
    const released: BlockFile[][] = [];
    const releasedSecrets: BlockSecret[][] = [];
    // the secrets the run was given, as the daemon keeps them, by ref
    const kept = new Map<string, string>();
    return {
        calls,
        logs,
        released,
        releasedSecrets,
        stop: () => controller.abort(),
        host: {
            signal: controller.signal,
            run: async (panelId, entry, inputs) => {
                calls.push({ panelId, entry, inputs });
                return answers.run ? answers.run(entry, inputs) : null;
            },
            read: async (panelId, entry, inputs) => {
                calls.push({ panelId, entry, inputs });
                if (!answers.read || !(entry in answers.read)) throw new Error(`nothing to read for ${entry}`);
                return answers.read[entry];
            },
            // a Player is its name; its Name field is looked up by the panel
            property: async (typeRef, field, value) => {
                calls.push({ panelId: typeRef, entry: field, inputs: { value } });
                return field === "name" ? String(value).toUpperCase() : undefined;
            },
            log: (message) => {
                logs.push(message);
            },
            release: async (files, secrets) => {
                if (files.length) released.push(files);
                if (secrets.length) releasedSecrets.push(secrets);
            },
            secret: async (name) => {
                const value = answers.vault?.[name];
                if (value === undefined) throw new Error("This secret isn't set on this computer. Click it to set it");
                const secret = crypto.randomUUID().replaceAll("-", "");
                kept.set(secret, value);
                return { secret, computer: "c-test" };
            },
            readSecret: async ({ secret }) => {
                const value = kept.get(secret);
                if (value === undefined) throw new Error("That secret is no longer kept");
                return value;
            },
            data: memoryData(),
        },
    };
}


describe("a run lets go of the files it was given", () => {
    const icon: BlockFile = { name: "icon.png", type: "image/png", size: 3, ref: "0123456789abcdef0123456789abcdef", computer: "c-0123456789abcdef" };

    test("once it ends, each file it read, and Data can't keep one, since it lasts only while its flow runs", async () => {
        const ws = saved([{ type: BUILTIN.onRun, inputs: { DO: steps({ type: BUILTIN.log, inputs: { TEXT: block(ICON) } }) } }]);
        const r = recorder({ read: { "s1/value.icon": icon } });
        await runHat(top(ws, BUILTIN.onRun), null, ws, r.host);
        // a file reads as its name
        expect(r.logs).toEqual(["icon.png"]);
        expect(r.released).toEqual([[icon]]);

        const keeping = saved([{ type: BUILTIN.onRun, inputs: { DO: steps({ type: BUILTIN.dataSet, inputs: { KEY: text("icon"), VALUE: block(ICON) } }) } }]);
        const failed = recorder({ read: { "s1/value.icon": icon } });
        const run = runHat(top(keeping, BUILTIN.onRun), null, keeping, failed.host);
        await expect(run).rejects.toThrow("Data can't keep a file");
        await expect(run).rejects.toBeInstanceOf(BlockError);
        // a run that failed lets go of them too
        expect(failed.released).toEqual([[icon]]);
        expect(await failed.host.data.has("icon")).toBe(false);
    });
});

describe("a secret is never said", () => {
    const NAME = "secret.0b6f1c2e-5d4a-4f7e-9c3b-2a1d0e9f8c7b";
    const TOKEN = "tok-\"live\"-4242";
    const secret = (name = NAME) => block(BUILTIN.secret, { fields: { SECRET: name } });
    const join = (...items: Json[]) => block("text_join", { extraState: { itemCount: items.length }, inputs: Object.fromEntries(items.map((item, i) => [`ADD${i}`, item])) });
    const log = (what: Json) => ({ type: BUILTIN.log, inputs: { TEXT: what } });

    test("Log shows it as •••••, even joined into text or as JSON writes it, and the run lets go of it once it ends", async () => {
        const ws = saved([
            {
                type: BUILTIN.onRun,
                inputs: {
                    DO: steps(log(secret()), log(join(text("token: "), secret())), log(block(BUILTIN.jsonText, { inputs: { VALUE: block("lists_create_with", { extraState: { itemCount: 1 }, inputs: { ADD0: join(secret()) } }) } }))),
                },
            },
        ]);
        const r = recorder({ vault: { [NAME]: TOKEN } });
        await runHat(top(ws, BUILTIN.onRun), null, ws, r.host);
        expect(r.logs).toEqual(["•••••", "token: •••••", '["•••••"]']);
        expect(r.logs.join()).not.toContain("4242");
        // the three Secret blocks name one secret, so the run took one handle for it and let go of it
        expect(r.releasedSecrets).toHaveLength(1);
        expect(r.releasedSecrets[0]).toHaveLength(1);
    });

    test("a command is handed the secret, not its text, and a failure that says it shows •••••", async () => {
        const ws = saved([{ type: BUILTIN.onRun, inputs: { DO: steps({ type: KICK, inputs: { player: text("alice"), reason: secret() } }) } }]);
        const r = recorder({
            vault: { [NAME]: TOKEN },
            run: (_entry, inputs) => {
                throw new Error(`the server refused ${JSON.stringify(inputs.reason)}: ${TOKEN} isn't a reason`);
            },
        });
        const run = runHat(top(ws, BUILTIN.onRun), null, ws, r.host);
        await expect(run).rejects.toBeInstanceOf(BlockError);
        const message = await run.then(
            () => "",
            (err: Error) => err.message,
        );
        expect(message).not.toContain("4242");
        expect(message).toContain("••••• isn't a reason");
        expect(r.calls[0]!.inputs.reason).toEqual({ secret: expect.stringMatching(/^[0-9a-f]{32}$/), computer: "c-test" });
        expect(r.releasedSecrets).toHaveLength(1);
    });

    test("Data can't keep one, and one this computer doesn't hold says so", async () => {
        const keeping = saved([{ type: BUILTIN.onRun, inputs: { DO: steps({ type: BUILTIN.dataSet, inputs: { KEY: text("token"), VALUE: secret() } }) } }]);
        const r = recorder({ vault: { [NAME]: TOKEN } });
        await expect(runHat(top(keeping, BUILTIN.onRun), null, keeping, r.host)).rejects.toThrow("Data can't keep a secret");
        expect(await r.host.data.has("token")).toBe(false);
        expect(r.releasedSecrets).toHaveLength(1);

        const elsewhere = saved([{ type: BUILTIN.onRun, inputs: { DO: steps(log(secret())) } }]);
        await expect(runHat(top(elsewhere, BUILTIN.onRun), null, elsewhere, recorder().host)).rejects.toThrow("isn't set on this computer");
        const empty = saved([{ type: BUILTIN.onRun, inputs: { DO: steps(log(secret(""))) } }]);
        await expect(runHat(top(empty, BUILTIN.onRun), null, empty, recorder().host)).rejects.toThrow("This secret is empty");
    });
});

describe("a flow the editor saved runs the way it reads", () => {
    test("a command gets its typed inputs and its dropdown's value, and Log writes what it's given", async () => {
        const ws = saved([
            {
                type: BUILTIN.onRun,
                inputs: {
                    DO: steps(
                        { type: KICK, inputs: { player: text("alice"), reason: text("griefing"), how: { shadow: { type: KICK_HOW, fields: { VALUE: JSON.stringify({ ban: true }) } } } } },
                        {
                            type: BUILTIN.log,
                            inputs: {
                                TEXT: block("text_join", {
                                    extraState: { itemCount: 2 },
                                    inputs: { ADD0: text("players: "), ADD1: block(COUNT) },
                                }),
                            },
                        },
                    ),
                },
            },
        ]);
        const r = recorder({ read: { "s1/value.count": 3 } });
        await runHat(top(ws, BUILTIN.onRun), null, ws, r.host);
        expect(r.calls).toEqual([
            { panelId: GAME, entry: "s1/command.kick", inputs: { how: { ban: true }, player: "alice", reason: "griefing" } },
            { panelId: GAME, entry: "s1/value.count", inputs: {} },
        ]);
        expect(r.logs).toEqual(["players: 3"]);
    });

    test("a loop over a list value reads each item's field, and Break leaves it", async () => {
        const ws = saved(
            [
                {
                    type: BUILTIN.onRun,
                    inputs: {
                        DO: steps(
                            { type: "variables_set", fields: { VAR: { id: "seen" } }, inputs: { VALUE: num(0) } },
                            {
                                type: "controls_forEach",
                                fields: { VAR: { id: "p" } },
                                inputs: {
                                    LIST: block(ONLINE),
                                    DO: steps(
                                        {
                                            type: "controls_if",
                                            inputs: {
                                                IF0: block("logic_compare", {
                                                    fields: { OP: "EQ" },
                                                    inputs: { A: block(PLAYER_FIELD, { fields: { FIELD: "name" }, inputs: { VALUE: block("variables_get", { fields: { VAR: { id: "p" } } }) } }), B: text("CAROL") },
                                                }),
                                                DO0: steps({ type: "controls_flow_statements", fields: { FLOW: "BREAK" } }),
                                            },
                                        },
                                        { type: "math_change", fields: { VAR: { id: "seen" } }, inputs: { DELTA: num(1) } },
                                    ),
                                },
                            },
                            { type: BUILTIN.log, inputs: { TEXT: block("variables_get", { fields: { VAR: { id: "seen" } } }) } },
                        ),
                    },
                },
            ],
            [
                { name: "seen", id: "seen" },
                { name: "p", id: "p" },
            ],
        );
        const r = recorder({ read: { "s1/value.online": ["alice", "bob", "carol", "dave"] } });
        await runHat(top(ws, BUILTIN.onRun), null, ws, r.host);
        expect(r.logs).toEqual(["2"]);
    });

    test("a command that gives something back is a step, and its gear's blocks read what that block gave", async () => {
        const defs = registryDefinitions(ENTRIES);
        expect(defs.results[COUNT_KICKS]).toEqual([KICKS]);
        expect(defs.results[PICK]).toEqual([PICKED, PICKED_NAME]);
        expect(defs.blocks.find((b) => b.type === PICKED_NAME)!.message0).toBe("player name");
        expect(defs.blocks.find((b) => b.type === KICKS)!.message0).toBe("kicks");

        const ws = saved([
            {
                type: BUILTIN.onRun,
                inputs: {
                    DO: steps(
                        { type: COUNT_KICKS, id: "count" },
                        { type: BUILTIN.log, inputs: { TEXT: block(KICKS, { extraState: { from: "count" } }) } },
                        { type: PICK, id: "pick" },
                        { type: BUILTIN.log, inputs: { TEXT: block(PICKED_NAME, { extraState: { from: "pick" } }) } },
                        { type: PICK, id: "again" },
                        { type: BUILTIN.log, inputs: { TEXT: block(PICKED, { extraState: { from: "pick" } }) } },
                    ),
                },
            },
        ]);
        let picks = 0;
        const r = recorder({ run: (entry) => (entry === "s1/command.count-kicks" ? 5 : entry === "s1/command.pick" ? ["erin", "finn"][picks++] : null) });
        await runHat(top(ws, BUILTIN.onRun), null, ws, r.host);
        // each reads its own block's result: "again" picked finn, but the last log reads "pick"
        expect(r.logs).toEqual(["5", "ERIN", "erin"]);
    });
});

describe("a failing flow stops and names the block it failed on", () => {
    test("a command the owning panel refuses fails on that block, and the steps after it don't run", async () => {
        const ws = saved([
            {
                type: BUILTIN.onRun,
                inputs: { DO: steps({ type: KICK, inputs: { player: text("bob"), reason: text(""), how: { shadow: { type: KICK_HOW, fields: { VALUE: '"soft"' } } } } }, { type: BUILTIN.log, inputs: { TEXT: text("after") } }) },
            },
        ]);
        const r = recorder({
            run: () => {
                throw new Error('Kick Player: "Reason" is required');
            },
        });
        const err = await runHat(top(ws, BUILTIN.onRun), null, ws, r.host).catch((e) => e);
        expect(err).toBeInstanceOf(BlockError);
        expect(err.message).toBe('Kick Player: "Reason" is required');
        expect(err.blockId).toBe(find(ws, KICK).id);
        expect(r.logs).toEqual([]);
    });

    test("a value the owning panel can't read fails on that value, not on the step that used it", async () => {
        const ws = saved([{ type: BUILTIN.onRun, inputs: { DO: steps({ type: BUILTIN.log, inputs: { TEXT: block(COUNT) } }) } }]);
        const err = await runHat(top(ws, BUILTIN.onRun), null, ws, recorder().host).catch((e) => e);
        expect(err.message).toBe("nothing to read for s1/value.count");
        expect(err.blockId).toBe(find(ws, COUNT).id);
    });

    test("dividing by zero, or arithmetic on a variable holding text, fails on the arithmetic block", async () => {
        // Blockly keeps text out of a number socket; a variable can still carry it there
        const arithmetic = (b: Json) =>
            saved(
                [
                    {
                        type: BUILTIN.onRun,
                        inputs: {
                            DO: steps(
                                { type: "variables_set", fields: { VAR: { id: "x" } }, inputs: { VALUE: text("two") } },
                                { type: BUILTIN.log, inputs: { TEXT: block("math_arithmetic", { fields: { OP: "DIVIDE" }, inputs: { A: num(1), B: b } }) } },
                            ),
                        },
                    },
                ],
                [{ name: "x", id: "x" }],
            );
        for (const [ws, message] of [
            [arithmetic(num(0)), "Can't divide by zero"],
            [arithmetic(block("variables_get", { fields: { VAR: { id: "x" } } })), 'The second number must be a number, not the text "two"'],
        ] as const) {
            const err = await runHat(top(ws, BUILTIN.onRun), null, ws, recorder().host).catch((e) => e);
            expect(err.message).toBe(message);
            expect(err.blockId).toBe(find(ws, "math_arithmetic").id);
        }
    });
});

describe("saved flows are checked before they're kept or run", () => {
    test("a workspace Blockly saved, with its block schemas, reads back as it was", () => {
        const ws = saved([{ type: BUILTIN.onRun, inputs: { DO: steps({ type: KICK, inputs: { player: text("a"), reason: text("b") } }) } }]);
        const schemas = { [KICK]: { panelId: GAME, entry: "s1/command.kick", schema: ENTRIES[1]!.schema } };
        const flows = JSON.parse(JSON.stringify({ workspace: ws, schemas }));
        expect(readFlows(flows)).toEqual({ workspace: ws, schemas } as never);
    });

    test("a broken save is refused with its reason", () => {
        const ok = saved([{ type: BUILTIN.onRun }]);
        expect(() => readFlows(null)).toThrow("The saved flows are not an object");
        expect(() => readFlows({ schemas: {} })).toThrow("The saved flows have no workspace");
        expect(() => readFlows({ workspace: { blocks: { blocks: {} } }, schemas: {} })).toThrow("The saved workspace's blocks are not a list");
        expect(() => readFlows({ workspace: { blocks: { blocks: [{ type: BUILTIN.onRun }] } }, schemas: {} })).toThrow("A saved block has no type or id");
        expect(() => readFlows({ workspace: ok })).toThrow("The saved flows have no block schemas");
        expect(() => readFlows({ workspace: ok, schemas: { [KICK]: { panelId: GAME } } })).toThrow(`The saved schema for "${KICK}" is broken`);
    });
});
