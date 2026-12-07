import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { getTransport } from "@mileniumhq/paperapi";
import { clearWorkloads, testDaemon } from "./helpers/crane";
import { call, panelFiles, PANEL_ID, serviceState, startService, stopServices } from "./helpers/service";
import { stateWhere, until } from "./helpers/wait";

// each wait below has its own bound; a test as a whole may take longer than bun's 5 s default
setDefaultTimeout(60_000);

const FILE = "saved-commands.json";

afterEach(async () => {
    await stopServices();
    await clearWorkloads();
});

/** the shared list as the daemon keeps it, in its order */
async function sharedLabels(): Promise<string[]> {
    const { values } = await getTransport().call("shared:list", { panelId: PANEL_ID });
    const commands = Object.values(values.commands ?? {}) as { label: string; place: number }[];
    return commands.sort((a, b) => a.place - b.place).map((c) => c.label);
}

// The saved-commands file is never overwritten blindly.
describe("the saved-commands file is never overwritten blindly", () => {
    const unreadable: [string, string, string][] = [
        ["a file that isn't JSON", "{ not json", "Saved commands could not be read"],
        ["a document that isn't an object", JSON.stringify(["ls"]), "the saved commands file is not an object"],
        ["an unknown version", JSON.stringify({ version: 2, commands: [], lastRuns: {}, running: [] }), "the saved commands file has version 2, expected 1"],
        ["a list that isn't a list", JSON.stringify({ version: 1, commands: "ls", lastRuns: {} }), "the saved commands file has no command list"],
        ["an entry without a valid id", JSON.stringify({ version: 1, commands: [{ id: "../x", label: "x", command: "ls" }] }), "the saved commands file has an entry without a valid id"],
        ["a malformed run record", JSON.stringify({ version: 1, commands: [], running: [{ commandId: "cmd_a" }] }), "the saved commands file has a malformed run record"],
    ];
    for (const [what, content, reason] of unreadable) {
        test(`${what} is reported, Add is refused, and the file is left as it was`, async () => {
            const dir = await panelFiles({ [FILE]: content });
            await startService();
            const state = await serviceState();
            expect(state.savedCommandsError).toContain(reason);
            // unknown is not empty: nothing is offered as the list
            expect(state.savedCommands).toEqual([]);
            await expect(call.saveCommand({ label: "Build", command: "make" })).rejects.toThrow(reason);
            await expect(call.removeSavedCommand({ id: "cmd_a" })).rejects.toThrow(reason);
            await expect(call.runSavedCommand({ id: "cmd_a" })).rejects.toThrow(reason);
            expect(fs.readFileSync(path.join(dir, FILE), "utf8")).toBe(content);
        });
    }

    test("reading again keeps the error and says why while the file is still damaged, and recovers the list once it is mended", async () => {
        const dir = await panelFiles({ [FILE]: "{ not json" });
        await startService();
        expect((await serviceState()).savedCommandsError).toContain("Saved commands could not be read");

        await expect(call.reloadSavedCommands()).rejects.toThrow("Saved commands could not be read");
        expect((await serviceState()).savedCommandsError).toContain("Saved commands could not be read");
        expect(fs.readFileSync(path.join(dir, FILE), "utf8")).toBe("{ not json");

        fs.writeFileSync(path.join(dir, FILE), JSON.stringify({ version: 1, commands: [{ id: "cmd_a", label: "Build", command: "make" }], lastRuns: {}, running: [] }));
        await call.reloadSavedCommands();
        const state = await stateWhere(PANEL_ID, (s: any) => s.savedCommands.length === 1 && s.savedCommandsError === "", "the list read again");
        expect(state.savedCommands.map((c: any) => c.label)).toEqual(["Build"]);
        // writes work again, and reading again once it is read is nothing to do
        await call.reloadSavedCommands();
        await call.saveCommand({ label: "Test", command: "make test" });
        expect(await sharedLabels()).toEqual(["Build", "Test"]);
        // the file keeps a copy of the shared list, which isn't moved again
        const file = await until("the copy to have both", () => JSON.parse(fs.readFileSync(path.join(dir, FILE), "utf8")), (doc) => doc.commands.length === 2);
        expect(file.shared).toBe(true);
        expect(file.commands.map((c: any) => c.label)).toEqual(["Build", "Test"]);
    });

    // Inventory: Updates — a Terminal from before the list was shared still reads it after a downgrade.
    test("the file keeps a copy of the shared list for an older Terminal, and its copy brings nothing back", async () => {
        const removed = { id: "cmd_gone", label: "Gone", command: "echo gone" };
        const dir = await panelFiles({ [FILE]: JSON.stringify({ version: 1, commands: [removed], shared: true, lastRuns: {}, running: [] }) });
        await startService();
        await stateWhere(PANEL_ID, (s: any) => s.savedCommandsError === "", "the list read");
        const copy = () => JSON.parse(fs.readFileSync(path.join(dir, FILE), "utf8")).commands.map((c: any) => c.label);
        // what was removed while this Terminal was off stays removed, here and in its copy
        await until("the copy to follow the list", copy, (labels) => labels.length === 0);
        expect(await sharedLabels()).toEqual([]);

        const id = await call.saveCommand({ label: "Build", command: "make" });
        await call.saveCommand({ label: "Test", command: "make test" });
        await until("the copy to have both", copy, (labels) => labels.join() === "Build,Test");
        await call.removeSavedCommand({ id });
        const lint = await call.saveCommand({ label: "Lint", command: "make lint" });
        await call.saveCommand({ label: "Keep", command: "make keep" });
        await until("the copy to have three", copy, (labels) => labels.join() === "Test,Lint,Keep");

        // a list an older Terminal changed has no mark: what it added is moved in, what another computer
        // removed meanwhile stays removed, and nothing is taken out for being missing from it
        await stopServices();
        const older = JSON.parse(fs.readFileSync(path.join(dir, FILE), "utf8"));
        delete older.shared;
        older.commands = older.commands.filter((c: any) => c.label !== "Test");
        older.commands.push({ id: "cmd_older", label: "Older", command: "echo older" });
        fs.writeFileSync(path.join(dir, FILE), JSON.stringify(older));
        await getTransport().call("shared:set", { panelId: PANEL_ID, field: "commands", name: lint, value: null });
        await startService();
        await stateWhere(PANEL_ID, (s: any) => s.savedCommands.map((c: any) => c.label).join() === "Test,Keep,Older", "the older Terminal's command moved in");
        expect(await sharedLabels()).toEqual(["Test", "Keep", "Older"]);
        await until("the copy to be marked again", () => JSON.parse(fs.readFileSync(path.join(dir, FILE), "utf8")).shared, (shared) => shared === true);
    });

    // Inventory: Data loss — no file is no list, never one with every command removed.
    test("a missing, empty or older Terminal's file next to the copy's ids leaves the shared list as it is", async () => {
        // the last is an older Terminal's list beside ids it never had: the two files out of step
        for (const file of [undefined, "{}", JSON.stringify({ version: 1, commands: [], lastRuns: {}, running: [] })]) {
            await panelFiles(file === undefined ? { "saved-commands-copied.json": { ids: ["cmd_kept"] } } : { [FILE]: file, "saved-commands-copied.json": { ids: ["cmd_kept"] } });
            await getTransport().call("shared:set", { panelId: PANEL_ID, field: "commands", name: "cmd_kept", value: { label: "Kept", command: "echo kept", place: 1 } });
            await startService();
            await stateWhere(PANEL_ID, (s: any) => s.savedCommandsError === "" && s.savedCommands.length === 1, "the shared list read");
            expect(await sharedLabels()).toEqual(["Kept"]);
            await stopServices();
        }
    });

    test("adds and removes sent at once are applied one after another, each saved before it shows", async () => {
        await panelFiles();
        await startService();
        const ids = await Promise.all(["one", "two", "three", "four"].map((name) => call.saveCommand({ label: name, command: `echo ${name}` })));
        expect(new Set(ids).size).toBe(4);
        expect(await sharedLabels()).toEqual(["one", "two", "three", "four"]);
        await Promise.all([call.removeSavedCommand({ id: ids[1] }), call.saveCommand({ label: "five", command: "echo five" }), call.removeSavedCommand({ id: ids[3] })]);
        const labels = await sharedLabels();
        expect(labels).toEqual(["one", "three", "five"]);
        const state = await stateWhere<any>(PANEL_ID, (s) => s.savedCommands.length === 3, "the list to show three commands");
        expect(state.savedCommands.map((c: any) => c.label)).toEqual(labels);
    });

    test("a save that fails leaves the list as it was", async () => {
        await panelFiles();
        await startService();
        const kept = await call.saveCommand({ label: "Keep", command: "echo keep" });
        const before = await sharedLabels();
        // the daemon writes what is shared atomically beside itself: a folder
        // it can't write to fails the save
        const dir = path.join((await testDaemon()).dataDir, "sync");
        const mode = fs.statSync(dir).mode;
        fs.chmodSync(dir, 0o555);
        try {
            await expect(call.saveCommand({ label: "New", command: "echo new" })).rejects.toThrow(/The command was not saved: .*(EACCES|permission denied)/i);
            await expect(call.removeSavedCommand({ id: kept })).rejects.toThrow(/The command was not removed: .*(EACCES|permission denied)/i);
        } finally {
            fs.chmodSync(dir, mode);
        }
        expect(await sharedLabels()).toEqual(before);
        expect((await serviceState()).savedCommands.map((c: any) => c.label)).toEqual(["Keep"]);
        expect((await serviceState<{ savedCommands: any[] }>()).savedCommands.map((c) => c.id)).toEqual([kept]);
    });

    test("a command name with a NUL or control character is refused and never synced", async () => {
        const dir = await panelFiles();
        await startService();
        await expect(call.saveCommand({ label: "be\0fore", command: "echo null" })).rejects.toThrow("NUL");
        await expect(call.saveCommand({ label: "line\nbreak", command: "echo nl" })).rejects.toThrow("control character");
        await expect(call.saveCommand({ label: "esc\x1bseq", command: "echo esc" })).rejects.toThrow("control character");
        expect(await sharedLabels()).toEqual([]);
        expect((await serviceState()).savedCommands).toEqual([]);
        const saved = path.join(dir, FILE);
        if (fs.existsSync(saved)) expect(fs.readFileSync(saved, "utf8")).not.toContain("\\u0000");
    });
});
