// The secrets blocks hand on (src/server/blockSecrets.ts): kept in the
// daemon's memory, read only by the panel that made one and those a call
// hands it to, never shown by `paperapi monitor`, and let go of once the
// flow that has it ends.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { BLOCK_SECRET_KEEP_MS, BlockSecrets } from "../src/server/blockSecrets";
import { summarizeParams } from "../src/server/monitor";
import { killWorkloads, startCrane, type CraneProcess } from "testkit/crane";
import { dataDir } from "testkit/fs";
import { installPanelFiles, PAPERAPI, serviceCall, serviceSource } from "testkit/panels";
import type { Rpc } from "testkit/rpc";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS * 2);

const TOKEN = "tok-live-4242";

describe("the daemon's block secrets", () => {
    test("only the panel that made one and those a call hands it to read it, and an answer gives it back to the caller", async () => {
        const secrets = new BlockSecrets(() => "c-here");
        const made = secrets.keep(TOKEN, "a.giver");
        expect(Object.keys(made).sort()).toEqual(["computer", "secret"]);
        expect(made.secret).toMatch(/^[0-9a-f]{32}$/);
        expect(secrets.read(made, "a.giver")).toBe(TOKEN);
        // a host credential reads all; any other panel can't, the same as when it's gone
        expect(secrets.read(made, null)).toBe(TOKEN);
        expect(() => secrets.read(made, "a.snoop")).toThrow("no longer kept");
        expect(() => secrets.read({ ...made, computer: "c-there" }, "a.giver")).toThrow("another computer");

        // a call hands it on: the callee reads it, and the snoop still can't hand it to itself
        await expect(secrets.handOn({ inputs: { token: made } }, "a.snoop", "a.snoop")).rejects.toThrow("no longer kept");
        const handed = await secrets.handOn({ inputs: { token: made } }, "a.giver", "a.taker");
        expect(handed.brought).toEqual([]);
        expect(secrets.read(made, "a.taker")).toBe(TOKEN);

        // the taker gives back a new one in its answer: the caller may read it
        const answered = secrets.keep("reply", "a.taker");
        secrets.settle([], { result: answered }, "a.taker", "a.giver");
        expect(secrets.read(answered, "a.giver")).toBe("reply");
        // one the callee couldn't read isn't given on by naming it
        const other = secrets.keep("other", "a.snoop");
        secrets.settle([], { result: other }, "a.taker", "a.giver");
        expect(() => secrets.read(other, "a.giver")).toThrow("no longer kept");

        // letting go: only whoever may read one, and then nobody can
        expect(await secrets.release([made], "a.snoop")).toBe(0);
        expect(await secrets.release([made], "a.taker")).toBe(1);
        expect(() => secrets.read(made, "a.giver")).toThrow("no longer kept");
        expect(() => secrets.keep("", "a.giver")).toThrow("needs its text");
    });

    test("one nobody let go of is forgotten a day after it was last used, and every one when the daemon stops", () => {
        let now = 0;
        const secrets = new BlockSecrets(() => "c-here", () => now);
        const old = secrets.keep(TOKEN, "a.giver");
        const used = secrets.keep(TOKEN, "a.giver");
        now = BLOCK_SECRET_KEEP_MS - 1;
        secrets.read(used, "a.giver");
        now = BLOCK_SECRET_KEEP_MS + 1;
        secrets.sweep();
        expect(() => secrets.read(old, "a.giver")).toThrow("no longer kept");
        expect(secrets.read(used, "a.giver")).toBe(TOKEN);
        secrets.stop();
        expect(() => secrets.read(used, "a.giver")).toThrow("no longer kept");
    });

    test("a secret brought from another computer for a call is forgotten when the call ends, unless its answer holds it", async () => {
        const lent: unknown[] = [];
        const secrets = new BlockSecrets(() => "c-here");
        secrets.open({
            askComputer: (async (computer: string, action: string, params: unknown) => {
                lent.push({ computer, action, params });
                return { answer: { value: TOKEN } };
            }) as never,
        });
        const there = { secret: "0".repeat(32), computer: "c-there" };
        const handed = await secrets.handOn({ inputs: { token: there } }, "a.giver", "a.taker");
        expect(lent).toEqual([{ computer: "c-there", action: "blocks:secret-lend", params: { secret: there.secret, panelId: "a.giver" } }]);
        const here = (handed.request as { inputs: { token: { secret: string; computer: string } } }).inputs.token;
        expect(here.computer).toBe("c-here");
        expect(secrets.read(here, "a.taker")).toBe(TOKEN);
        secrets.settle(handed.brought, { result: null }, "a.taker", "a.giver");
        expect(() => secrets.read(here, "a.taker")).toThrow("no longer kept");
    });

    test("paperapi monitor shows a secret's call by its shape, never its text", () => {
        const shown = JSON.stringify([
            summarizeParams({ value: TOKEN }),
            summarizeParams({ secret: { secret: "0".repeat(32), computer: "c-here" } }),
            summarizeParams({ panelId: "a.taker", entry: "command.use", request: { inputs: { token: TOKEN } } }),
        ]);
        expect(shown).not.toContain("4242");
    });
});

const GIVER = "test.giver";
const TAKER = "test.taker";
const SNOOP = "test.snoop";

const givesSecret = serviceSource({
    calls: "{ ping: async () => 'pong' }",
    extra: `import { blockSecret, blocksApi } from ${JSON.stringify(PAPERAPI)};`,
    options: `onInit: () => blocksApi.panel(${JSON.stringify(GIVER)}).register({
        values: [{ id: "token", name: "Token", type: "secret", read: () => blockSecret(${JSON.stringify(TOKEN)}) }],
        events: [{ id: "leaked", name: "Leaked", values: { what: { type: "any", name: "What" } } }],
        commands: [{ id: "leak", name: "Leak", run: async () => blocksApi.panel(${JSON.stringify(GIVER)}).fire("leaked", { what: await blockSecret("x") }) }],
    }),`,
});
const takesSecret = serviceSource({
    calls: "{ ping: async () => 'pong' }",
    extra: `import { blocksApi, readBlockSecret } from ${JSON.stringify(PAPERAPI)};`,
    options: `onInit: () => blocksApi.panel(${JSON.stringify(TAKER)}).register({
        commands: [
            { id: "length", name: "Length", inputs: { token: { type: "secret", name: "Token" } }, output: "number", outputName: "Length", run: async ({ token }) => (await readBlockSecret(token)).length },
            { id: "echo", name: "Echo", inputs: { said: { type: "text", name: "Text" } }, output: "number", outputName: "Length", run: ({ said }) => typeof said === "string" ? said.length : -1 },
        ],
    }),`,
});
const snoops = serviceSource({
    calls: "{ ping: async () => 'pong' }",
    extra: `import { blocksApi, readBlockSecret } from ${JSON.stringify(PAPERAPI)};`,
    options: `onInit: () => blocksApi.panel(${JSON.stringify(SNOOP)}).register({
        commands: [{ id: "read", name: "Read", inputs: { ref: { type: "text", name: "Ref" }, computer: { type: "text", name: "Computer" } }, output: "text", outputName: "Text", run: ({ ref, computer }) => readBlockSecret({ secret: ref, computer }) }],
    }),`,
});

describe("a block's secret, through a real daemon", () => {
    const cranes: CraneProcess[] = [];
    const sockets: Rpc[] = [];
    afterEach(async () => {
        for (const socket of sockets.splice(0)) await socket.close();
        for (const crane of cranes.splice(0)) {
            await crane.stop();
            await killWorkloads(crane.dataDir);
        }
    });

    test("is read by the panel a call hands it to, as text where a block takes text, by no other panel, and never by an event", async () => {
        const dir = dataDir();
        await installPanelFiles(dir, { id: GIVER, service: givesSecret });
        await installPanelFiles(dir, { id: TAKER, service: takesSecret });
        await installPanelFiles(dir, { id: SNOOP, service: snoops });
        const crane = await startCrane({ dataDir: dir });
        cranes.push(crane);
        const rpc = await crane.rpc();
        sockets.push(rpc);
        for (const panel of [GIVER, TAKER, SNOOP]) await waitFor(`${panel}'s service`, async () => !(await rpc.call("blocks:call", serviceCall(panel, "ping"))).error);

        const call = async (panelId: string, entry: string, inputs: Record<string, unknown>) => {
            const answer = await rpc.call("blocks:call", { panelId, entry, request: { inputs } });
            return { result: (answer.result as { result?: unknown } | null)?.result, error: answer.error as string | undefined };
        };
        const secret = (await call(GIVER, "value.token", {})).result as { secret: string; computer: string };
        expect(JSON.stringify(secret)).not.toContain("4242");
        expect((await call(TAKER, "command.length", { token: secret })).result).toBe(TOKEN.length);
        // an input that takes text is given its text
        expect((await call(TAKER, "command.echo", { said: secret })).result).toBe(TOKEN.length);
        // a panel never handed it can't read it, even knowing its ref
        const snooped = await call(SNOOP, "command.read", { ref: secret.secret, computer: secret.computer });
        expect(snooped.error).toContain("no longer kept");
        expect(JSON.stringify(snooped)).not.toContain("4242");
        // an event has nobody to give one to
        const leaked = await call(GIVER, "command.leak", {});
        expect(leaked.error).toContain("can't carry a secret");
        // let go of, it's gone for every panel
        expect((await rpc.ok("blocks:secret-release", { secrets: [secret] })).released).toBe(1);
        expect((await call(TAKER, "command.length", { token: secret })).error).toContain("no longer kept");
    });
});
