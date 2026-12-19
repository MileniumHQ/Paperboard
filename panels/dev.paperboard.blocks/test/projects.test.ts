// The project store: where every project's flows are kept, and that nothing
// a person made is lost or half-written. The storage is an in-memory map with
// the same contract as the panel's config (JSON by path), so these run the
// real store with no daemon.
import { describe, expect, setSystemTime, test } from "bun:test";
import { PROJECTS_FILE, PROJECTS_VERSION, ProjectStore, projectFlowsPath, type ProjectStorage } from "../src/lib/projects";
import type { SavedFlows } from "../src/panel";
import { BUILTIN } from "../src/lib/names";

function memory(initial: Record<string, unknown> = {}) {
    const files = new Map<string, unknown>(Object.entries(initial));
    const writes: string[] = [];
    let failing: string | null = null;
    const storage: ProjectStorage = {
        get: async (path) => structuredClone(files.get(path) ?? null),
        set: async (value, path) => {
            if (failing && path === failing) throw new Error("the disk is full");
            writes.push(path);
            files.set(path, structuredClone(value));
        },
    };
    return { storage, files, writes, failOn: (path: string | null) => (failing = path) };
}

const flows = (...types: string[]): SavedFlows => ({
    workspace: { blocks: { languageVersion: 0, blocks: types.map((type, i) => ({ type, id: `b${i}`, x: 0, y: i * 100 })) } },
    schemas: {},
});

const index = (files: Map<string, unknown>) => files.get(PROJECTS_FILE) as { version: number; projects: { id: string; name: string; enabled: boolean }[] };

describe("the first open", () => {
    test("with nothing saved, starts an empty project list", async () => {
        const mem = memory();
        const store = new ProjectStore(mem.storage);
        await store.open();
        expect(store.list()).toEqual([]);
        expect(index(mem.files)).toEqual({ version: PROJECTS_VERSION, projects: [] });
    });
});

describe("the project list", () => {
    test("a damaged one, or one from a newer Blocks, is refused and never overwritten", async () => {
        for (const saved of [{ projects: "no" }, { version: PROJECTS_VERSION + 1, projects: [] }, { projects: [{ id: "../x", name: "Bad" }] }]) {
            const mem = memory({ [PROJECTS_FILE]: saved });
            await expect(new ProjectStore(mem.storage).open()).rejects.toThrow();
            expect(mem.writes).toEqual([]);
        }
        expect(() => projectFlowsPath("../escape")).toThrow("not a project id");
    });

    test("a project that can't be read says why and keeps its file; the others still open", async () => {
        const mem = memory({
            [PROJECTS_FILE]: { version: 1, projects: [{ id: "p-good", name: "Good" }, { id: "p-bad", name: "Bad" }] },
            [projectFlowsPath("p-good")]: flows(BUILTIN.onRun),
            [projectFlowsPath("p-bad")]: { workspace: {}, schemas: "broken" },
        });
        const store = new ProjectStore(mem.storage);
        await store.open();
        expect(store.summaryOf("p-bad").loadError).toContain("no block schemas");
        expect(() => store.flows("p-bad")).toThrow("couldn't be read");
        expect(store.running().map((p) => p.id)).toEqual(["p-good"]);
        expect(mem.writes).toEqual([]);
    });
});

describe("a new project", () => {
    test("is written at once, empty or not", async () => {
        const mem = memory();
        const store = new ProjectStore(mem.storage);
        await store.open();
        const made = await store.create();
        expect(mem.files.get(projectFlowsPath(made.id))).toEqual({ workspace: {}, schemas: {} });
        expect(index(mem.files).projects.map((p) => p.id)).toEqual([made.id]);

        // a restart still has it
        const again = new ProjectStore(mem.storage);
        await again.open();
        expect(again.list().map((p) => p.name)).toEqual(["Untitled project"]);
    });
});

describe("changing a project", () => {
    test("a save that can't write the list is taken back, and says why", async () => {
        const mem = memory();
        const store = new ProjectStore(mem.storage);
        await store.open();
        const made = await store.create("Mine");
        await store.save(made.id, flows(BUILTIN.onRun), null);
        mem.failOn(PROJECTS_FILE);
        await expect(store.update(made.id, { name: "Renamed" })).rejects.toThrow("the disk is full");
        expect(store.summaryOf(made.id).name).toBe("Mine");
        expect(index(mem.files).projects[0]!.name).toBe("Mine");
    });

    test("a miniature drawn on opening isn't an edit: the project keeps its place in the list", async () => {
        const mem = memory();
        const store = new ProjectStore(mem.storage);
        await store.open();
        const made = await store.create("Mine");
        await store.save(made.id, flows(BUILTIN.onRun), null);
        const editedAt = store.summaryOf(made.id).editedAt;
        const preview = { bounds: { x: 0, y: 0, w: 10, h: 10 }, blocks: [{ x: 0, y: 0, path: "M0 0H10V10H0Z", fill: "events" }] };
        // an hour on, so an edit would show
        setSystemTime(new Date(Date.now() + 3_600_000));
        try {
            await store.setPreview(made.id, preview);
        } finally {
            setSystemTime();
        }
        expect(store.summaryOf(made.id)).toMatchObject({ editedAt, preview });
        expect(index(mem.files).projects[0]).toMatchObject({ editedAt, preview });
    });

    test("a miniature drawn on opening doesn't replace one saved since", async () => {
        const mem = memory();
        const store = new ProjectStore(mem.storage);
        await store.open();
        const made = await store.create("Mine");
        await store.save(made.id, flows(BUILTIN.onRun), null);
        const block = { x: 0, y: 0, path: "M0 0H10V10H0Z", fill: "events" };
        const saved = { bounds: { x: 0, y: 0, w: 20, h: 10 }, blocks: [block, { ...block, x: 10 }] };
        const stale = { bounds: { x: 0, y: 0, w: 10, h: 10 }, blocks: [block] };
        // another window edits, and saves its miniature, while this one draws the flows it opened
        await store.save(made.id, flows(BUILTIN.onRun), saved);
        await store.setPreview(made.id, stale);
        expect(store.summaryOf(made.id).preview).toEqual(saved);
        expect(index(mem.files).projects[0]).toMatchObject({ preview: saved });
    });

    test("a change that fails says exactly what happened, and what wasn't done stays undone", async () => {
        const mem = memory();
        // a project file can be written, but not removed, while the list can't be written
        let listWrites = true;
        const store = new ProjectStore({
            get: mem.storage.get,
            set: async (value, path) => {
                if (path === PROJECTS_FILE && !listWrites) throw new Error("the list can't be written");
                if (path?.startsWith("projects/") && value === null) throw new Error("the folder is read-only");
                return mem.storage.set(value, path);
            },
        });
        await store.open();
        const made = await store.create("Mine");
        await store.save(made.id, flows(BUILTIN.onRun), null);

        // refused halfway through: neither part of the change is kept
        await expect(store.update(made.id, { name: "Renamed", enabled: "yes" })).rejects.toThrow("enabled is true or false");
        expect(store.summaryOf(made.id).name).toBe("Mine");
        expect(store.list()).toHaveLength(1);

        // not made: why comes first, then the cleanup that failed after it
        listWrites = false;
        const copy = store.duplicate(made.id);
        await expect(copy).rejects.toThrow(/^the list can't be written .*wasn't removed either: the folder is read-only$/);
        expect(store.list().map((p) => p.name)).toEqual(["Mine"]);
        listWrites = true;

        // deleted, though its file stays: it says so, and the project is gone
        await expect(store.remove(made.id)).rejects.toThrow(`"Mine" was deleted, but its file ${projectFlowsPath(made.id)} wasn't removed: the folder is read-only`);
        expect(store.has(made.id)).toBe(false);
        expect(index(mem.files).projects).toEqual([]);
    });

    test("a copy has the same flows under its own file", async () => {
        const mem = memory();
        const store = new ProjectStore(mem.storage);
        await store.open();
        const made = await store.create("Mine");
        await store.save(made.id, flows(BUILTIN.onRun, "text"), null);
        const copy = await store.duplicate(made.id);
        expect(copy.name).toBe("Copy of Mine");
        expect(mem.files.get(projectFlowsPath(copy.id))).toEqual(flows(BUILTIN.onRun, "text"));
    });

    test("a copy asked for while a save of its project is waiting has what that save wrote", async () => {
        const mem = memory();
        const store = new ProjectStore(mem.storage);
        await store.open();
        const made = await store.create("Mine");
        await store.save(made.id, flows(BUILTIN.onRun), null);
        // another window's save, still queued when this window asks for the copy
        const saving = store.save(made.id, flows(BUILTIN.onRun, "text"), null);
        const copy = await store.duplicate(made.id);
        await saving;
        expect(store.flows(copy.id)).toEqual(flows(BUILTIN.onRun, "text"));
    });

    test("switched off, its flows don't run; deleted, its file goes", async () => {
        const mem = memory();
        const store = new ProjectStore(mem.storage);
        await store.open();
        const made = await store.create("Mine");
        await store.save(made.id, flows(BUILTIN.onRun), null);
        await store.update(made.id, { enabled: false });
        expect(store.running()).toEqual([]);
        expect(index(mem.files).projects[0]!.enabled).toBe(false);

        await store.remove(made.id);
        expect(store.list()).toEqual([]);
        expect(index(mem.files).projects).toEqual([]);
        expect(mem.files.get(projectFlowsPath(made.id))).toBeNull();
    });
});
