// The Blocks service on a real daemon, over its real files: a project a
// person asked for is on disk from the start, and one they delete leaves
// nothing behind. A Blocks window makes the calls the page makes.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { PANEL_ID, type PanelState, type ProjectSummary } from "../src/panel";
import { PROJECTS_FILE, projectFlowsPath } from "../src/lib/projects";
import { startBlocksService, startDaemon, startOtherPanel, type BlocksService, type OtherPanel, type TestDaemon } from "./helpers/crane";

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
});
