// The Blocks service on a real daemon, over its real files: a project a
// person asked for is on disk from the start, and one they delete leaves
// nothing behind. A Blocks window makes the calls the page makes.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { PANEL_ID, type PanelState, type ProjectSummary, type SavedFlows } from "../src/panel";
import { PROJECTS_FILE, projectFlowsPath } from "../src/lib/projects";
import { registryBlockType } from "../src/lib/names";
import { startBlocksService, startDaemon, startOtherPanel, type BlocksService, type OtherPanel, type TestDaemon } from "./helpers/crane";
import { identified, onRun, text, type Draft } from "./helpers/runtime";
import { waitFor } from "testkit/wait";

setDefaultTimeout(60_000);

let daemon: TestDaemon;
beforeAll(async () => {
    daemon = await startDaemon();
});
afterAll(async () => {
    await daemon.stop();
});

async function withService(work: (service: BlocksService, window: OtherPanel) => Promise<void>, keep = false): Promise<void> {
    const service = await startBlocksService(daemon, { projects: [] });
    const window = await startOtherPanel(daemon, PANEL_ID, "Blocks", "window");
    try {
        await work(service, window);
    } finally {
        await window.stop();
        // a restart keeps the files: stop the process only
        if (keep) await service.stopProcess();
        else await service.stop();
    }
}

const projectsCommand = (entry: string) => registryBlockType({ kind: "command", panelId: PANEL_ID, entry: `command.${entry}` });
const then = (...steps: Draft[]): Draft => {
    const [first, ...rest] = steps;
    return rest.length ? { ...first!, next: { block: then(...rest) } } : first!;
};
const meta = (id: string, name: string) => ({ id, name, enabled: true, createdAt: 0, editedAt: 0, preview: null });

const listed = (storage: string) => (JSON.parse(fs.readFileSync(path.join(storage, PROJECTS_FILE), "utf8")) as { projects: { id: string }[] }).projects.map((p) => p.id);

describe("the Blocks service on a daemon", () => {
    test("a new project is kept, empty, through a restart with no page open", async () => {
        let made!: ProjectSummary;
        let storage!: string;
        await withService(async (service, window) => {
            storage = service.storage;
            made = await window.ask<ProjectSummary>({ do: "call", name: "createProject", input: {} });
            // written at once, with no save from the page and no page left open
            expect(listed(storage)).toEqual([made.id]);
            expect(fs.existsSync(path.join(storage, projectFlowsPath(made.id)))).toBe(true);
        }, true);
        const service = await startBlocksService(daemon, null);
        const window = await startOtherPanel(daemon, PANEL_ID, "Blocks", "window");
        try {
            const state = await window.ask<PanelState>({ do: "state" });
            expect(state.projects.map((p) => p.name)).toEqual([made.name]);
        } finally {
            await window.stop();
            await service.stop();
        }
    });

    test("a deleted project leaves no file behind", async () => {
        await withService(async (service, window) => {
            const made = await window.ask<ProjectSummary>({ do: "call", name: "createProject", input: { name: "Doomed" } });
            const file = path.join(service.storage, projectFlowsPath(made.id));
            expect(fs.existsSync(file)).toBe(true);
            await window.ask({ do: "call", name: "deleteProject", input: { project: made.id } });
            expect(listed(service.storage)).toEqual([]);
            expect(fs.existsSync(file)).toBe(false);
        });
    });

    test("a flow renames, duplicates and deletes the projects beside it, whose files go with them", async () => {
        const flow: SavedFlows = {
            workspace: {
                blocks: {
                    languageVersion: 0,
                    blocks: [
                        identified(
                            onRun(
                                then(
                                    { type: projectsCommand("rename-project"), inputs: { project: text("p-keep"), name: text("Kept") } },
                                    { type: projectsCommand("duplicate-project"), inputs: { project: text("p-keep") } },
                                    { type: projectsCommand("delete-project"), inputs: { project: text("p-doomed") } },
                                    { type: projectsCommand("create-project"), inputs: { name: text("Made") } },
                                ),
                            ),
                            "hat",
                        ),
                    ],
                },
            },
            schemas: {},
        };
        const empty: SavedFlows = { workspace: {}, schemas: {} };
        const service = await startBlocksService(daemon, {
            projects: [meta("p-flow", "Flow"), meta("p-keep", "Keep"), meta("p-doomed", "Doomed")],
            flows: { "p-flow": flow, "p-keep": empty, "p-doomed": empty },
        });
        const window = await startOtherPanel(daemon, PANEL_ID, "Blocks", "window");
        try {
            expect(await window.ask({ do: "call", name: "runFlows", input: { project: "p-flow" } })).toBe(1);
            const state = await waitFor(
                "the run to end",
                async () => {
                    const now = await window.ask<PanelState>({ do: "state" });
                    return !now.running["p-flow"] && now.projects.length === 4 && now;
                },
                { timeoutMs: 30_000, intervalMs: 100 },
            );
            expect(state.log.filter((line) => line.level === "error")).toEqual([]);
            expect(state.projects.map((p) => p.name).sort()).toEqual(["Copy of Kept", "Flow", "Kept", "Made"]);
            expect(listed(service.storage)).not.toContain("p-doomed");
            expect(fs.existsSync(path.join(service.storage, projectFlowsPath("p-doomed")))).toBe(false);
            for (const id of listed(service.storage)) expect(fs.existsSync(path.join(service.storage, projectFlowsPath(id)))).toBe(true);
        } finally {
            await window.stop();
            await service.stop();
        }
    });
});
