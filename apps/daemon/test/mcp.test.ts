// The Blocks MCP (src/mcp): the daemon's /mcp, signed in with its host
// credential, and `papercrane mcp`, which brings a stdio client there. An
// agent finds blocks from their definitions alone, runs a dangerous one only
// with the tool for it, never sees an internal block or a secret, and names a
// paired computer to run one there: one that is off fails at once.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as http from "node:http";
import * as path from "node:path";
import * as readline from "node:readline";
import { computerId, printOf } from "../src/peers/computerLine";
import { readTlsCert } from "../src/security/tlsIdentity";
import { EXIT } from "../src/cli/cli";
import { childEnv, craneBinary, killWorkloads, runCrane, spawnChild, startCrane, type CraneProcess } from "testkit/crane";
import { dataDir } from "testkit/fs";
import { pairCranes } from "testkit/pairing";
import { installPanelFiles, PAPERAPI, serviceCall, serviceSource } from "testkit/panels";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS * 2);

const PANEL = "test.mcp";
const TOKEN = "tok-live-4242";

// a panel with one block of each kind an agent meets, saying which computer it runs on
const service = (computer: string) =>
    serviceSource({
        calls: "{ ping: async () => 'pong' }",
        extra: `import { blockFile, blockFileStream, blockSecret, blocksApi, readBlockSecret } from ${JSON.stringify(PAPERAPI)};
const stopped: string[] = [];
let begun = 0;`,
        options: `onInit: () => blocksApi.panel(${JSON.stringify(PANEL)}).register({
        commands: [
            { id: "echo", name: "Echo", description: "Says back what it's given", inputs: { said: { type: "text", name: "Text" } }, output: "text", outputName: "Text", run: ({ said }) => "heard " + said + " on ${computer}" },
            { id: "wipe", name: "Wipe Everything", dangerous: true, output: "text", outputName: "Text", run: () => "wiped" },
            { id: "token-length", name: "Token Length", inputs: { token: { type: "secret", name: "Token" } }, output: "number", outputName: "Length", run: async ({ token }) => (await readBlockSecret(token)).length },
            { id: "hidden", name: "Hidden", internal: true, output: "text", outputName: "Text", run: () => "ran the hidden one" },
            { id: "measure", name: "Measure", inputs: { file: { type: "file", name: "File" } }, output: "text", outputName: "Text", run: async ({ file }) => {
                let text = "";
                for await (const chunk of await blockFileStream(file)) text += new TextDecoder().decode(chunk);
                return file.name + ": " + text;
            } },
            { id: "long", name: "Long", run: (_inputs, ctx) => new Promise((_, reject) => (begun++, ctx.signal.addEventListener("abort", () => {
                stopped.push("stopped");
                reject(ctx.signal.reason);
            }))) },
        ],
        values: [
            { id: "token", name: "Token", type: "secret", read: () => blockSecret(${JSON.stringify(TOKEN)}) },
            { id: "note", name: "Note", type: "file", read: () => blockFile("note.txt", "text/plain", new TextEncoder().encode("hello there")) },
            { id: "stopped", name: "Stopped", type: "list<text>", read: () => [...stopped] },
            { id: "begun", name: "Begun", type: "number", read: () => begun },
        ],
    }),`,
    });

type Json = Record<string, any>;

const idOf = (crane: CraneProcess) => computerId(printOf(readTlsCert(path.join(crane.dataDir, "local"))!));

/** One JSON-RPC message to a crane's /mcp, signed in with `token`. */
async function post(crane: CraneProcess, message: unknown, token: string | null = crane.token): Promise<Response> {
    return fetch(`${crane.httpUrl}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(message),
    });
}

let nextId = 1;
/** A tool's answer: its text, and whether it failed. */
async function tool(crane: CraneProcess, name: string, args: Json = {}): Promise<{ text: string; isError: boolean }> {
    const res = await post(crane, { jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } });
    expect(res.status).toBe(200);
    const { result } = (await res.json()) as Json;
    return { text: result.content.map((c: Json) => c.text).join(""), isError: result.isError };
}
const ok = async (crane: CraneProcess, name: string, args: Json = {}) => {
    const answer = await tool(crane, name, args);
    if (answer.isError) throw new Error(`${name} failed: ${answer.text}`);
    return answer.text;
};
const refused = async (crane: CraneProcess, name: string, args: Json = {}) => {
    const answer = await tool(crane, name, args);
    expect(answer.isError).toBe(true);
    return answer.text;
};

describe("the Blocks MCP", () => {
    const cranes: CraneProcess[] = [];
    afterEach(async () => {
        for (const crane of cranes.splice(0)) {
            await crane.stop();
            await killWorkloads(crane.dataDir);
        }
    });

    const started = async (computer = "here", host?: string) => {
        const dir = dataDir();
        await installPanelFiles(dir, { id: PANEL, service: service(computer) });
        const crane = await startCrane({ dataDir: dir, ...(host ? { host } : {}) });
        cranes.push(crane);
        const rpc = await crane.rpc();
        await waitFor(`${PANEL}'s service`, async () => !(await rpc.call("blocks:call", serviceCall(PANEL, "ping"))).error);
        await rpc.close();
        return crane;
    };

    test("is signed in with the host credential and lists six tools that stay small", async () => {
        const crane = await started();
        expect((await post(crane, { jsonrpc: "2.0", id: 1, method: "ping" }, null)).status).toBe(401);
        expect((await post(crane, { jsonrpc: "2.0", id: 1, method: "ping" }, "not-the-token")).status).toBe(401);
        expect((await fetch(`${crane.httpUrl}/mcp`, { headers: { Authorization: `Bearer ${crane.token}` } })).status).toBe(405);

        const init = (await (await post(crane, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } })).json()) as Json;
        expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "paperboard" } });
        expect(typeof init.result.instructions).toBe("string");
        // a notification is taken, and has no answer
        expect((await post(crane, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);

        const listed = (await (await post(crane, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json()) as Json;
        const tools = listed.result.tools as Json[];
        expect(tools.map((t) => t.name)).toEqual(["search_blocks", "block_choices", "block_field", "read_block", "run_block", "run_dangerous_block"]);
        expect(tools.find((t) => t.name === "run_dangerous_block")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
        expect(tools.find((t) => t.name === "run_block")!.annotations).toMatchObject({ destructiveHint: false });
        // what every agent carries in its context, however many panels there are: about 1.5k tokens at most
        expect(JSON.stringify(tools).length + init.result.instructions.length).toBeLessThan(6_500);

        const unknown = (await (await post(crane, { jsonrpc: "2.0", id: 3, method: "resources/list" })).json()) as Json;
        expect(unknown.error.code).toBe(-32601);
    });

    test("finds a panel's blocks from their definitions, never an internal one, and runs a dangerous one only with its own tool", async () => {
        const crane = await started();
        const overview = await ok(crane, "search_blocks");
        expect(overview).toContain(PANEL);
        expect(overview).toContain("dev.paperboard.self");

        const found = await ok(crane, "search_blocks", { query: "echo" });
        expect(found.split("\n")[0]).toBe(PANEL);
        expect(found).toContain("command.echo — Echo: Says back what it's given (said) → text");
        const listed = await ok(crane, "search_blocks", { panel: PANEL });
        expect(listed).toContain("command.wipe — Wipe Everything → text DANGEROUS");
        expect(listed).not.toContain("hidden");
        expect(await ok(crane, "search_blocks", { block: `${PANEL}:command.echo` })).toContain('said: text, "Text"');
        // a type by the id the lists show it by
        expect(await ok(crane, "search_blocks", { block: "dev.paperboard.self:usage" })).toContain("dev.paperboard.self:usage's fields (block_field):");
        // several at once, a value with the fields of the type it reads as, and one that isn't there said beside them
        const several = await ok(crane, "search_blocks", { block: `dev.paperboard.self:value.system-usage, ${PANEL}:command.nope` });
        expect(several).toContain("Reads as dev.paperboard.self:usage");
        expect(several).toContain("memory-used: number");
        expect(several).toContain(`has no block "${PANEL}:command.nope"`);

        expect(await ok(crane, "run_block", { block: `${PANEL}:command.echo`, inputs: { said: "hi" } })).toBe("heard hi on here");
        // a panel by the last part of its id, when no other panel's ends so
        expect(await ok(crane, "run_block", { block: "mcp:command.echo", inputs: { said: "hi" } })).toBe("heard hi on here");
        expect(await ok(crane, "search_blocks", { panel: "mcp" })).toContain("command.echo");
        expect(await refused(crane, "run_block", { block: `${PANEL}:command.hidden` })).toContain('has no block "test.mcp:command.hidden"');

        // the dangerous tier, both ways
        expect(await refused(crane, "run_block", { block: `${PANEL}:command.wipe` })).toContain("run_dangerous_block");
        expect(await refused(crane, "run_dangerous_block", { block: `${PANEL}:command.echo`, inputs: { said: "hi" } })).toContain("isn't dangerous");
        expect(await ok(crane, "run_dangerous_block", { block: `${PANEL}:command.wipe` })).toBe("wiped");

        // the wrong tool for a kind says which is right
        expect(await refused(crane, "run_block", { block: `${PANEL}:value.note` })).toContain("read_block");
        expect(await refused(crane, "read_block", { block: `${PANEL}:command.echo` })).toContain("run_block");
    });

    test("never shows a secret, keeps one given as text for the run, and passes a file on as its handle", async () => {
        const crane = await started();
        const token = await ok(crane, "read_block", { block: `${PANEL}:value.token` });
        expect(token).not.toContain(TOKEN);
        expect(token).toContain("•••••");
        // a secret input given as text reaches the panel as a secret it can read
        expect(await ok(crane, "run_block", { block: `${PANEL}:command.token-length`, inputs: { token: "abc12" } })).toBe("5");

        const note = await ok(crane, "read_block", { block: `${PANEL}:value.note` });
        const file = JSON.parse(note.split("\n")[0]) as Json;
        expect(file).toMatchObject({ name: "note.txt", type: "text/plain", size: 11 });
        expect(note).toContain("pass it as it is");
        expect(await ok(crane, "run_block", { block: `${PANEL}:command.measure`, inputs: { file } })).toBe("note.txt: hello there");
    });

    test("runs a block on a paired computer it names, and fails at once when that one is off", async () => {
        const near = await started("near", "0.0.0.0");
        const far = await started("far", "0.0.0.0");
        await pairCranes(near, far);
        const farId = idOf(far);

        const overview = await ok(near, "search_blocks");
        expect(overview).toContain(`id ${idOf(near)}, this one`);
        expect(overview).toContain(`id ${farId}`);
        expect(await ok(near, "search_blocks", { query: "echo", computer: farId })).toStartWith(`On `);
        expect(await ok(near, "run_block", { block: `${PANEL}:command.echo`, inputs: { said: "hi" }, computer: farId })).toBe("heard hi on far");
        expect(await ok(near, "run_block", { block: `${PANEL}:command.echo`, inputs: { said: "hi" } })).toBe("heard hi on near");
        // a secret given as text is kept on the computer that runs the block
        expect(await ok(near, "run_block", { block: `${PANEL}:command.token-length`, inputs: { token: "abc12" }, computer: farId })).toBe("5");
        expect(await refused(near, "run_block", { block: `${PANEL}:command.hidden`, computer: farId })).toContain("has no block");
        expect(await refused(near, "run_block", { block: `${PANEL}:command.wipe`, computer: farId })).toContain("run_dangerous_block");
        expect(await refused(near, "search_blocks", { computer: "nowhere" })).toContain('There\'s no computer "nowhere"');

        await far.stop();
        await killWorkloads(far.dataDir);
        cranes.splice(cranes.indexOf(far), 1);
        const begun = Date.now();
        const off = await refused(near, "run_block", { block: `${PANEL}:command.echo`, inputs: { said: "hi" }, computer: farId });
        expect(off).toContain("is off or can't be reached");
        expect(off).toContain("nothing is queued");
        expect(Date.now() - begun).toBeLessThan(10_000);
    });

    test("papercrane mcp brings a stdio client to the running daemon, finds it again after a restart, and a cancel stops the block", async () => {
        const notRunning = await runCrane(["mcp"], childEnv(dataDir()));
        expect(notRunning.code).toBe(EXIT.NOT_RUNNING);
        expect(notRunning.output).toContain("Paperboard isn't running on this computer");

        const crane = await started();
        const bridge = spawnChild(await craneBinary(), ["mcp"], childEnv(crane.dataDir), undefined, "pipe");
        // its stdout is MCP messages only, one to a line
        const answers: Json[] = [];
        readline.createInterface({ input: bridge.proc.stdout! }).on("line", (line) => answers.push(JSON.parse(line)));
        const send = (message: Json) => bridge.proc.stdin!.write(`${JSON.stringify(message)}\n`);
        const answer = (id: number) => waitFor(`the answer to ${id}`, () => answers.find((a) => a.id === id) ?? null);

        send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
        expect((await answer(1)).result.serverInfo.name).toBe("paperboard");
        send({ jsonrpc: "2.0", method: "notifications/initialized" });
        send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "run_block", arguments: { block: `${PANEL}:command.echo`, inputs: { said: "hi" } } } });
        expect((await answer(2)).result.content[0].text).toBe("heard hi on here");

        send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "run_block", arguments: { block: `${PANEL}:command.long` } } });
        await waitFor("the block to start", async () => (await ok(crane, "read_block", { block: `${PANEL}:value.begun` })) === "1");
        send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 3, reason: "test" } });
        await waitFor("the block to stop", async () => (await ok(crane, "read_block", { block: `${PANEL}:value.stopped` })) === '["stopped"]');
        // a cancelled request is answered by nobody, and the next one still is
        send({ jsonrpc: "2.0", id: 4, method: "ping" });
        expect((await answer(4)).result).toEqual({});
        expect(answers.some((a) => a.id === 3)).toBe(false);

        // Paperboard stops and another program takes its port: that one is never sent a message or the
        // credential, the call says Paperboard isn't there, and once it is back the bridge finds it again
        await crane.stop();
        const heard: http.IncomingMessage[] = [];
        const squatter = http.createServer((req, res) => {
            heard.push(req);
            res.end();
        });
        squatter.on("upgrade", (req, socket) => {
            heard.push(req);
            socket.destroy();
        });
        await new Promise<void>((resolve) => squatter.listen(crane.localPort, "127.0.0.1", resolve));
        send({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "run_block", arguments: { block: `${PANEL}:command.echo`, inputs: { said: "hi" } } } });
        expect((await answer(5)).error).toBeDefined();
        await new Promise<void>((resolve) => squatter.close(() => resolve()));
        expect(heard.filter((req) => req.method === "POST" || req.headers.authorization !== undefined)).toEqual([]);
        const back = await startCrane({ dataDir: crane.dataDir });
        cranes.push(back);
        send({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "search_blocks", arguments: { block: `${PANEL}:command.echo` } } });
        expect((await answer(6)).result.content[0].text).toContain("echo");

        bridge.proc.stdin!.end();
        expect((await bridge.exited).code).toBe(EXIT.OK);
    });
});
