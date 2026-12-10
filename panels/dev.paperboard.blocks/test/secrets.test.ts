// A Secret block through a flow, on a real daemon: its text goes from
// Blocks' vault to the panel a block hands it to, and Blocks' log and errors
// show it as •••••, even where that panel's failure says it.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { PanelState, SavedFlows } from "../src/panel";
import { PANEL_ID } from "../src/panel";
import { BUILTIN, registryBlockType } from "../src/lib/names";
import { startBlocksService, startDaemon, startOtherPanel, type BlocksService, type OtherPanel, type TestDaemon } from "./helpers/crane";
import { identified, onRun, text, type Draft } from "./helpers/runtime";
import { waitFor } from "testkit/wait";

setDefaultTimeout(120_000);

const SECRETS = "dev.test.secrets";
const LENGTH = registryBlockType({ kind: "value", panelId: SECRETS, entry: "value.secret-length" });
const REFUSE = registryBlockType({ kind: "command", panelId: SECRETS, entry: "command.refuse" });
const NAME = "secret.5f0c3a1e-8b2d-4c6f-9a7e-1d3b5c7e9f0a";
const TOKEN = "tok-live-4242";

const secret: Draft = { type: BUILTIN.secret, fields: { SECRET: NAME } };
const log = (what: Draft): Draft => ({ type: BUILTIN.log, inputs: { TEXT: { block: what } } });
const then = (...steps: Draft[]): Draft => {
    const [first, ...rest] = steps;
    return rest.length ? { ...first!, next: { block: then(...rest) } } : first!;
};

let daemon: TestDaemon;
let secrets: OtherPanel;
let service: BlocksService;
let window: OtherPanel;

beforeAll(async () => {
    daemon = await startDaemon();
    secrets = await startOtherPanel(daemon, SECRETS, "Secrets Panel", "secrets");
    const flows: SavedFlows = {
        workspace: {
            blocks: {
                languageVersion: 0,
                blocks: [
                    identified(
                        onRun(
                            then(
                                log({ type: LENGTH, inputs: { token: { block: secret } } }),
                                log({ type: "text_join", extraState: { itemCount: 2 }, inputs: { ADD0: text("key: "), ADD1: { block: secret } } }),
                                { type: REFUSE, inputs: { said: { block: secret } } },
                            ),
                        ),
                        "hat",
                    ),
                ],
            },
        },
        schemas: {},
    };
    service = await startBlocksService(daemon, { projects: [{ id: "p1", name: "Secrets", enabled: true, createdAt: 0, editedAt: 0, preview: null }], flows: { p1: flows } });
    window = await startOtherPanel(daemon, PANEL_ID, "Blocks", "window");
    await window.ask({ do: "vault", name: NAME, value: TOKEN });
});

afterAll(async () => {
    await window?.stop();
    await service?.stop();
    await secrets?.stop();
    await daemon?.stop();
});

describe("a secret through a flow", () => {
    test("reaches the panel it's handed to, and Blocks says it only as •••••", async () => {
        expect(await window.ask({ do: "call", name: "runFlows", input: { project: "p1" } })).toBe(1);
        const state = await waitFor(
            "the run to end",
            async () => {
                const now = await window.ask<PanelState>({ do: "state" });
                return !now.running.p1 && now.log.some((line) => line.level === "error") && now;
            },
            { timeoutMs: 90_000, intervalMs: 100 },
        );
        const lines = state.log.filter((line) => line.project === "p1").map((line) => `${line.level}: ${line.message}`);
        expect(lines).toEqual([`info: ${TOKEN.length}`, "info: key: •••••", expect.stringContaining("the server refused •••••")]);
        expect(JSON.stringify(state)).not.toContain("4242");
        // the flow file names the secret, never its text
        const saved = await window.ask<{ flows: SavedFlows }>({ do: "call", name: "loadFlows", input: { project: "p1" } });
        expect(JSON.stringify(saved)).toContain(NAME);
        expect(JSON.stringify(saved)).not.toContain("4242");
    });
});
