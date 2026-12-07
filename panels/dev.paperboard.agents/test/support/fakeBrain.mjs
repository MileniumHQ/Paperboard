// A stand-in for the Codex, Claude Code and OpenCode CLIs at the boundary the
// panel uses: argv, environment, stdin, stdout, stderr and exit code. Which
// one it is comes from its file name (codex, claude, opencode). Its sign-in
// pages are the captured transcripts in test/fixtures.
//
// Cues are read from the message's last paragraph only: a compacted conversation's
// seed quotes earlier messages, and their cues aren't for this turn.
// The message comes over stdin (Codex, Claude) or ACP (OpenCode), never argv;
// the instructions from the file each harness is pointed at, logged with its mode.
// It logs every run to $FAKE_DIR/calls.jsonl, reads what to do from
// $FAKE_DIR/plan.json, and takes cues from the message it's given:
//   [[hold]]   say {"type":"fake.holding"} and wait for SIGTERM or $FAKE_DIR/release
//   [[fail]]   print to stderr and exit 1
//   [[silent]] end without a reply, and again when told it hadn't texted
//   [[lateline]] (Claude) say the send_message began only after it's made, then hold (as [[hold]])
//   [[slowtext]] (Claude) hold (as [[hold]]) while writing the send_message, before it's called
//   [[work]]   (Claude) think aloud in plain output and use a tool before replying, holding (as [[hold]]) while it works
//   [[plain]]  reply in plain output instead of send_message, which the user never sees
//   [[tools]]  list the panel's MCP tools with the token from the environment
//   [[big]]    report a context past any budget
//   [[notloggedin]] (Claude) Claude's own "Not logged in" reply
//   [[ask]]    call the panel's MCP tools in plan.ask ({ name, arguments }), in order, before replying
//   [[slowask]] (Claude, with [[ask]]) hold (as [[hold]]) while writing each of those calls, before it's made
//   [[replies]] (Codex) text each of plan.replies in turn, each once $FAKE_DIR/release is there, in place of the reply

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";

const FAKE_DIR = process.env.FAKE_DIR;
if (!FAKE_DIR) {
    process.stderr.write("fake brain: FAKE_DIR isn't set\n");
    process.exit(70);
}
// the captured transcripts; this file is copied into packages, so their folder comes from the environment
const fixturesDir = process.env.FAKE_FIXTURES;
const name = path.basename(process.argv[1]).replace(/\.(mjs|exe)$/, "");
const argv = process.argv.slice(2);
const planFile = path.join(FAKE_DIR, "plan.json");
const plan = fs.existsSync(planFile) ? JSON.parse(fs.readFileSync(planFile, "utf8")) : {};

const ENV_KEYS = /^(CODEX_HOME|CLAUDE_CONFIG_DIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|AGY_\w+|XDG_\w+|DISABLE_\w+|CLAUDE_CODE_\w+|OPENCODE_\w+|BROWSER|PAPERBOARD_COMPUTER_MCP_TOKEN)$/;
function log(entry) {
    fs.appendFileSync(path.join(FAKE_DIR, "calls.jsonl"), JSON.stringify({ name, ...entry }) + "\n");
}
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => ENV_KEYS.test(k)));
log({ event: "run", argv, env, cwd: process.cwd() });

const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");

if (argv[0] === "--version") {
    // plan.versionFails: a program that is on the computer but won't run
    if (plan.versionFails) {
        process.stderr.write("fake brain: cannot start\n");
        process.exit(3);
    }
    process.stdout.write(`${name} 9.8.7\n`);
    process.exit(0);
}

/** stdin to its end, the way `codex exec -` and `claude -p` read the message before they start */
function readAll() {
    return new Promise((ok) => {
        let data = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (d) => (data += d));
        process.stdin.on("end", () => ok(data));
        process.stdin.on("error", () => ok(data));
    });
}

/** The instructions file a run was given, as the harness reads it, and who may read it (its mode). */
function instructionsFile(file) {
    const stat = fs.statSync(file);
    return { instructions: fs.readFileSync(file, "utf8"), instructionsMode: stat.mode & 0o777 };
}

/** What `codex exec -p <name>` layers on its config: $CODEX_HOME/<name>.config.toml, whose one key the panel writes as a JSON-compatible string. */
function codexProfile(home) {
    const i = argv.indexOf("-p");
    if (i < 0) return {};
    const file = path.join(home, `${argv[i + 1]}.config.toml`);
    const read = instructionsFile(file);
    const m = /^developer_instructions = (.*)\n$/s.exec(read.instructions);
    if (!m) throw new Error(`fake codex: ${file} isn't a profile the panel writes`);
    return { ...read, instructions: JSON.parse(m[1]) };
}

/** the message: the input to its end, when told so by a `-` in place of a prompt (Codex) or no prompt at all (Claude) */
async function readMessage() {
    if (name === "codex" && argv.at(-1) !== "-") {
        process.stderr.write(`fake codex: the prompt isn't read from stdin: ${argv.at(-1)}\n`);
        process.exit(64);
    }
    return readAll();
}

function hold(file = "release") {
    return new Promise((ok) => {
        process.on("SIGTERM", () => {
            log({ event: "sigterm" });
            process.exit(143);
        });
        out({ type: "fake.holding" });
        const timer = setInterval(() => {
            if (!fs.existsSync(path.join(FAKE_DIR, file))) return;
            fs.rmSync(path.join(FAKE_DIR, file), { force: true });
            clearInterval(timer);
            ok();
        }, 10);
    });
}

async function listTools(url, auth = `Bearer ${process.env.PAPERBOARD_COMPUTER_MCP_TOKEN}`) {
    const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: auth },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const body = await res.json();
    log({ event: "tools", status: res.status, tools: (body.result?.tools ?? []).map((t) => t.name) });
}

/** Text the user over the panel's send_message tool; throws when it's refused. */
async function sendMessage(url, text, auth = `Bearer ${process.env.PAPERBOARD_COMPUTER_MCP_TOKEN}`) {
    const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: auth },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "send_message", arguments: { text } } }),
    });
    const body = await res.json();
    log({ event: "send_message", status: res.status, text, result: body.result });
    if (res.status !== 200 || body.result?.isError) throw new Error(`send_message was refused: ${JSON.stringify(body)}`);
}

/** [[ask]]: the panel's tools in plan.ask, called in order; each answer is logged, and a refusal ends the turn. `begin` runs as each call starts being written */
async function ask(url, begin = async () => {}) {
    for (const [i, tool] of (plan.ask ?? []).entries()) {
        await begin(tool);
        const res = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${process.env.PAPERBOARD_COMPUTER_MCP_TOKEN}` },
            body: JSON.stringify({ jsonrpc: "2.0", id: 10 + i, method: "tools/call", params: { name: tool.name, arguments: tool.arguments ?? {} } }),
        });
        const body = await res.json();
        log({ event: "ask", tool: tool.name, status: res.status, result: body.result });
        if (res.status !== 200 || body.result?.isError) throw new Error(`${tool.name} was refused: ${JSON.stringify(body)}`);
    }
}

/** A turn's reply: a send_message, or plain output for [[plain]] (and for a question from a flow, which has no tools). */
const texts = (message, url) => url !== null && !newest(message).includes("[[plain]]");

const fixture = (f) => fs.readFileSync(path.join(fixturesDir, f), "utf8");

// ------------------------------------------------------------------ Codex

async function codex() {
    const home = process.env.CODEX_HOME;
    const auth = home ? path.join(home, "auth.json") : null;
    if (argv[0] === "app-server") {
        // JSON-RPC a line each: initialize, then account/rateLimits/read answered from plan.codexUsage
        // (plan.codexUsageError: refused); then wait to be stopped
        log({ event: "app-server", argv });
        let buf = "";
        let initialized = false;
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (d) => {
            buf += d;
            for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
                const msg = JSON.parse(buf.slice(0, i));
                buf = buf.slice(i + 1);
                if (msg.method === "initialize") {
                    initialized = true;
                    out({ id: msg.id, result: { userAgent: "codex/9.8.7", codexHome: home } });
                } else if (msg.method === "account/rateLimits/read") {
                    if (!initialized) out({ id: msg.id, error: { code: -32600, message: "Not initialized" } });
                    else if (plan.codexUsageError) out({ id: msg.id, error: { code: -32600, message: plan.codexUsageError } });
                    else out({ id: msg.id, result: plan.codexUsage });
                }
            }
        });
        process.on("SIGTERM", () => process.exit(0));
        return;
    }
    if (argv[0] === "login" && argv[1] === "status") {
        if (plan.status) {
            process.stdout.write(plan.status.stdout ?? "");
            process.stderr.write(plan.status.stderr ?? "");
            process.exit(plan.status.exit);
        }
        if (auth && fs.existsSync(auth)) {
            process.stdout.write("Logged in using ChatGPT\n");
            process.exit(0);
        }
        process.stderr.write("Not logged in\n");
        process.exit(1);
    }
    if (argv[0] === "logout") {
        if (auth) fs.rmSync(auth, { force: true });
        process.exit(0);
    }
    if (argv[0] === "login" && argv[1] === "--device-auth") {
        process.stdout.write(fixture("codexDeviceAuth.txt"));
        await hold();
        process.exit(0);
    }
    if (argv[0] === "login") {
        const server = http.createServer((req, res) => {
            const url = new URL(req.url, "http://127.0.0.1");
            log({ event: "callback", path: url.pathname, query: url.search });
            if (url.pathname !== "/auth/callback" || !url.searchParams.get("code")) {
                res.writeHead(400).end("<p>bad request</p>");
                return;
            }
            fs.writeFileSync(auth, JSON.stringify({ signedIn: true }));
            res.writeHead(302, { location: "/success" }).end();
            server.close(() => process.exit(0));
        });
        server.listen(0, "127.0.0.1", () => {
            const port = server.address().port;
            process.stdout.write(fixture("codexLogin.txt").replaceAll("1455", String(port)));
        });
        return;
    }
    if (argv[0] === "debug" && argv[1] === "models") {
        process.stdout.write(plan.models?.stdout ?? "");
        process.stderr.write(plan.models?.stderr ?? "");
        process.exit(plan.models?.exit ?? 0);
    }
    if (argv[0] === "exec") {
        const profile = codexProfile(home);
        const message = await readMessage();
        const resumed = argv.includes("resume");
        const thread = resumed ? argv.at(-2) : `codex-${randomUUID()}`;
        log({ event: "turn", thread, resumed, message, ...profile });
        out({ type: "thread.started", thread_id: thread });
        // its rollout, appended to on every resume: the only place each request's token count is
        if (!argv.includes("--ephemeral")) {
            const day = path.join(home, "sessions", "2026", "11", "09");
            fs.mkdirSync(day, { recursive: true });
            const used = newest(message).includes("[[big]]") ? 500_000 : 100;
            const count = { type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: used, output_tokens: 10 }, model_context_window: 400_000 } } };
            fs.appendFileSync(path.join(day, `rollout-2026-11-09T12-00-00-${thread}.jsonl`), '{"type":"session_meta"}\n' + JSON.stringify(count) + "\n");
        }
        if (message.startsWith("[from Paperboard, not the user] This conversation has grown long")) {
            out({ type: "item.completed", item: { type: "agent_message", text: "SUMMARY: the user likes trains" } });
            process.exit(0);
        }
        const urlArg = argv.find((a) => a.startsWith("mcp_servers.paperboard.url="));
        const url = urlArg ? JSON.parse(urlArg.slice("mcp_servers.paperboard.url=".length)) : null;
        await cues(message, () => url);
        if (silent(message, thread)) process.exit(0);
        if (newest(message).includes("[[ask]]")) await ask(url);
        if (newest(message).includes("[[replies]]")) {
            for (const text of plan.replies ?? []) {
                await hold();
                await sendMessage(url, text);
            }
            process.exit(0);
        }
        const reply = plan.reply ?? `ok: ${message.slice(-20)}`;
        if (texts(message, url)) {
            out({ type: "item.started", item: { type: "mcp_tool_call", server: "paperboard", tool: "send_message" } });
            await sendMessage(url, reply);
            out({ type: "item.completed", item: { type: "mcp_tool_call", server: "paperboard", tool: "send_message" } });
        } else out({ type: "item.completed", item: { type: "agent_message", text: reply } });
        process.exit(0);
    }
    process.stderr.write(`fake codex: unknown command ${argv.join(" ")}\n`);
    process.exit(64);
}

/** [[silent]]: this turn's message asks for it, or it's Paperboard's word that the thread's last turn didn't text */
function silent(message, thread) {
    if (newest(message).includes("[[silent]]")) return true;
    if (!message.startsWith("[from Paperboard, not the user] Your turn ended without a send_message")) return false;
    const turns = fs.readFileSync(path.join(FAKE_DIR, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.event === "turn" && e.thread === thread);
    return turns.length >= 2 && silent(turns.at(-2).message, thread);
}

/** what every turn does with the cues in its message */
const newest = (message) => message.split("\n\n").at(-1);

async function cues(full, mcpUrl) {
    const message = newest(full);
    if (message.includes("[[fail]]")) {
        process.stderr.write("the brain fell over\n");
        process.exit(1);
    }
    if (message.includes("[[tools]]")) await listTools(mcpUrl());
    if (message.includes("[[hold]]")) await hold();
}

// ------------------------------------------------------------------ Claude Code

async function claude() {
    const home = process.env.CLAUDE_CONFIG_DIR;
    const marker = home ? path.join(home, "signed-in") : null;
    if (argv[0] === "auth" && argv[1] === "status") {
        process.stdout.write(JSON.stringify(marker && fs.existsSync(marker) ? { loggedIn: true, email: "user@example.com" } : { loggedIn: false }));
        process.exit(0);
    }
    if (argv[0] === "auth" && argv[1] === "logout") {
        if (marker) fs.rmSync(marker, { force: true });
        process.exit(0);
    }
    if (argv[0] === "auth" && argv[1] === "login") {
        process.stdout.write(fixture("claudeLogin.txt"));
        let got = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (d) => {
            got += d;
            log({ event: "stdin", data: d });
            if (got.includes("\n")) {
                fs.writeFileSync(marker, "");
                process.exit(0);
            }
        });
        return;
    }
    if (argv.includes("--input-format")) {
        // a question over stream-json (initialize: the models; get_usage: plan.claudeUsage), answered, then wait to be stopped
        let buf = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (d) => {
            buf += d;
            for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
                const msg = JSON.parse(buf.slice(0, i));
                buf = buf.slice(i + 1);
                if (msg.type === "control_request" && msg.request?.subtype === "initialize") {
                    out({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { models: plan.claudeModels ?? [] } } });
                }
                if (msg.type === "control_request" && msg.request?.subtype === "get_usage") {
                    log({ event: "usage", request: msg.request });
                    out({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: plan.claudeUsage ?? { rate_limits_available: false } } });
                }
            }
        });
        process.on("SIGTERM", () => process.exit(0));
        return;
    }
    if (argv[0] === "-p") {
        const message = await readMessage();
        const at = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null);
        const session = at("--resume") ?? at("--session-id");
        const system = at("--append-system-prompt-file");
        log({ event: "turn", thread: session, resumed: argv.includes("--resume"), message, ...(system ? instructionsFile(system) : {}) });
        const summarizing = message.startsWith("[from Paperboard, not the user] This conversation has grown long");
        if (summarizing) {
            if (plan.summaryFails) {
                process.stderr.write("couldn't summarize\n");
                process.exit(1);
            }
            if (plan.holdSummary) await hold();
            out({ type: "assistant", message: { usage: { input_tokens: 10 }, content: [{ type: "text", text: "SUMMARY: the user likes trains" }] } });
            out({ type: "result", is_error: false, modelUsage: { m: { contextWindow: 200000 } } });
            process.exit(0);
        }
        if (newest(message).includes("[[notloggedin]]")) {
            out({ type: "assistant", error: "authentication_failed", message: { content: [{ type: "text", text: "Not logged in · Please run /login" }] } });
            out({ type: "result", is_error: true, result: "Not logged in · Please run /login" });
            process.exit(1);
        }
        const url = at("--mcp-config") ? JSON.parse(at("--mcp-config")).mcpServers.paperboard.url : null;
        await cues(message, () => url);
        if (silent(message, session)) process.exit(0);
        if (newest(message).includes("[[ask]]")) {
            await ask(url, async (tool) => {
                out({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_ask", name: `mcp__paperboard__${tool.name}`, input: {} } } });
                if (newest(message).includes("[[slowask]]")) await hold();
            });
        }
        const used = newest(message).includes("[[big]]") ? 500_000 : 100;
        const reply = plan.reply ?? "ok";
        if (newest(message).includes("[[work]]")) {
            out({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } });
            out({ type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "server_tool_use", id: "srvtoolu_fake", name: "web_search", input: {} } } });
            // the web search runs until the test has looked at the chat
            await hold();
        }
        if (texts(message, url)) {
            const call = { type: "tool_use", id: "toolu_fake", name: "mcp__paperboard__send_message", input: { text: reply } };
            const begin = () => out({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { ...call, input: {} } } });
            // the line that says the text began can reach the panel after the text itself
            if (!newest(message).includes("[[lateline]]")) begin();
            // still writing the text, until the test has looked at the chat
            if (newest(message).includes("[[slowtext]]")) await hold();
            await sendMessage(url, reply);
            if (newest(message).includes("[[lateline]]")) {
                begin();
                await hold();
            }
            out({ type: "assistant", message: { usage: { input_tokens: used }, content: [call] } });
        } else out({ type: "assistant", message: { usage: { input_tokens: used }, content: [{ type: "text", text: reply }] } });
        out({ type: "result", is_error: false, modelUsage: { m: { contextWindow: 1_000_000 } } });
        process.exit(0);
    }
    process.stderr.write(`fake claude: unknown command ${argv.join(" ")}\n`);
    process.exit(64);
}

// ------------------------------------------------------------------ OpenCode

async function opencode() {
    if (argv[0] === "serve") {
        // its provider server: basic auth with the password it was started with
        const host = argv[argv.indexOf("--hostname") + 1];
        const port = Number(argv[argv.indexOf("--port") + 1]);
        // as OpenCode 2.4 reads it: OPENCODE_PASSWORD wins over OPENCODE_SERVER_PASSWORD
        const expected = `Basic ${Buffer.from(`opencode:${process.env.OPENCODE_PASSWORD ?? process.env.OPENCODE_SERVER_PASSWORD}`).toString("base64")}`;
        // what it was told, read again on every request so a test can change it as it goes:
        //   plan.integrations    the providers it knows (else the captured list)
        //   plan.catalogMs       how long its catalog takes to load (default 300). As OpenCode 2's, it starts loading
        //                        on the first request past /api/info, lists nothing till it has, then says
        //                        `integration.updated` on /api/event
        //   plan.attempts        a sign-in's status by its id ({ status, message }); "pending" otherwise
        //   plan.cancelRefuses   a sign-in it won't stop: its refusal's message
        // A key connected stays connected (as a credential labelled "<name> key"), and each sign-in is
        // numbered: both kept in $FAKE_DIR/opencode.json, so a server started again has them too.
        const now = () => (fs.existsSync(planFile) ? JSON.parse(fs.readFileSync(planFile, "utf8")) : {});
        const kept = path.join(FAKE_DIR, "opencode.json");
        const memory = () => (fs.existsSync(kept) ? JSON.parse(fs.readFileSync(kept, "utf8")) : { attempts: 0, keys: [] });
        const remember = (m) => fs.writeFileSync(kept, JSON.stringify(m));
        let loaded = false;
        let loading = false;
        const streams = new Set();
        const load = () => {
            if (loading) return;
            loading = true;
            setTimeout(() => {
                loaded = true;
                for (const res of streams) res.write(`data: ${JSON.stringify({ type: "integration.updated", data: {} })}\n\n`);
            }, plan.catalogMs ?? 300);
        };
        const integrations = () => {
            if (!loaded) return [];
            const keys = memory().keys;
            return (now().integrations ?? JSON.parse(fixture("opencodeIntegrations.json"))).map((p) =>
                keys.includes(p.id) ? { ...p, connections: [...(p.connections ?? []), { id: `${p.id}-key`, type: "credential", label: `${p.name} key` }] } : p,
            );
        };
        const server = http.createServer((req, res) => {
            let body = "";
            req.on("data", (d) => (body += d));
            req.on("end", () => {
                log({ event: "request", method: req.method, path: req.url, authorized: req.headers.authorization === expected, body });
                if (req.headers.authorization !== expected) return res.writeHead(401).end('{"message":"unauthorized"}');
                const json = (o) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(o));
                if (req.url === "/api/info") return json({ data: {} });
                load();
                if (req.url === "/api/event") {
                    res.writeHead(200, { "content-type": "text/event-stream" }).write(`data: ${JSON.stringify({ type: "server.connected", data: {} })}\n\n`);
                    streams.add(res);
                    res.on("close", () => streams.delete(res));
                    return;
                }
                if (req.url === "/api/integration") return json({ data: integrations() });
                const key = /^\/api\/integration\/([^/]+)\/connect\/key$/.exec(req.url);
                if (req.method === "POST" && key) {
                    const m = memory();
                    remember({ ...m, keys: [...m.keys, key[1]] });
                    return json({ data: {} });
                }
                const begin = /^\/api\/integration\/([^/]+)\/connect\/oauth$/.exec(req.url);
                if (req.method === "POST" && begin) {
                    const m = memory();
                    const n = m.attempts + 1;
                    remember({ ...m, attempts: n });
                    return json({ data: { attemptID: `attempt${n}`, url: `https://${begin[1]}.example/login`, instructions: `Sign-in ${n}`, mode: "auto" } });
                }
                const attempt = /^\/api\/integration\/[^/]+\/connect\/oauth\/([^/]+)$/.exec(req.url);
                if (req.method === "GET" && attempt) return json({ data: now().attempts?.[attempt[1]] ?? { status: "pending" } });
                if (req.method === "DELETE" && attempt) {
                    const refused = now().cancelRefuses;
                    if (refused) return res.writeHead(409, { "content-type": "application/json" }).end(JSON.stringify({ message: refused }));
                    return res.writeHead(204).end();
                }
                res.writeHead(404).end('{"message":"not found"}');
            });
        });
        server.listen(port, host, () => log({ event: "listening", host, port }));
        // plan.serveIgnoresTerm: a server that only goes when it's killed
        process.on("SIGTERM", () => {
            if (plan.serveIgnoresTerm) return log({ event: "ignored SIGTERM" });
            server.close(() => process.exit(0));
            // an event stream still open would keep it up
            server.closeAllConnections();
        });
        return;
    }
    if (argv[0] === "acp") {
        // ACP over stdio: a session, the panel's tools listed, one prompt answered
        const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? "{}");
        // {file:<path>}: OpenCode reads the instructions from that file
        const ref = /^\{file:(.+)\}$/.exec(config.agents?.build?.system ?? "");
        log({ event: "acp-config", ...(ref ? instructionsFile(ref[1]) : { system: config.agents?.build?.system }) });
        let buf = "";
        process.stdin.setEncoding("utf8");
        const send = (o) => out({ jsonrpc: "2.0", ...o });
        process.stdin.on("data", async (d) => {
            buf += d;
            for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
                const msg = JSON.parse(buf.slice(0, i));
                buf = buf.slice(i + 1);
                log({ event: "acp", method: msg.method });
                if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
                else if (msg.method === "session/new") {
                    send({ id: msg.id, result: { sessionId: "ses_fake" } });
                    // OpenCode connects to its MCP servers in the background
                    const mcp = config.mcp?.servers?.paperboard;
                    if (mcp) await listTools(mcp.url);
                } else if (msg.method === "session/prompt") {
                    const prompt = (msg.params?.prompt ?? []).map((p) => p.text ?? "").join("");
                    const url = config.mcp?.servers?.paperboard?.url ?? null;
                    if (texts(prompt, url)) {
                        send({ method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "call_fake", name: "paperboard_send_message" } } });
                        await sendMessage(url, "ok from opencode");
                    } else send({ method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "ok from opencode" } } } });
                    send({ id: msg.id, result: { stopReason: "end_turn" } });
                } else if (msg.id !== undefined) send({ id: msg.id, result: {} });
            }
        });
        process.on("SIGTERM", () => process.exit(0));
        return;
    }
    if (argv[0] === "auth" && argv[1] === "list") {
        process.stdout.write(JSON.stringify(plan.opencodeAuth ?? []));
        process.exit(0);
    }
    process.stderr.write(`fake opencode: unknown command ${argv.join(" ")}\n`);
    process.exit(64);
}

// ------------------------------------------------------------------ Antigravity

async function agy() {
    const geminiDirIdx = argv.indexOf("--gemini-dir");
    const home = (geminiDirIdx >= 0 ? argv[geminiDirIdx + 1] : null) ?? process.env.HOME;
    const marker = home ? path.join(home, "signed-in") : null;
    if (argv[0] === "acp" && argv.includes("--login")) {
        process.stdout.write(fixture("antigravityLogin.txt"));
        let got = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (d) => {
            got += d;
            log({ event: "stdin", data: d });
            if (got.includes("\n")) {
                if (marker) {
                    fs.mkdirSync(path.dirname(marker), { recursive: true });
                    fs.writeFileSync(marker, "{}");
                }
                process.exit(0);
            }
        });
        return;
    }
    if (argv[0] === "acp") {
        let buf = "";
        let mcp = null;
        let mcpAuth = undefined;
        let permNextId = 900;
        const permWaiters = new Map();
        process.stdin.setEncoding("utf8");
        const send = (o) => out({ jsonrpc: "2.0", ...o });
        const askPermission = (toolName) =>
            new Promise((ok) => {
                const id = ++permNextId;
                permWaiters.set(id, (msg) => {
                    const optionId = msg.result?.outcome?.optionId ?? null;
                    log({ event: "permission", tool: toolName, optionId });
                    ok(optionId);
                });
                send({
                    id,
                    method: "session/request_permission",
                    params: {
                        toolCall: { toolCallId: `perm_${id}`, name: toolName, title: toolName },
                        options: [
                            { optionId: "allow_once", kind: "allow_once", name: "Allow once" },
                            { optionId: "reject_once", kind: "reject_once", name: "Reject once" },
                        ],
                    },
                });
            });
        const recordSession = (params) => {
            const servers = Array.isArray(params?.mcpServers) ? params.mcpServers : [];
            mcp = servers.find((s) => s.name === "paperboard") ?? null;
            mcpAuth = mcp?.headers?.find((h) => /^authorization$/i.test(h.name))?.value;
            log({
                event: "acp-config",
                instructions: params?._meta?.antigravity?.systemPrompt?.append,
                disableBuiltInTools: params?.disableBuiltInTools,
                mcpServers: servers.map((s) => ({ name: s.name, url: s.url })),
            });
        };
        process.stdin.on("data", (d) => {
            buf += d;
            const lines = [];
            for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
                lines.push(buf.slice(0, i));
                buf = buf.slice(i + 1);
            }
            for (const line of lines) {
                const msg = JSON.parse(line);
                if (msg.method === undefined && typeof msg.id === "number" && permWaiters.has(msg.id)) {
                    const done = permWaiters.get(msg.id);
                    permWaiters.delete(msg.id);
                    done(msg);
                    continue;
                }
                log({ event: "acp", method: msg.method });
                if (msg.method === "initialize") {
                    send({ id: msg.id, result: { protocolVersion: 1 } });
                } else if (msg.method === "session/list") {
                    if (plan.agyStatusError) {
                        const err = typeof plan.agyStatusError === "string" ? { code: -32603, message: plan.agyStatusError } : plan.agyStatusError;
                        send({ id: msg.id, error: err });
                    } else if (marker && fs.existsSync(marker)) send({ id: msg.id, result: { sessions: [] } });
                    else send({ id: msg.id, error: { code: -32000, message: "Authentication required" } });
                } else if (msg.method === "session/new") {
                    recordSession(msg.params);
                    const options = plan.agyModels ?? [
                        { value: "gemini-3-flash", name: "Gemini 3 Flash" },
                        { value: "gemini-3.1-pro-high", name: "Gemini 3.1 Pro (High)" },
                    ];
                    send({
                        id: msg.id,
                        result: {
                            sessionId: "agy_ses_fake",
                            configOptions: [{ id: "model", category: "model", options }],
                        },
                    });
                } else if (msg.method === "session/resume") {
                    recordSession(msg.params);
                    send({ id: msg.id, result: {} });
                } else if (msg.method === "session/prompt") {
                    void (async () => {
                        const prompt = (msg.params?.prompt ?? []).map((p) => p.text ?? "").join("");
                        const url = mcp?.url ?? null;
                        if (newest(prompt).includes("[[tools]]") && url) await listTools(url, mcpAuth);
                        if (newest(prompt).includes("[[ask-perm]]")) {
                            await askPermission("command");
                            await askPermission("mcp_paperboard_send_message");
                        }
                        if (newest(prompt).includes("[[fail]]")) {
                            process.stderr.write("the brain fell over\n");
                            process.exit(1);
                        }
                        if (texts(prompt, url)) {
                            send({ method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "call_fake", name: "mcp_paperboard_send_message" } } });
                            await sendMessage(url, plan.reply ?? "ok from gemini", mcpAuth);
                            send({ method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: "call_fake", status: "completed" } } });
                        } else {
                            send({ method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: plan.reply ?? "ok from gemini" } } } });
                        }
                        send({ id: msg.id, result: { stopReason: "end_turn" } });
                    })();
                } else if (msg.id !== undefined) {
                    send({ id: msg.id, result: {} });
                }
            }
        });
        process.on("SIGTERM", () => process.exit(0));
        return;
    }
    process.stderr.write(`fake agy: unknown command ${argv.join(" ")}\n`);
    process.exit(64);
}

if (name === "codex") await codex();
else if (name === "agy") await agy();
else if (name === "claude") await claude();
else if (name === "opencode") await opencode();
else {
    process.stderr.write(`fake brain: no harness is called ${name}\n`);
    process.exit(64);
}
