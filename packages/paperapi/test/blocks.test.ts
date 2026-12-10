import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { blockFile, blockFileBytes, blocksApi, MAX_BLOCK_FILE_BYTES, memoryBlocks, validateBlockDefinitions, valueProblem } from "../src/blocks";
import { closeTransport, getTransport } from "../src/ipc";
import { startDaemon, type Daemon, type PanelProcess } from "./helpers/daemon";

setDefaultTimeout(60_000);

const PANEL = "dev.test.blocks";
let daemon: Daemon;
let panel: PanelProcess;

beforeAll(async () => {
    daemon = await startDaemon();
    panel = await daemon.startPanel(PANEL, "blocks");
});

afterAll(async () => {
    await panel.stop();
    closeTransport();
    await daemon.stop();
});

// the caller is this test process (the host), as the Blocks panel will be:
// every block runs in the panel's own process, through the daemon
const run = (command: string, inputs?: Record<string, unknown>) => blocksApi.run(PANEL, command, inputs, { project: "s1" });
const read = (value: string) => blocksApi.read(PANEL, value, undefined, { project: "s1" });

describe("a panel's blocks reach the registry as data", () => {
    test("every block is listed under its kind and project, with each type named by its panel and no code", async () => {
        const listed = await blocksApi.list(PANEL);
        const byEntry = Object.fromEntries(listed.map((b) => [b.entry, b]));
        expect(Object.keys(byEntry).sort()).toEqual([
            "s1/command.create-world",
            "s1/command.join",
            "s1/command.kick",
            "s1/command.leave",
            "s1/command.lie",
            "s1/command.misfire",
            "s1/command.warp",
            "s1/event.joined",
            "s1/event.left",
            "s1/value.kicks",
            "s1/value.online",
            "type.player",
        ]);
        expect(byEntry["s1/command.kick"]!.project).toBe("s1");
        expect(byEntry["type.player"]!.project).toBeUndefined();
        expect(byEntry["s1/command.kick"]!.schema).toEqual({
            kind: "command",
            id: "kick",
            name: "Kick Player",
            text: "Kick {player} because {reason}",
            inputs: {
                player: { type: `${PANEL}:player`, name: "Player" },
                reason: { type: "text", name: "Reason", optional: true, maxLength: 20 },
            },
            output: "number",
            outputName: "Kicks",
        });
        expect(byEntry["s1/value.online"]!.schema).toEqual({ kind: "value", id: "online", name: "Online Players", type: `list<${PANEL}:player>`, changes: true });
        expect(byEntry["type.player"]!.schema).toEqual({
            kind: "type",
            id: "player",
            name: "Player",
            base: "object",
            fields: {
                name: { type: "text", name: "Name" },
                shout: { type: "text", name: "Shout", resolved: true },
                nickname: { type: "text", name: "Nickname", optional: true },
                online: { type: "boolean", name: "Online", perProject: true, resolved: true },
            },
        });
        // choices worked out on demand say so, without the code; a default is listed as is
        expect(byEntry["s1/command.warp"]!.schema).toMatchObject({
            inputs: { world: { type: "text", name: "World", dynamicChoices: true }, times: { type: "number", name: "Times", default: 1, min: 1 } },
        });
        expect(await blocksApi.projects(PANEL)).toEqual([{ panelId: PANEL, id: "s1", name: "Survival", icon: "dns" }]);
    });
});

describe("templates are data a panel registers on its own handle", () => {
    const template = { id: "restart", name: "Restart nightly", description: "Restarts the server at 04:00", icon: "restart_alt", when: { everyDay: "04:00" }, steps: [{ command: "restart" }] };
    const refused = (templates: unknown[], types: string[] = []) => () =>
        validateBlockDefinitions({ templates: templates as never, types: types.map((id) => ({ id, name: id, base: "text" as const })) }, "dev.test.templates");

    test("the daemon lists a panel's templates as they were defined, and never as blocks", async () => {
        expect(await blocksApi.templates(PANEL)).toEqual([
            {
                panelId: PANEL,
                template: {
                    id: "say-who-joined",
                    name: "Say who joined",
                    description: "Logs each player who joins a server",
                    icon: "waving_hand",
                    eachProject: true,
                    when: { event: "joined" },
                    steps: [{ log: "Someone joined {project}" }],
                },
            },
        ]);
        expect((await blocksApi.list(PANEL)).some((b) => b.entry.includes("template."))).toBe(false);
    });

    test("a template that can't be made is refused where it's defined, naming what is wrong", () => {
        expect(refused([template, { ...template, needs: "server" }], ["server"])).toThrow('Template "restart" is defined twice');
        expect(refused([{ ...template, when: {} }])).toThrow('Template "restart" needs when: { event } or { everyDay }');
        expect(refused([{ ...template, when: { everyDay: "4am" } }])).toThrow("which isn't a time of day as 04:00");
        expect(refused([{ ...template, when: { event: "joined", everyDay: "04:00" } }])).toThrow("needs when: { event } or { everyDay }");
        expect(refused([{ ...template, steps: [] }])).toThrow("needs at least one step");
        expect(refused([{ ...template, steps: [{ command: "restart", log: "both" }] }])).toThrow("step 1 must be { command } or { log }");
        expect(refused([{ ...template, steps: [{ command: "restart", inputs: { server: {} } }] }])).toThrow('input "server" must start as text, a number or true/false');
        expect(refused([{ ...template, steps: [{ command: "restart", inputs: { count: Number.NaN } }] }])).toThrow('input "count" must start as text, a number or true/false');
        expect(refused([{ ...template, steps: [{ log: "{project} restarted" }] }])).toThrow("logs {project}, but the template isn't made for each project");
        expect(refused([{ ...template, needs: "server" }])).toThrow('needs "server", which is not a type this panel defines');
        expect(refused([{ ...template, description: "" }])).toThrow('Template "restart" needs a description');
        expect(refused([{ ...template, needs: "server" }], ["server"])).not.toThrow();
    });

    test("only the panel's own handle registers them; a project's is refused", async () => {
        const memory = memoryBlocks("dev.test.templates");
        const server = await memory.defineProject({ id: "s1", name: "Survival" });
        await expect(server.register({ templates: [template] })).rejects.toThrow('Templates belong to the panel, not project "s1"');
        await memory.panel.register({ commands: [{ id: "restart", name: "Restart", run: () => undefined }], templates: [template] });
        expect(memory.templates()).toEqual([{ panelId: "dev.test.templates", template }]);
        expect(memory.list().map((b) => b.entry)).toEqual(["command.restart"]);
        await expect(memory.panel.unregister("template", "restart")).resolves.toBeUndefined();
        expect(memory.templates()).toEqual([]);
    });
});

describe("commands and values run in their panel, checked at its boundary", () => {
    test("a command runs with valid inputs and returns its typed result", async () => {
        const before = await read("kicks");
        expect(await run("kick", { player: { name: "pxlkt" }, reason: "griefing" })).toBe((before as number) + 1);
        expect(await run("kick", { player: { name: "AshSmirks" } })).toBe((before as number) + 2);
    });

    test("inputs that are missing, mistyped, too long or unknown are refused before run, naming the input", async () => {
        const before = await read("kicks");
        await expect(run("kick", {})).rejects.toThrow('Kick Player: "Player" is required');
        await expect(run("kick", { player: "pxlkt" })).rejects.toThrow('Kick Player: "Player": expected an object');
        await expect(run("kick", { player: { name: 3 } })).rejects.toThrow('"Player": the field "name": expected text');
        await expect(run("kick", { player: { name: "S" }, reason: "x".repeat(21) })).rejects.toThrow('"Reason" must be at most 20 characters');
        await expect(run("kick", { player: { name: "S" }, why: "x" })).rejects.toThrow('there is no input "why"');
        expect(await read("kicks")).toBe(before);
    });

    test("an input left out takes its default, and is still checked", async () => {
        expect(await run("warp", { world: "world" })).toBe("world x1");
        expect(await run("warp", { world: "world", times: 3 })).toBe("world x3");
        await expect(run("warp", { world: "world", times: 0 })).rejects.toThrow('"Times" must be at least 1');
    });

    test("choices worked out on demand follow the panel, and a choice that's gone is refused by name", async () => {
        const warp = "s1/command.warp";
        expect(await blocksApi.choices(PANEL, warp, "world")).toEqual([{ label: "world", value: "world" }]);
        await expect(run("warp", { world: "nether" })).rejects.toThrow('Warp: "World" must be one of world');
        await run("create-world", { world: "nether" });
        expect(await blocksApi.choices(PANEL, warp, "world")).toEqual([
            { label: "world", value: "world" },
            { label: "nether", value: "nether" },
        ]);
        expect(await run("warp", { world: "nether" })).toBe("nether x1");
        await expect(blocksApi.choices(PANEL, warp, "times")).rejects.toThrow('Warp input "Times" has no choices');
    });

    test("a command that returns something other than its declared type fails loudly instead of handing it on", async () => {
        await expect(run("lie")).rejects.toThrow('Lie returned: expected a number, got the text "not a number"');
    });

    test("a block of a project that doesn't exist, or a kind that isn't runnable, is refused", async () => {
        await expect(blocksApi.run(PANEL, "kick", {}, { project: "nope" })).rejects.toThrow("is not registered or unavailable");
        await expect(blocksApi.run(PANEL, "kick")).rejects.toThrow("is not registered or unavailable");
    });
});

describe("properties read a field off the value, or ask its panel", () => {
    test("a stored field comes off the value and a resolved field is answered by the panel", async () => {
        expect(await blocksApi.property(`${PANEL}:player`, "name", { name: "pxlkt" })).toBe("pxlkt");
        expect(await blocksApi.property(`${PANEL}:player`, "shout", { name: "pxlkt" })).toBe("PXLKT!");
    });

    test("an optional field a value doesn't have reads as nothing", async () => {
        expect(await blocksApi.property(`${PANEL}:player`, "nickname", { name: "pxlkt" })).toBeNull();
        expect(await blocksApi.property(`${PANEL}:player`, "nickname", { name: "pxlkt", nickname: "Pxl" })).toBe("Pxl");
        await expect(blocksApi.property(`${PANEL}:player`, "nickname", { name: "pxlkt", nickname: 4 })).rejects.toThrow('the field "nickname": expected text');
    });

    test("a per-project field is looked up in the project that asks, and refuses without one", async () => {
        await run("join", { name: "KatPilot" });
        expect(await blocksApi.property(`${PANEL}:player`, "online", { name: "KatPilot" }, { project: "s1" })).toBe(true);
        expect(await blocksApi.property(`${PANEL}:player`, "online", { name: "CamMatcha" }, { project: "s1" })).toBe(false);
        await expect(blocksApi.property(`${PANEL}:player`, "online", { name: "KatPilot" })).rejects.toThrow("Online of Player is read in a project: say which one");
        await expect(blocksApi.property(`${PANEL}:player`, "online", { name: "KatPilot" }, { project: "s9" })).rejects.toThrow('there is no project "s9"');
    });

    test("an unknown field, or a value that isn't the type, is refused", async () => {
        await expect(blocksApi.property(`${PANEL}:player`, "age", { name: "pxlkt" })).rejects.toThrow('Player has no field "age"');
        await expect(blocksApi.property(`${PANEL}:player`, "shout", "pxlkt")).rejects.toThrow("Player: expected an object");
    });
});

describe("events and changes reach whoever listens", () => {
    test("firing an event delivers its payload, and a changed value is read fresh", async () => {
        const fired: unknown[] = [];
        let changes = 0;
        // wakes whoever waits for the next firing or change
        let heard = () => {};
        const until = async (check: () => boolean) => {
            while (!check()) await new Promise<void>((resolve) => (heard = resolve));
        };
        const offEvent = blocksApi.onEvent(PANEL, "joined", (payload) => {
            fired.push(payload);
            heard();
        }, "s1");
        const offChange = blocksApi.onChange(PANEL, "online", () => {
            changes++;
            heard();
        }, "s1");
        try {
            await getTransport().subscriptionsSettled();
            await run("join", { name: "AshSmirks" });
            await until(() => fired.length === 1 && changes === 1);
            expect(fired).toEqual([{ player: { name: "AshSmirks" } }]);
            // the value read after the change holds the player who just joined
            expect(((await read("online")) as unknown[]).at(-1)).toEqual({ name: "AshSmirks" });
        } finally {
            offEvent();
            offChange();
        }
    });

    test("an optional value may be left out of a firing", async () => {
        expect(await run("leave", { name: "pxlkt" })).toBeNull();
    });

    test("a payload the event doesn't declare is refused in the panel before anything is sent", async () => {
        expect(await run("misfire")).toEqual([
            'When a Player Joins value "player": the field "name": expected text, got number 7',
            'When a Player Joins does not fire a value "extra"',
            'When a Player Joins value "player": expected a value, got nothing',
        ]);
    });
});

describe("values are checked against their type", () => {
    const lookup = () => undefined;
    test("core types check their JSON shape, lists every item", () => {
        expect(valueProblem("timestamp", Date.now(), lookup)).toBeNull();
        expect(valueProblem("color", "#33ff66", lookup)).toBeNull();
        expect(valueProblem("color", "red", lookup)).toContain("expected a color");
        expect(valueProblem("url", "https://paperboard.dev", lookup)).toBeNull();
        expect(valueProblem("url", "not a url", lookup)).toContain("expected a web address");
        expect(valueProblem("list<number>", [1, 2, "3"], lookup)).toBe('item 3: expected a number, got the text "3"');
        expect(valueProblem("list<list<boolean>>", [[true], [false]], lookup)).toBeNull();
    });
});

describe("a registry in memory checks what the daemon's does, for a panel's tests", () => {
    test("blocks run through the same checks, a firing is heard once checked, and only JSON crosses", async () => {
        const fired: unknown[] = [];
        const changed: string[] = [];
        const memory = memoryBlocks("dev.test.memory", { fired: (event, payload, project) => fired.push([event, payload, project]), changed: (value) => changed.push(value) });
        await memory.panel.register({
            types: [{ id: "player", name: "Player", base: "text", fields: { online: { type: "boolean", name: "Online", perProject: true, resolve: (_name, ctx) => ctx.project === "s1" } } }],
        });
        const server = await memory.defineProject({ id: "s1", name: "Survival" });
        await server.register({
            commands: [
                { id: "greet", name: "Greet", inputs: { who: { type: "player", name: "Who" }, times: { type: "number", name: "Times", default: 2 } }, output: "text", outputName: "Greeting", run: ({ who, times }) => `${who} x${times}` },
                { id: "when", name: "When", output: "any", outputName: "Time", run: () => ({ at: new Date(0) }) },
            ],
            values: [{ id: "count", name: "Count", type: "number", changes: true, read: () => 1 }],
            events: [{ id: "left", name: "Left", values: { who: { type: "player", name: "Who" }, reason: { type: "text", name: "Reason", optional: true } } }],
        });
        expect(memory.list().map((b) => b.entry).sort()).toEqual(["s1/command.greet", "s1/command.when", "s1/event.left", "s1/value.count", "type.player"]);
        expect(await memory.run("greet", { who: "ashsmirks" }, { project: "s1" })).toBe("ashsmirks x2");
        await expect(memory.run("greet", {}, { project: "s1" })).rejects.toThrow('Greet: "Who" is required');
        // a Date isn't JSON: it arrives as the text the wire would carry
        expect(await memory.run("when", {}, { project: "s1" })).toEqual({ at: "1970-01-01T00:00:00.000Z" });
        expect(await memory.property("player", "online", "ashsmirks", { project: "s1" })).toBe(true);
        await expect(memory.property("player", "online", "ashsmirks")).rejects.toThrow("is read in a project");
        await server.fire("left", { who: "ashsmirks" });
        await expect(server.fire("left", { who: 4 } as never)).rejects.toThrow('Left value "who": expected text');
        await server.changed("count");
        expect(fired).toEqual([["left", { who: "ashsmirks" }, "s1"]]);
        expect(changed).toEqual(["count"]);
    });
    test("a type lists its values, in a project when asked in one, so an input of it starts as a dropdown", async () => {
        const memory = memoryBlocks("dev.test.choices");
        const online: Record<string, string[]> = { s1: ["ashsmirks", "_aze0"] };
        await memory.panel.register({
            types: [
                { id: "player", name: "Player", base: "text", choices: (ctx) => (online[ctx.project ?? ""] ?? Object.values(online).flat()).map((p) => ({ label: p, value: p })) },
                { id: "kit", name: "Kit", base: "text" },
            ],
        });
        await memory.defineProject({ id: "s1", name: "Survival" });
        expect(memory.list().find((b) => b.entry === "type.player")!.schema).toMatchObject({ dynamicChoices: true });
        expect(memory.list().find((b) => b.entry === "type.kit")!.schema).not.toHaveProperty("dynamicChoices");
        expect(await memory.typeChoices("player", { project: "s1" })).toEqual([{ label: "ashsmirks", value: "ashsmirks" }, { label: "_aze0", value: "_aze0" }]);
        expect(await memory.typeChoices("player")).toHaveLength(2);
        await expect(memory.typeChoices("player", { project: "s9" })).rejects.toThrow('Player: there is no project "s9"');
        await expect(memory.typeChoices("kit")).rejects.toThrow("Kit doesn't list its values");
        // listed values follow the rule declared ones do: no value offered twice
        online.s1 = ["ashsmirks", "ashsmirks"];
        await expect(memory.typeChoices("player", { project: "s1" })).rejects.toThrow('Player offers the value "ashsmirks" twice');
        expect(() => validateBlockDefinitions({ types: [{ id: "a", name: "A", base: "text", choices: [] as never }] }, "dev.test.choices")).toThrow("choices must be a function");
    });
});

describe("a value or a command's output may be nothing, when it says so", () => {
    test("an optional value and an optional output give back nothing; one that doesn't say so is refused", async () => {
        const memory = memoryBlocks("dev.test.nothing");
        let world: string | null = null;
        await memory.panel.register({
            values: [
                { id: "world", name: "Active World", type: "text", optional: true, read: () => world },
                { id: "count", name: "Count", type: "number", read: () => null },
            ],
            commands: [{ id: "find", name: "Find", output: "text", outputName: "Found", outputOptional: true, run: () => world ?? undefined }],
        });
        expect(await memory.read("world")).toBeNull();
        expect(await memory.run("find")).toBeNull();
        world = "survival";
        expect(await memory.read("world")).toBe("survival");
        expect(await memory.run("find")).toBe("survival");
        await expect(memory.read("count")).rejects.toThrow("Count: expected a number, got nothing");
        expect(memory.list().find((b) => b.entry === "value.world")!.schema).toMatchObject({ optional: true });
        expect(() => validateBlockDefinitions({ commands: [{ id: "a", name: "A", outputOptional: true, run: () => {} }] }, "dev.test.nothing")).toThrow("has outputOptional but no output");
    });
});

describe("a dropdown can follow the block's other inputs, or only suggest", () => {
    const versions: Record<string, string[]> = { paper: ["1.21.4", "1.21.3"], fabric: ["1.21.4"] };
    const install = {
        id: "install",
        name: "Install",
        text: "Install {software} {version}",
        inputs: {
            software: { type: "text", name: "Software", choices: [{ label: "Paper", value: "paper" }, { label: "Fabric", value: "fabric" }] },
            version: {
                type: "text",
                name: "Version",
                // the versions of the software picked beside it; none until one is
                choices: (_ctx: unknown, inputs: Record<string, unknown>) => (versions[String(inputs.software)] ?? []).map((v) => ({ label: v, value: v })),
                follows: ["software"],
            },
        },
        output: "text",
        outputName: "Installed",
        run: ({ software, version }: { software: string; version: string }) => `${software} ${version}`,
    };

    test("choices are asked beside the other inputs, and a run checks its value against the ones its inputs give", async () => {
        const memory = memoryBlocks("dev.test.follow");
        await memory.panel.register({ commands: [install] });
        expect(await memory.choices("command.install", "version")).toEqual([]);
        expect((await memory.choices("command.install", "version", { software: "paper" })).map((c) => c.value)).toEqual(["1.21.4", "1.21.3"]);
        // its own input, and one the block hasn't, aren't handed on
        expect((await memory.choices("command.install", "version", { software: "fabric", version: "x", nope: 1 })).map((c) => c.value)).toEqual(["1.21.4"]);
        expect(await memory.run("install", { software: "paper", version: "1.21.3" })).toBe("paper 1.21.3");
        await expect(memory.run("install", { software: "fabric", version: "1.21.3" })).rejects.toThrow('Install: "Version" must be one of 1.21.4');
        await expect(memory.choices("command.install", "version", "paper" as never)).rejects.toThrow("must be an object of values by input");
    });

    test("an input follows only other inputs of its block, beside a choices function", () => {
        const withVersion = (version: Record<string, unknown>) => ({ commands: [{ ...install, inputs: { ...install.inputs, version: { ...install.inputs.version, ...version } } }] });
        expect(() => validateBlockDefinitions(withVersion({ follows: ["sofware"] }), "dev.test.follow")).toThrow('follows "sofware", which isn\'t another of its block\'s inputs');
        expect(() => validateBlockDefinitions(withVersion({ follows: ["version"] }), "dev.test.follow")).toThrow("isn't another of its block's inputs");
        expect(() => validateBlockDefinitions(withVersion({ follows: [] }), "dev.test.follow")).toThrow("must name at least one other input");
        expect(() => validateBlockDefinitions(withVersion({ choices: [{ label: "1", value: "1" }] }), "dev.test.follow")).toThrow("only means something beside a choices function");
    });

    test("an input that takes any value offers its choices and takes others too, of its type", async () => {
        const memory = memoryBlocks("dev.test.suggest");
        await memory.panel.register({
            commands: [{
                id: "change-map",
                name: "Change Map",
                inputs: {
                    map: { type: "text", name: "Map", anyValue: true, choices: () => [{ label: "de_dust2", value: "de_dust2" }] },
                    rounds: { type: "number", name: "Rounds", anyValue: true, choices: [{ label: "short", value: 16 }] },
                },
                output: "text",
                outputName: "Map",
                run: ({ map, rounds }) => `${map} ${rounds}`,
            }],
        });
        expect(memory.list()[0]!.schema).toMatchObject({ inputs: { map: { anyValue: true, dynamicChoices: true }, rounds: { anyValue: true, choices: [{ label: "short", value: 16 }] } } });
        expect(await memory.run("change-map", { map: "workshop/1234", rounds: 30 })).toBe("workshop/1234 30");
        await expect(memory.run("change-map", { map: "de_dust2", rounds: "30" })).rejects.toThrow('"Rounds": expected a number');
        expect(() => validateBlockDefinitions({ commands: [{ id: "a", name: "A", inputs: { b: { type: "text", name: "B", anyValue: true } }, run: () => {} }] }, "dev.test.suggest")).toThrow("only means something beside choices");
    });
});

describe("a handle's blocks can be replaced, so one that can't work isn't offered", () => {
    test("replace registers the set and takes away what this handle registered and the set leaves out", async () => {
        const memory = memoryBlocks("dev.test.replace");
        const server = await memory.defineProject({ id: "s1", name: "Survival" });
        const plugins = { id: "plugins", name: "Plugins", type: "list<text>", read: () => ["essentials"] };
        const modpack = { id: "modpack", name: "Modpack", type: "text", read: () => "Create" };
        const start = { id: "start", name: "Start", run: () => {} };
        await server.register({ values: [plugins], commands: [start] });
        await server.replace({ values: [modpack], commands: [start] });
        expect(memory.list().map((b) => b.entry).sort()).toEqual(["s1/command.start", "s1/value.modpack"]);
        await expect(memory.read("plugins", {}, { project: "s1" })).rejects.toThrow("is not registered or unavailable");
        expect(await memory.read("modpack", {}, { project: "s1" })).toBe("Create");
        // a broken set replaces nothing
        await expect(server.replace({ values: [{ ...plugins, type: "nope" }] })).rejects.toThrow('the type "nope" is not defined');
        expect(memory.list().map((b) => b.entry).sort()).toEqual(["s1/command.start", "s1/value.modpack"]);
        await server.replace({});
        expect(memory.list()).toEqual([]);
    });
});

describe("a file or an image travels with its bytes", () => {
    const lookup = () => undefined;
    test("a file is made from bytes and read back, and an image is a file of an image type", () => {
        const icon = blockFile("icon.png", "image/png", new Uint8Array([137, 80, 78, 71, 0, 255]));
        expect(icon).toEqual({ name: "icon.png", type: "image/png", data: "iVBORwD/" });
        expect([...blockFileBytes(icon)]).toEqual([137, 80, 78, 71, 0, 255]);
        expect(valueProblem("image", icon, lookup)).toBeNull();
        expect(valueProblem("file", icon, lookup)).toBeNull();
        const world = blockFile("world.zip", "application/zip", new Uint8Array(3));
        expect(valueProblem("file", world, lookup)).toBeNull();
        expect(valueProblem("image", world, lookup)).toBe("expected an image, got world.zip, which is application/zip");
    });

    test("anything else is refused, saying why, and so is a file bigger than a block hands on", () => {
        expect(valueProblem("file", "icon.png", lookup)).toBe('expected a file, got the text "icon.png"');
        expect(valueProblem("file", { name: "a", type: "text/plain", data: "not base64!" }, lookup)).toBe("expected a file whose data is base64");
        expect(valueProblem("file", { name: "", type: "text/plain", data: "" }, lookup)).toBe("expected a file with a name");
        expect(valueProblem("file", { name: "a", type: "plain", data: "" }, lookup)).toContain("with a media type");
        expect(() => blockFile("world.zip", "application/zip", new Uint8Array(MAX_BLOCK_FILE_BYTES + 1))).toThrow("world.zip is 10 MB, more than a block can hand on (10 MB)");
        const big = { name: "big.bin", type: "application/octet-stream", data: "A".repeat(Math.ceil((MAX_BLOCK_FILE_BYTES + 1) / 3) * 4) };
        expect(valueProblem("file", big, lookup)).toContain("more than a block can hand on");
    });

    test("a block takes and gives a file, checked as any other value", async () => {
        const memory = memoryBlocks("dev.test.files");
        await memory.panel.register({
            commands: [{ id: "flip", name: "Flip", inputs: { picture: { type: "image", name: "Picture" } }, output: "image", outputName: "Flipped", run: ({ picture }) => blockFile(picture.name, picture.type, blockFileBytes(picture).reverse()) }],
        });
        const flipped = await memory.run("flip", { picture: blockFile("a.png", "image/png", new Uint8Array([1, 2])) });
        expect([...blockFileBytes(flipped as never)]).toEqual([2, 1]);
        await expect(memory.run("flip", { picture: blockFile("a.txt", "text/plain", new Uint8Array([1])) })).rejects.toThrow('Flip: "Picture": expected an image, got a.txt, which is text/plain');
    });
});
