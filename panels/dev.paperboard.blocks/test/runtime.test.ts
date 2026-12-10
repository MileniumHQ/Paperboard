// The service's runtime: what starts a flow, what it listens to, how many
// runs a project may have, and what stops them. It runs over the real
// project store and the page's own calls; the registry it runs through is
// one in memory that a test fires events on, and its own Projects blocks
// register in PaperAPI's in-memory registry.
import { describe, expect, test } from "bun:test";
import { MAX_LOG, PANEL_ID } from "../src/panel";
import { FLOW_FAILED_EVENT } from "../src/blocks";
import { SECRET_UNUSED_KEPT_MS } from "../src/runtime";
import { testClock } from "./helpers/clock";
import { FLOW_FAILED, GAME, WAIT, flows, joined, onRun, say, setup, until } from "./helpers/runtime";
import { BUILTIN, panelOn, propertyBlockType, registryBlockType, typeRefOn } from "../src/lib/names";

const JOINED_KEY = `${GAME} /event.joined`;

describe("the service's runtime", () => {
    test("an event starts the switched-on flows whose filter holds, and an empty filter takes any", async () => {
        const s = setup();
        await s.ready;
        const alice = await s.make("Alice only", flows(joined("alice", say("hello alice"))));
        const anyone = await s.make("Anyone", flows(joined("", say("hello anyone"))));
        s.fire(JOINED_KEY, { player: "bob" });
        await until("the flow for anyone to run", () => s.said(anyone).length === 1);
        expect(s.said(alice)).toEqual([]);
        s.fire(JOINED_KEY, { player: "alice" });
        await until("both flows to run", () => s.said(alice).length === 1 && s.said(anyone).length === 2);
        expect(s.said(alice)).toEqual(["info: hello alice"]);
    });

    test("listens only while a project that starts from the event is switched on", async () => {
        const s = setup();
        await s.ready;
        const id = await s.make("Greeter", flows(joined("", say("hi"))));
        expect(s.subscribers(JOINED_KEY)).toBe(1);
        await s.call.updateProject({ project: id, enabled: false });
        expect(s.subscribers(JOINED_KEY)).toBe(0);
        s.fire(JOINED_KEY, { player: "bob" });
        await s.call.updateProject({ project: id, enabled: true });
        expect(s.subscribers(JOINED_KEY)).toBe(1);
        // the flow didn't hear the event fired while it was off
        expect(s.said(id)).toEqual([]);
    });

    test("deleting a project stops its runs", async () => {
        const s = setup();
        await s.ready;
        const id = await s.make("Doomed", flows(onRun({ type: WAIT })));
        await s.call.runFlows({ project: id });
        await until("the run to start", () => s.state().running[id] === 1);
        await s.call.deleteProject({ project: id });
        await until("the run to end", () => !s.state().running[id]);
        expect(s.said(id)).toEqual(["info: The run was stopped"]);
    });

    test("a block's progress reaches its project's windows while it runs, and goes when it ends, failed or not", async () => {
        let finish!: (ok: boolean) => void;
        const s = setup({
            commands: {
                download: (_inputs, progress) => {
                    progress(0.25);
                    progress(0.25);
                    progress(0.5);
                    return new Promise((resolve, reject) => (finish = (ok) => (ok ? resolve("done") : reject(new Error("the download broke")))));
                },
            },
        });
        await s.ready;
        const download = { type: registryBlockType({ kind: "command", panelId: GAME, entry: "command.download" }) };
        const id = await s.make("Downloads", flows(onRun(download)));
        await s.call.runFlows({ project: id });
        await until("the download to say how far it is", () => s.progressHeard.length === 2);
        // the block that runs it is the step under the hat; a repeat says nothing new
        expect(s.progressHeard).toEqual([[id, { "hat0.DO": 0.25 }], [id, { "hat0.DO": 0.5 }]]);
        finish(true);
        await until("the run to end", () => !s.state().running[id]);
        expect(s.progressHeard.at(-1)).toEqual([id, undefined]);

        // a failure clears it too
        await s.call.runFlows({ project: id });
        await until("the second download to say how far it is", () => s.progressHeard.length === 5);
        finish(false);
        await until("the second run to end", () => !s.state().running[id]);
        expect(s.progressHeard.slice(3)).toEqual([[id, { "hat0.DO": 0.25 }], [id, { "hat0.DO": 0.5 }], [id, undefined]]);
        expect(s.said(id).at(-1)).toBe("error: the download broke.");

        // Stop cancels the download in its panel and empties its fill at once; what it says after is not shown
        let later!: (done: number) => void;
        let cancelled!: AbortSignal;
        const s2 = setup({
            commands: {
                download: (_inputs, progress, signal) => {
                    progress(0.5);
                    later = progress;
                    cancelled = signal;
                    return new Promise(() => {});
                },
            },
        });
        await s2.ready;
        const stopped = await s2.make("Stopped", flows(onRun(download)));
        await s2.call.runFlows({ project: stopped });
        await until("the third download to say how far it is", () => s2.progressHeard.length === 1);
        await s2.call.stopFlows({ project: stopped });
        await until("the stopped run to end", () => !s2.state().running[stopped]);
        expect(cancelled.aborted).toBe(true);
        later(0.75);
        expect(s2.progressHeard).toEqual([[stopped, { "hat0.DO": 0.5 }], [stopped, undefined]]);
    });

    test("a block of another computer's panel runs on that computer, saying how far it is, and fails there as loudly as here", async () => {
        let finish!: (ok: boolean) => void;
        const s = setup({
            commands: {
                backup: (_inputs, progress) => {
                    progress(0.5);
                    return new Promise((resolve, reject) => (finish = (ok) => (ok ? resolve("done") : reject(new Error("The other computer can't be reached")))));
                },
            },
        });
        await s.ready;
        const there = { type: registryBlockType({ kind: "command", panelId: panelOn(GAME, "c-0123456789abcdef"), entry: "s1/command.backup" }), inputs: {} };
        const here = { type: registryBlockType({ kind: "command", panelId: GAME, entry: "s1/command.backup" }) };
        const id = await s.make("Two computers", flows(onRun({ ...there, next: { block: here } })));
        await s.call.runFlows({ project: id });
        await until("the block there to say how far it is", () => s.progressHeard.length === 1);
        expect(s.progressHeard).toEqual([[id, { "hat0.DO": 0.5 }]]);
        finish(true);
        await until("the block here to run", () => s.ran.length === 2);
        finish(true);
        await until("the run to end", () => !s.state().running[id]);
        expect(s.ran).toEqual([
            { panelId: GAME, command: "backup", inputs: {}, computer: "c-0123456789abcdef" },
            { panelId: GAME, command: "backup", inputs: {} },
        ]);

        await s.call.runFlows({ project: id });
        await until("the third run to start", () => s.ran.length === 3);
        finish(false);
        await until("the failed run to end", () => !s.state().running[id]);
        expect(s.said(id).at(-1)).toBe("error: The other computer can't be reached.");
    });

    test("a value of another computer's panel, and a field of what it gives, are read on that computer", async () => {
        const FAR = "c-0123456789abcdef";
        const s = setup({ values: { best: { name: "pxlkt" } }, fields: { [`${GAME}:player.name`]: (player) => (player as { name: string }).name } });
        await s.ready;
        const best = { type: registryBlockType({ kind: "value", panelId: panelOn(GAME, FAR), entry: "s1/value.best" }), inputs: {} };
        const name = { type: propertyBlockType(typeRefOn(`${GAME}:player`, FAR), "s1"), fields: { FIELD: "name" }, inputs: { VALUE: { block: best } } };
        const id = await s.make("Best friend", flows(onRun({ type: BUILTIN.log, inputs: { TEXT: { block: name } } })));
        await s.call.runFlows({ project: id });
        await until("the run to end", () => !s.state().running[id] && s.said(id).length > 0);
        expect(s.said(id)).toEqual(["info: pxlkt"]);
        expect(s.asked).toEqual([
            { read: "best", panelId: GAME, project: "s1", computer: FAR },
            { field: "name", typeRef: `${GAME}:player`, project: "s1", computer: FAR },
        ]);
    });

    test("each project keeps its own last log lines, and a deleted one's go with it", async () => {
        const s = setup();
        await s.ready;
        const quiet = await s.make("Quiet", flows(onRun(say("daily"))));
        await s.call.runFlows({ project: quiet });
        await until("the quiet flow to log", () => s.said(quiet).length === 1);
        const chatty = await s.make("Chatty", flows(onRun({ type: "controls_repeat_ext", inputs: { TIMES: { shadow: { type: "math_number", fields: { NUM: MAX_LOG + 50 } } }, DO: { block: say("spin") } } })));
        await s.call.runFlows({ project: chatty });
        await until("the chatty flow to log past the cap", () => s.state().log.filter((l) => l.project === chatty).length === MAX_LOG && !s.state().running[chatty]);
        expect(s.said(quiet)).toEqual(["info: daily"]);
        expect(s.said(chatty)).toHaveLength(MAX_LOG);
        await s.call.deleteProject({ project: chatty });
        expect(s.said(chatty)).toEqual([]);
        expect(s.said(quiet)).toEqual(["info: daily"]);
    });

    test('a failed flow fires "When a Flow Fails", but one that flow starts does not fire it again', async () => {
        const s = setup();
        await s.ready;
        const broken = await s.make("Broken", flows(onRun({ type: "pb_no_such_block" })));
        await s.call.runFlows({ project: broken });
        await until("the failure to fire", () => s.fired.length === 1);
        expect(s.fired[0]).toMatchObject({ event: FLOW_FAILED_EVENT, payload: { project: broken } });

        // a When a Flow Fails flow that fails itself
        const watcher = await s.make("Watcher", flows({ type: FLOW_FAILED, inputs: { DO: { block: { type: "pb_no_such_block" } } } }));
        s.fire(`${PANEL_ID} /event.${FLOW_FAILED_EVENT}`, { project: broken, error: "boom" });
        await until("the watcher to fail", () => s.said(watcher).length === 1);
        await until("everything to end", () => Object.keys(s.state().running).length === 0);
        expect(s.fired).toHaveLength(1);
    });

    test("refuses every call while the projects can't be read", async () => {
        const s = setup({
            storage: {
                get: async () => {
                    throw new Error("the disk is gone");
                },
                set: async () => {
                    throw new Error("nothing may be written");
                },
            },
        });
        await s.ready;
        expect(s.state().projectsError).toBe("the disk is gone");
        await expect(s.call.createProject({ name: "x" })).rejects.toThrow("The projects couldn't be read: the disk is gone");
        await expect(s.call.loadFlows({ project: "p-x" })).rejects.toThrow("The projects couldn't be read");
    });
});

test("every window hears whose flows a project holds now: a window's, or a backup's", async () => {
    const s = setup();
    await s.ready;
    const id = await s.make("Mine", flows(onRun(say("one"))));
    await expect(s.call.saveFlows({ project: "gone", flows: flows(onRun(say("x"))), preview: null, by: "b window" })).rejects.toThrow("no project");
    await s.runtime.backup.beforeRestore(null);
    await s.runtime.backup.restored();
    expect(s.saves).toEqual([{ project: id, by: "a window" }, { project: id, by: null }]);
});

describe("backups", () => {
    test("hold changes back while the files are copied, then go on", async () => {
        const s = setup();
        await s.ready;
        const id = await s.make("Mine", flows(onRun(say("one"))));
        expect(await s.runtime.backup.beforeBackup(null)).toEqual({ paths: [""] });
        let written = false;
        const saving = s.call.saveFlows({ project: id, flows: flows(onRun(say("two"))), preview: null, by: "a window" }).then(() => (written = true));
        await new Promise((resolve) => setImmediate(resolve));
        expect(written).toBe(false);
        await s.runtime.backup.resume();
        await saving;
        expect(written).toBe(true);
    });

    test("a restore reads the projects the backup's files hold and stops the runs", async () => {
        const s = setup();
        await s.ready;
        const kept = await s.make("Kept", flows(onRun({ type: WAIT })));
        await s.call.runFlows({ project: kept });
        await until("the run to start", () => s.state().running[kept] === 1);
        const index = structuredClone(s.files.get("projects.json")) as { projects: { id: string }[] };
        await s.runtime.backup.beforeRestore(null);
        // the files the daemon swaps in: a project the backup never had, and one only it has
        s.files.set("projects.json", { version: 1, projects: [{ id: "p-old", name: "Old", enabled: true, createdAt: 1, editedAt: 1 }] });
        s.files.set("projects/p-old.json", flows(onRun(say("old"))));
        await s.runtime.backup.restored();
        expect(index.projects.map((p) => p.id)).toEqual([kept]);
        expect(s.state().projects.map((p) => p.name)).toEqual(["Old"]);
        await until("the run to stop", () => !s.state().running[kept]);
        await expect(s.call.loadFlows({ project: kept })).rejects.toThrow("no project");
        expect(s.said("p-old")).toEqual([]);
    });

    test("a restore that fails keeps the changes held until the files are back, then they land", async () => {
        const s = setup();
        await s.ready;
        const id = await s.make("Mine", flows(onRun(say("one"))));
        const original = structuredClone(s.files.get("projects.json"));
        await s.runtime.backup.beforeRestore(null);
        let renamed = false;
        const renaming = s.call.updateProject({ project: id, name: "Renamed" }).then(() => (renamed = true));
        s.files.set("projects.json", { projects: "damaged" });
        await expect(s.runtime.backup.restored()).rejects.toThrow("damaged");
        await new Promise((resolve) => setImmediate(resolve));
        // the held change has not run against the damaged files
        expect(renamed).toBe(false);
        expect(s.runtime.backup.paused()).toBe(true);
        // the daemon puts the files back and says so
        s.files.set("projects.json", original);
        await s.runtime.backup.resume();
        await renaming;
        expect(s.state().projects.map((p) => p.name)).toEqual(["Renamed"]);
        expect((s.files.get("projects.json") as { projects: { name: string }[] }).projects[0].name).toBe("Renamed");
        expect((await s.call.loadFlows({ project: id })).workspace.blocks?.blocks).toHaveLength(1);
    });

    test("a target is refused, as Blocks backs up as a whole", async () => {
        const s = setup();
        await s.ready;
        await expect(s.runtime.backup.beforeBackup("x")).rejects.toThrow("no \"x\" to back up");
    });
});

// the panel's own blocks, as another project's flow runs them
describe("the Projects blocks", () => {
    test("list the projects", async () => {
        const s = setup();
        await s.ready;
        const kept = await s.make("Server tools", flows(onRun(say("hi"))));
        expect(await s.registry.read("projects")).toEqual([kept]);
        expect(await s.registry.property("project", "name", kept)).toBe("Server tools");
        expect(await s.registry.property("project", "flows", kept)).toBe(1);
        expect(s.registry.list().map((b) => b.entry).sort()).toEqual(
            [
                "command.create-project",
                "command.delete-project",
                "command.duplicate-project",
                "command.rename-project",
                "command.run-project",
                "command.stop-project",
                "command.turn-off-project",
                "command.turn-on-project",
                "event.flow-failed",
                "type.project",
                "value.projects",
            ].sort(),
        );
    });

    test("turn a project off and on, as its switch does, and every window hears it", async () => {
        const s = setup();
        await s.ready;
        const id = await s.make("Mine", flows(onRun(say("hi"))));
        await s.registry.run("turn-off-project", { project: id });
        expect(s.state().projects.find((p) => p.id === id)!.enabled).toBe(false);
        expect(await s.registry.property("project", "on", id)).toBe(false);
        await s.registry.run("turn-on-project", { project: id });
        expect(s.state().projects.find((p) => p.id === id)!.enabled).toBe(true);
    });

    test("run and stop a project, and say how many", async () => {
        const s = setup();
        await s.ready;
        const id = await s.make("Mine", flows(onRun({ type: WAIT })));
        expect(await s.registry.run("run-project", { project: id })).toBe(1);
        expect(await s.registry.property("project", "running", id)).toBe(true);
        expect(await s.registry.run("stop-project", { project: id })).toBe(1);
        await until("the run to end", () => !s.state().running[id]);
        expect(await s.registry.property("project", "running", id)).toBe(false);
    });

    test("create, rename, duplicate and delete a project, its runs stopping with it", async () => {
        const s = setup();
        await s.ready;
        const made = await s.registry.run<string>("create-project", { name: "Tools" });
        expect(s.state().projects.find((p) => p.id === made)!.name).toBe("Tools");
        // left without a name, it's named as the New button names one
        const unnamed = await s.registry.run<string>("create-project", {});
        expect(await s.registry.property("project", "name", unnamed)).not.toBe("");
        await s.registry.run("rename-project", { project: made, name: "Server tools" });
        expect(await s.registry.property("project", "name", made)).toBe("Server tools");
        const id = await s.make("Waiter", flows(onRun({ type: WAIT })));
        const copy = await s.registry.run<string>("duplicate-project", { project: id });
        expect(await s.registry.property("project", "name", copy)).toBe("Copy of Waiter");
        expect(await s.registry.property("project", "flows", copy)).toBe(1);
        await s.call.runFlows({ project: id });
        await until("the run to start", () => s.state().running[id] === 1);
        await s.registry.run("delete-project", { project: id });
        await until("the run to end", () => !s.state().running[id]);
        expect(s.state().projects.map((p) => p.id)).not.toContain(id);
        await expect(s.registry.run("delete-project", { project: id })).rejects.toThrow("no project");
        await expect(s.registry.run("rename-project", { project: made, name: "" })).rejects.toThrow();
    });

    test("a project that doesn't exist fails the block and says so", async () => {
        const s = setup();
        await s.ready;
        await expect(s.registry.run("run-project", { project: "p-gone" })).rejects.toThrow("no project");
        await expect(s.registry.property("project", "name", "p-gone")).rejects.toThrow("no project");
    });
});

describe("the Secret blocks' secrets", () => {
    const A = "secret.0a0a0a0a-0000-4000-8000-00000000000a";
    const B = "secret.0b0b0b0b-0000-4000-8000-00000000000b";
    const C = "secret.0c0c0c0c-0000-4000-8000-00000000000c";
    const logSecret = (name: string) => onRun({ type: BUILTIN.log, inputs: { TEXT: { block: { type: BUILTIN.secret, fields: { SECRET: name } } } } });

    test("a run logs one as •••••, and the daemon is let go of it once the run ends", async () => {
        const s = setup({ vault: new Map([[A, "tok-4242"]]) });
        await s.ready;
        const id = await s.make("Bot", flows(logSecret(A)));
        await s.call.runFlows({ project: id });
        await until("the run to log", () => s.said(id).length === 1);
        expect(s.said(id)).toEqual(["info: •••••"]);
        await until("the run to let go of it", () => s.kept.size === 0 && !s.state().running[id]);
    });

    test("one no flow names is forgotten a day on, so an open editor's Undo can bring it back, and the vault's other names stay", async () => {
        const time = testClock(Date.UTC(2026, 11, 9));
        const s = setup({ clock: time.clock, vault: new Map([[A, "one"], ["token.bot", "not a Secret block's"]]) });
        await s.ready;
        const id = await s.make("Bot", flows(logSecret(A)));
        // an editor replaced A with B; another editor set C, which its next save names
        s.vault.set(B, "two");
        s.vault.set(C, "three");
        await s.call.saveFlows({ project: id, flows: flows(logSecret(B)), preview: null, by: "a window" });
        expect([...s.vault.keys()].sort()).toEqual([A, B, C, "token.bot"].sort());
        time.sleep(SECRET_UNUSED_KEPT_MS - 1);
        await s.call.saveFlows({ project: id, flows: flows(logSecret(B), logSecret(C)), preview: null, by: "a window" });
        expect([...s.vault.keys()].sort()).toEqual([A, B, C, "token.bot"].sort());
        time.sleep(1);
        await s.call.saveFlows({ project: id, flows: flows(logSecret(B), logSecret(C)), preview: null, by: "a window" });
        expect([...s.vault.keys()].sort()).toEqual([B, C, "token.bot"].sort());
        await s.call.deleteProject({ project: id });
        expect([...s.vault.keys()].sort()).toEqual([B, C, "token.bot"].sort());
        time.sleep(SECRET_UNUSED_KEPT_MS);
        await s.call.saveFlows({ project: await s.make("Other", flows(say("no secret"))), flows: flows(say("no secret")), preview: null, by: "a window" });
        expect([...s.vault.keys()]).toEqual(["token.bot"]);
    });

    test("nothing is forgotten while a project can't be read: its flows may name any", async () => {
        const files = new Map<string, unknown>([
            ["projects.json", { version: 1, projects: [{ id: "p-bad", name: "Bad", enabled: false, createdAt: 1, editedAt: 1 }] }],
            ["projects/p-bad.json", { workspace: {}, schemas: "broken" }],
        ]);
        const s = setup({ files, vault: new Map([[A, "one"], [B, "two"]]) });
        await s.ready;
        const id = await s.make("Bot", flows(logSecret(B)));
        expect(s.state().projects.find((p) => p.id === "p-bad")!.loadError).toBeTruthy();
        await s.call.saveFlows({ project: id, flows: flows(say("no secret")), preview: null, by: "a window" });
        expect([...s.vault.keys()].sort()).toEqual([A, B].sort());
    });
});
