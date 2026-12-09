// Files through a flow, on a real daemon: a file bigger than one daemon
// message (20 MB) is handed from one panel's block to another's, kept in a
// variable between them, and fetched from the web as a file. Its bytes move
// over HTTP, never through the Blocks service's memory or the WebSocket, and
// nothing is left kept once the run ends.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import type { PanelState, SavedFlows } from "../src/panel";
import { PANEL_ID } from "../src/panel";
import { BUILTIN, registryBlockType } from "../src/lib/names";
import { BIG_FILE_BYTES, bigFile, measure } from "./helpers/bigFile";
import { startBlocksService, startDaemon, startOtherPanel, type BlocksService, type OtherPanel, type TestDaemon } from "./helpers/crane";
import { identified, onRun, text, type Draft } from "./helpers/runtime";
import { waitFor } from "testkit/wait";

setDefaultTimeout(120_000);

const FILES = "dev.test.files";
const BIG = registryBlockType({ kind: "value", panelId: FILES, entry: "value.big" });
const MEASURE = registryBlockType({ kind: "value", panelId: FILES, entry: "value.measure" });
const F = { id: "f-var" };

const set = (value: Draft): Draft => ({ type: "variables_set", fields: { VAR: F }, inputs: { VALUE: { block: value } } });
const kept: Draft = { type: "variables_get", fields: { VAR: F } };
const log = (what: Draft): Draft => ({ type: BUILTIN.log, inputs: { TEXT: { block: what } } });
const measured = (file: Draft): Draft => ({ type: MEASURE, inputs: { file: { block: file } } });
const then = (...steps: Draft[]): Draft => {
    const [first, ...rest] = steps;
    return rest.length ? { ...first!, next: { block: then(...rest) } } : first!;
};

let daemon: TestDaemon;
let files: OtherPanel;
let service: BlocksService;
let window: OtherPanel;
let web: ReturnType<typeof Bun.serve>;
const allowed: Set<number> = (globalThis as any)[Symbol.for("paperboard.blocks.test.ports")];

beforeAll(async () => {
    daemon = await startDaemon();
    files = await startOtherPanel(daemon, FILES, "Files Panel", "files");
    // a web address that answers with a file, a megabyte at a time, as a download does
    web = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(bigFile(), { headers: { "content-type": "application/zip", "content-disposition": 'attachment; filename="Big World.zip"' } }) });
    allowed.add(web.port!);
    const url = `http://127.0.0.1:${web.port}/download`;
    const flows: SavedFlows = {
        workspace: {
            blocks: {
                languageVersion: 0,
                blocks: [
                    identified(
                        onRun(
                            then(
                                set({ type: BIG }),
                                log(measured(kept)),
                                // still kept by the next block
                                log(measured(kept)),
                                log(kept),
                                log(measured({ type: BUILTIN.webGet, fields: { AS: "FILE" }, inputs: { URL: text(url) } })),
                                log({ type: BUILTIN.webGet, fields: { AS: "FILE" }, inputs: { URL: text(url) } }),
                            ),
                        ),
                        "hat",
                    ),
                ],
            },
            variables: [{ name: "file", id: F.id }],
        },
        schemas: {},
    };
    service = await startBlocksService(daemon, { projects: [{ id: "p1", name: "Files", enabled: true, createdAt: 0, editedAt: 0, preview: null }], flows: { p1: flows } });
    window = await startOtherPanel(daemon, PANEL_ID, "Blocks", "window");
});

afterAll(async () => {
    await window?.stop();
    await service?.stop();
    await files?.stop();
    web?.stop(true);
    await daemon?.stop();
});

/** The state once the run has ended, with what it logged. */
function ended(): Promise<PanelState> {
    return waitFor(
        "the run to end",
        async () => {
            const state = await window.ask<PanelState>({ do: "state" });
            return !state.running.p1 && state.log.some((line) => line.project === "p1") && state;
        },
        { timeoutMs: 90_000, intervalMs: 100 },
    );
}

describe("a file through a flow", () => {
    test("passes from block to block and from the web, bigger than a message, and is let go of once the run ends", async () => {
        const expected = await measure(bigFile());
        expect(expected.startsWith(`${BIG_FILE_BYTES}:`)).toBe(true);
        expect(await window.ask({ do: "call", name: "runFlows", input: { project: "p1" } })).toBe(1);
        const state = await ended();
        const lines = state.log.filter((line) => line.project === "p1");
        expect(lines.filter((line) => line.level === "error")).toEqual([]);
        expect(lines.map((line) => line.message)).toEqual([expected, expected, "world.zip", expected, "Big World.zip"]);
        // every file the run was given is deleted: none is left for a day
        expect(fs.readdirSync(path.join(daemon.dataDir, "local", "block-files"))).toEqual([]);
    });
});
