import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { PANEL_ID, type BrainState, type Harness } from "../src/contract";
import { AiApp, type AppHost } from "../src/service/app";
import { loginTail } from "../src/service/brainLogin";
import { Brains, loginProcessId } from "../src/service/brains";
import { findExistingBrain } from "../src/service/existingBrains";
import { CLAUDE_MEMORY_OFF } from "../src/service/harness";
import { askAntigravityModels, askClaudeModels, listModels } from "../src/service/models";
import { readUsage } from "../src/service/usage";
import { conversationRig, settled, turnId, type Rig } from "./support/rig";
import { brainPackage, fakeEnv, fakeLog, packageHost, plan, Recorder, SLOW, tempDir, TestHost } from "./support/host";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
    for (const c of cleanups.splice(0).reverse()) await c();
});

type States = Record<Harness, BrainState>;

/** The brains, each installed from a package of fake brains, signed out. */
async function brains(o: { installed?: Harness[]; root?: string; find?: (harness: Harness) => string | null; downloads?: Record<string, string>; arch?: string } = {}) {
    const root = o.root ?? tempDir("brains");
    const host = new TestHost(fakeEnv(root));
    const installed = Object.fromEntries((o.installed ?? ["codex", "antigravity", "claude-code", "opencode"]).map((h) => [h, brainPackage(root, h)]));
    const states = new Recorder<States>();
    const b = new Brains({ host: { ...host, packages: packageHost(installed, o.downloads) } as never, dir: path.join(root, "storage", "brains"), find: o.find ?? (() => null), onState: states.push, arch: o.arch });
    cleanups.push(async () => {
        await b.shutdown();
        await host.close();
        fs.rmSync(root, { recursive: true, force: true });
    });
    await b.init();
    return { root, host, b, states, installed };
}

// Harnesses run locked down and isolated.
describe("harness launch", () => {
    test("each brain runs from its package, with its own home in the panel's storage and auto-update off", async () => {
        const { root, b, installed } = await brains();
        // an installed package is the brain even when the same program is on PATH
        const elsewhere = path.join(root, "on-path");
        fs.mkdirSync(elsewhere);
        fs.copyFileSync(path.join(installed.codex!, "bin", "codex"), path.join(elsewhere, "codex"));
        expect(b.resolve("codex")).toBe(path.join(installed.codex!, "bin", "codex"));
        expect(b.resolve("antigravity")).toBe(path.join(installed.antigravity!, "bin", "agy"));
        expect(b.resolve("claude-code")).toBe(path.join(installed["claude-code"]!, "bin", "claude"));
        const storage = path.join(root, "storage", "brains");
        expect(b.env("codex")).toEqual({ CODEX_HOME: path.join(storage, "codex") });
        const agyHome = path.join(storage, "antigravity");
        expect(b.env("antigravity")).toEqual({
            HOME: agyHome,
            XDG_CONFIG_HOME: path.join(agyHome, ".config"),
            XDG_CACHE_HOME: path.join(agyHome, ".cache"),
            XDG_DATA_HOME: path.join(agyHome, ".local", "share"),
            USERPROFILE: agyHome,
            APPDATA: path.join(agyHome, "AppData", "Roaming"),
            LOCALAPPDATA: path.join(agyHome, "AppData", "Local"),
            AGY_CLI_DISABLE_AUTO_UPDATE: "1",
        });
        expect(JSON.parse(fs.readFileSync(path.join(agyHome, "antigravity-cli", "settings.json"), "utf8"))).toEqual({
            permissions: {
                allow: ["mcp(paperboard/*)"],
                deny: ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)"],
            },
        });
        expect(b.env("claude-code")).toEqual({ CLAUDE_CONFIG_DIR: path.join(storage, "claude"), DISABLE_AUTOUPDATER: "1" });
        const oc = b.env("opencode");
        expect(oc.OPENCODE_DISABLE_AUTOUPDATE).toBe("1");
        for (const k of ["XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"]) expect(oc[k]!.startsWith(path.join(storage, "opencode") + path.sep)).toBe(true);
        // the status checks ran with those homes, not the user's
        expect(fakeLog(root).filter((e) => e.name === "codex").every((e) => e.env.CODEX_HOME === path.join(storage, "codex"))).toBe(true);
        expect(fakeLog(root).filter((e) => e.name === "agy" && e.event === "run").every((e) => e.env.HOME === agyHome && e.env.XDG_CONFIG_HOME === path.join(agyHome, ".config"))).toBe(true);
    }, SLOW);

    test("Codex runs read-only with its own tools off, reaching only the panel's MCP server", async () => {
        let rig: Rig | null = await conversationRig({ harness: "codex" });
        cleanups.push(() => rig?.close());
        rig.conversation.send("hi");
        await settled(rig);
        const args = rig.host.startedAs(turnId)[0]!.args;
        const configs = args.flatMap((a, i) => (args[i - 1] === "-c" ? [a] : []));
        const disabled = args.flatMap((a, i) => (args[i - 1] === "--disable" ? [a] : []));
        expect(configs).toContain('sandbox_mode="read-only"');
        expect(configs).toContain('approval_policy="never"');
        expect(configs).toContain("check_for_update_on_startup=false");
        for (const f of ["shell_tool", "unified_exec", "apps", "plugins", "browser_use", "computer_use", "multi_agent", "multi_agent_v2", "memories"]) expect(disabled).toContain(f);
        const servers = new Set(configs.filter((c) => c.startsWith("mcp_servers.")).map((c) => c.split(".")[1]));
        expect([...servers]).toEqual(["paperboard"]);
        expect(configs).toContain(`mcp_servers.paperboard.url=${JSON.stringify(rig.mcp.url)}`);
        expect(configs).toContain('mcp_servers.paperboard.bearer_token_env_var="PAPERBOARD_COMPUTER_MCP_TOKEN"');
    }, SLOW);

    test("Claude Code gets only WebSearch and Agent, with a strict MCP config naming only the panel's server", async () => {
        const rig = await conversationRig({ harness: "claude-code" });
        cleanups.push(() => rig.close());
        rig.conversation.send("hi");
        await settled(rig);
        const start = rig.host.startedAs(turnId)[0]!;
        const args = start.args;
        const after = (flag: string) => {
            const i = args.indexOf(flag);
            const out: string[] = [];
            for (let j = i + 1; j < args.length && !args[j]!.startsWith("--"); j++) out.push(args[j]!);
            return out;
        };
        expect(after("--tools")).toEqual(["WebSearch", "Agent"]);
        expect(after("--allowedTools")).toEqual(["WebSearch", "Agent", "mcp__paperboard"]);
        expect(args).toContain("--strict-mcp-config");
        expect(after("--permission-mode")).toEqual(["dontAsk"]);
        const mcp = JSON.parse(after("--mcp-config")[0]!);
        expect(Object.keys(mcp.mcpServers)).toEqual(["paperboard"]);
        expect(mcp.mcpServers.paperboard.url).toBe(rig.mcp.url);
        expect(start.env).toMatchObject({ ...CLAUDE_MEMORY_OFF, DISABLE_AUTO_COMPACT: "1" });
    }, SLOW);
});

// A brain the person already has is offered, and runs only once they choose it.
describe("brains already on the computer", () => {
    const programName = (harness: Harness) => (harness === "claude-code" ? "claude" : harness);
    /** a brain's program outside any daemon package, as a person's own install would be */
    const ownProgram = (root: string, harness: Harness) => path.join(brainPackage(path.join(root, "own"), harness), "bin", programName(harness));
    const runsOf = (root: string) => fakeLog(root).filter((e) => e.name === "codex" && e.event === "run");
    const found = (own: string) => (h: Harness) => (h === "codex" ? own : null);

    test("one that's there is offered and nothing of it runs; chosen, it runs as it is with the panel's own home, and nothing is downloaded", async () => {
        const root = tempDir("own-brains");
        const own = ownProgram(root, "codex");
        const { b } = await brains({ installed: [], root, find: found(own) });
        expect(b.snapshot().codex).toMatchObject({ phase: "none", installed: false, found: own, existing: null });
        expect(b.resolve("codex")).toBeNull();
        expect(runsOf(root)).toEqual([]);
        // the others have nothing to offer
        expect(b.snapshot()["claude-code"]).toMatchObject({ phase: "none", found: null });
        await expect(b.useFound("claude-code")).rejects.toThrow("Claude isn't on this computer");

        await b.useFound("codex");
        expect(b.snapshot().codex).toMatchObject({ phase: "installed", installed: true, version: "9.8.7", existing: own, found: null });
        expect(b.resolve("codex")).toBe(own);
        // its version and sign-in were asked with the panel's home, never the person's
        const storage = path.join(root, "storage", "brains");
        expect(runsOf(root).map((e) => e.argv.join(" "))).toEqual(["--version", "login status"]);
        for (const run of runsOf(root)) expect(run.env.CODEX_HOME).toBe(path.join(storage, "codex"));
        // installing it is looking again: the test's package host refuses every download
        await b.install("codex");
        expect(b.snapshot().codex.phase).toBe("installed");
    }, SLOW);

    test("the choice is kept: the next start runs the chosen program without asking again", async () => {
        const root = tempDir("own-brains");
        const own = ownProgram(root, "codex");
        const first = await brains({ installed: [], root, find: found(own) });
        await first.b.useFound("codex");
        // the program is no longer where a look would find it; the choice names its path
        const second = await brains({ installed: [], root, find: () => null });
        expect(second.b.snapshot().codex).toMatchObject({ phase: "installed", existing: own });
        expect(second.b.resolve("codex")).toBe(own);
    }, SLOW);

    test("an installed package is the brain: one on the computer isn't offered, and can't be chosen", async () => {
        const root = tempDir("own-brains");
        const own = ownProgram(root, "codex");
        const { b, installed } = await brains({ installed: ["codex"], root, find: () => own });
        expect(b.resolve("codex")).toBe(path.join(installed.codex!, "bin", "codex"));
        expect(b.snapshot().codex).toMatchObject({ existing: null, found: null });
        await expect(b.useFound("codex")).rejects.toThrow("has its own copy installed already");
        expect(b.resolve("codex")).toBe(path.join(installed.codex!, "bin", "codex"));
    }, SLOW);

    test("a chosen one that won't say its version is a failure that names it; trying again looks again, and only asking for its own copy downloads", async () => {
        const root = tempDir("own-brains");
        const own = ownProgram(root, "codex");
        const { b } = await brains({ installed: [], root, find: found(own) });
        fs.writeFileSync(path.join(root, "plan.json"), JSON.stringify({ versionFails: true }));
        await expect(b.useFound("codex")).rejects.toThrow("cannot start");
        const codex = b.snapshot().codex;
        expect(codex).toMatchObject({ phase: "failed", existing: own });
        expect(codex.error).toContain(own);
        // trying again never turns into a download
        await expect(b.install("codex")).rejects.toThrow("cannot start");
        expect(b.snapshot().codex.error).not.toContain("didn't install");
        // its own copy is the person's to ask for: the test's host refuses the download
        await expect(b.installOwn("codex")).rejects.toThrow("no download");
        expect(b.snapshot().codex).toMatchObject({ phase: "failed", existing: own });
        expect(b.snapshot().codex.error).toContain("didn't install");
    }, SLOW);

    test("a chosen one that works but whose sign-in status can't be read keeps its version, and trying again is not a download", async () => {
        const root = tempDir("own-brains");
        const own = ownProgram(root, "codex");
        const { b } = await brains({ installed: [], root, find: found(own) });
        fs.writeFileSync(path.join(root, "plan.json"), JSON.stringify({ status: { exit: 2, stderr: "panic: config.toml is corrupt\n" } }));
        await expect(b.useFound("codex")).rejects.toThrow("config.toml is corrupt");
        expect(b.snapshot().codex).toMatchObject({ phase: "failed", installed: true, version: "9.8.7", existing: own });
        fs.rmSync(path.join(root, "plan.json"));
        await b.install("codex");
        expect(b.snapshot().codex).toMatchObject({ phase: "installed", existing: own, error: null });
    }, SLOW);

    test("asking for its own copy where there's no build for the computer is refused to the asker, and the chosen one keeps running", async () => {
        const root = tempDir("own-brains");
        const own = ownProgram(root, "codex");
        const { b } = await brains({ installed: [], root, find: found(own), arch: "ia32" });
        await b.useFound("codex");
        // refused as it's asked, not in a promise nobody waits on: the download itself is followed through state
        let refused: unknown = null;
        try {
            // quiet: the download is followed through state; this test asserts the refusal thrown as it's asked
            void b.installOwn("codex").catch(() => undefined);
        } catch (e) {
            refused = e;
        }
        expect(String(refused)).toContain("Codex has no build for this computer");
        expect(b.snapshot().codex).toMatchObject({ phase: "installed", existing: own, error: null });
    }, SLOW);

    test("asking for its own copy makes the package the brain, and the choice ends with it", async () => {
        const root = tempDir("own-brains");
        const own = ownProgram(root, "codex");
        const pkg = brainPackage(root, "codex");
        const { b } = await brains({ installed: [], root, find: found(own), downloads: { codex: pkg } });
        await b.useFound("codex");
        await b.installOwn("codex");
        expect(b.resolve("codex")).toBe(path.join(pkg, "bin", "codex"));
        expect(b.snapshot().codex).toMatchObject({ phase: "installed", version: "1.0.0", existing: null, found: null });
        expect(JSON.parse(fs.readFileSync(path.join(root, "storage", "brains", "choices.json"), "utf8"))).toEqual({});
    }, SLOW);

    test("a chosen one that's gone is a failure naming where it was, not a quiet return to nothing", async () => {
        const root = tempDir("own-brains");
        const own = ownProgram(root, "codex");
        const first = await brains({ installed: [], root, find: found(own) });
        await first.b.useFound("codex");
        fs.rmSync(own);
        const { b } = await brains({ installed: [], root, find: () => null });
        expect(b.snapshot().codex).toMatchObject({ phase: "failed", installed: false, existing: own });
        expect(b.snapshot().codex.error).toContain(`isn't at ${own} anymore`);
        expect(b.resolve("codex")).toBeNull();
    }, SLOW);
});

describe("looking for a brain on the computer", () => {
    const env = (platform: NodeJS.Platform, dirs: string[], home: string) => ({ platform, pathEnv: dirs.join(platform === "win32" ? ";" : ":"), home });
    const program = (dir: string, name: string, mode = 0o755) => {
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, name);
        fs.writeFileSync(file, "x", { mode });
        return file;
    };

    test("PATH comes first, then the folders each harness's own installer uses", () => {
        const root = tempDir("find");
        cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
        const home = path.join(root, "home");
        const onPath = program(path.join(root, "bin"), "codex");
        expect(findExistingBrain("codex", env("linux", [path.join(root, "bin")], home))).toBe(onPath);
        const installer = program(path.join(home, ".claude", "local"), "claude");
        expect(findExistingBrain("claude-code", env("linux", [], home))).toBe(installer);
        const opencode = program(path.join(home, ".opencode", "bin"), "opencode");
        expect(findExistingBrain("opencode", env("linux", [], home))).toBe(opencode);
        const agy = program(path.join(root, "bin"), "agy");
        expect(findExistingBrain("antigravity", env("linux", [path.join(root, "bin")], home))).toBe(agy);
        // another harness's folder isn't searched
        expect(findExistingBrain("codex", env("linux", [], home))).toBeNull();
    });

    test("a file that can't be run, or a folder, isn't a program", () => {
        if (process.platform === "win32") return;
        const root = tempDir("find");
        cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
        program(path.join(root, "bin"), "codex", 0o644);
        fs.mkdirSync(path.join(root, "dirs", "claude"), { recursive: true });
        expect(findExistingBrain("codex", env("linux", [path.join(root, "bin")], root))).toBeNull();
        expect(findExistingBrain("claude-code", env("linux", [path.join(root, "dirs")], root))).toBeNull();
    });

    test("on Windows only an .exe counts: an npm shim needs arguments of its own", () => {
        const root = tempDir("find");
        cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
        const dir = path.join(root, "bin");
        program(dir, "codex.cmd");
        expect(findExistingBrain("codex", env("win32", [dir], root))).toBeNull();
        const exe = program(dir, "codex.exe");
        expect(findExistingBrain("codex", env("win32", [dir], root))).toBe(exe);
        const localAppData = path.join(root, "AppData", "Local");
        const agyExe = program(path.join(localAppData, "agy", "bin"), "agy.exe");
        expect(findExistingBrain("antigravity", { ...env("win32", [], root), localAppData })).toBe(agyExe);
    });
});

// Brain sign-in input is checked.
describe("brain sign-in", () => {
    test("a pasted browser address must be the loopback callback's host, port and path, or nothing is requested", async () => {
        const { root, b, states } = await brains({ installed: ["codex"] });
        expect(b.snapshot().codex.phase).toBe("installed");
        // something else listening on this computer, which a pasted address must never reach
        const hits: string[] = [];
        const other = http.createServer((req, res) => {
            hits.push(req.url ?? "");
            res.end("hi");
        });
        await new Promise<void>((ok) => other.listen(0, "127.0.0.1", ok));
        cleanups.push(() => new Promise<void>((ok) => other.close(() => ok())));
        const otherPort = (other.address() as AddressInfo).port;

        await b.signIn("codex", "browser");
        await states.until((s) => !!s.at(-1)?.codex.login?.callback, "Codex's sign-in page");
        const callback = b.snapshot().codex.login!.callback!;
        const port = Number(new URL(callback).port);
        expect(callback).toBe(`http://127.0.0.1:${port}/auth/callback`);
        for (const bad of [
            `http://127.0.0.2:${port}/auth/callback?code=x`,
            `http://example.com:${port}/auth/callback?code=x`,
            `http://127.0.0.1:${otherPort}/auth/callback?code=x`,
            `http://localhost:${otherPort}/auth/callback?code=x`,
            `http://127.0.0.1:${port}/elsewhere?code=x`,
            `https://127.0.0.1:${port}/auth/callback?code=x`,
            `http://127.0.0.1:${port}/auth/callback`,
            42,
        ]) {
            await expect(b.finishAt("codex", bad)).rejects.toThrow(/That (isn't the address your browser ended on|address has no sign-in answer)/);
        }
        expect(hits).toEqual([]);
        expect(fakeLog(root).filter((e) => e.event === "callback")).toEqual([]);

        await b.finishAt("codex", `${callback}?code=the-answer&state=s`);
        await states.until((s) => s.at(-1)?.codex.phase === "ready", "Codex to be signed in");
        expect(fakeLog(root).filter((e) => e.event === "callback").map((e) => e.query)).toEqual(["?code=the-answer&state=s"]);
        expect(b.snapshot().codex).toMatchObject({ signedIn: true, account: "ChatGPT", login: null, error: null });
    }, SLOW);

    test("a pasted code goes to the login's input once, trimmed; bad codes are refused and no code is ever published", async () => {
        const { host, b, states } = await brains({ installed: ["claude-code"] });
        await b.signIn("claude-code");
        await states.until((s) => s.at(-1)?.["claude-code"].login?.expectsCode === true, "Claude's sign-in page");
        expect(b.snapshot()["claude-code"].login!.url).toStartWith("https://claude.com/cai/oauth/authorize?");
        for (const bad of ["", "   ", "line one\nline two", 42, null, "x".repeat(2001)]) {
            await expect(b.submitCode("claude-code", bad)).rejects.toThrow("That isn't a sign-in code.");
        }
        await b.submitCode("claude-code", "  the-pasted-code  ");
        await states.until((s) => s.at(-1)?.["claude-code"].phase === "ready", "Claude to be signed in");
        expect(host.writes).toEqual([{ id: loginProcessId("claude-code"), data: "the-pasted-code\n" }]);
        expect(JSON.stringify(states.items)).not.toContain("the-pasted-code");
        expect(b.snapshot()["claude-code"]).toMatchObject({ signedIn: true, account: "user@example.com" });
    }, SLOW);

    test("a login never opens a browser on the computer: its page is the panel's to open, on the device in hand", async () => {
        const { root, b, states } = await brains({ installed: ["claude-code"] });
        await b.signIn("claude-code");
        await states.until((s) => !!s.at(-1)?.["claude-code"].login, "Claude's sign-in page");
        const login = fakeLog(root).filter((e) => e.name === "claude" && e.event === "run" && e.argv[0] === "auth" && e.argv[1] === "login");
        expect(login).toHaveLength(1);
        // the program BROWSER names does nothing; the status and logout commands don't need it
        expect(login[0]!.env.BROWSER).toBe(process.platform === "win32" ? undefined : "true");
        expect(fakeLog(root).filter((e) => e.name === "claude" && e.event === "run" && e.argv[1] === "status").every((e) => e.env.BROWSER === undefined)).toBe(true);
        await b.cancelSignIn("claude-code");
    }, SLOW);

    test("Codex's device sign-in shows its one-time code from the captured output", async () => {
        const { b, states } = await brains({ installed: ["codex"] });
        await b.signIn("codex", "code");
        await states.until((s) => !!s.at(-1)?.codex.login, "Codex's device code");
        expect(b.snapshot().codex.login).toEqual({ url: "https://auth.openai.com/codex/device", code: "RJEL-90J2I", expectsCode: false, callback: null });
        await expect(b.submitCode("codex", "RJEL-90J2I")).rejects.toThrow("Codex isn't waiting for a code.");
        await b.cancelSignIn("codex");
        expect(b.snapshot().codex).toMatchObject({ phase: "installed", login: null, error: null });
    }, SLOW);

    test("Antigravity signs in with a pasted Google authorization code, names no account it wasn't told, and has no Sign out that would reach past the panel", async () => {
        const { host, b, states } = await brains({ installed: ["antigravity"] });
        expect(b.snapshot().antigravity).toMatchObject({ phase: "installed", installed: true, signedIn: false });
        await b.signIn("antigravity");
        await states.until((s) => s.at(-1)?.antigravity.login?.expectsCode === true, "Antigravity's sign-in page");
        expect(b.snapshot().antigravity.login!.url).toStartWith("https://accounts.google.com/o/oauth2/auth?");
        await b.submitCode("antigravity", "  4/0A-google-code  ");
        await states.until((s) => s.at(-1)?.antigravity.phase === "ready", "Antigravity to be signed in");
        expect(host.writes.filter((w) => w.id === loginProcessId("antigravity"))).toEqual([{ id: loginProcessId("antigravity"), data: "4/0A-google-code\n" }]);
        expect(JSON.stringify(states.items)).not.toContain("4/0A-google-code");
        expect(b.snapshot().antigravity).toMatchObject({ signedIn: true, account: null, login: null, error: null });
        // its sign-in is the computer's (the OS keyring): signing out here would sign the user out everywhere
        expect(() => b.signOut("antigravity")).toThrow("Antigravity uses this computer's own sign-in; sign out of it there");
        expect(b.snapshot().antigravity).toMatchObject({ phase: "ready", signedIn: true });
    }, SLOW);
});

// A failed login says why in its own words, not in the sign-in page's one-time address.
describe("login failures", () => {
    test("a refused code is reported as the login said it, without the page's address or the code prompt", () => {
        const said = [
            "Opening browser to sign in…",
            "If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&client_id=x&state=N7jC4UNDeLPHGc16VnwHtDVKuLqgHuherLomLSSAxoM",
            "Paste code here if prompted > Login failed: That code wasn't accepted. It may be incomplete, expired, already used, or from an earlier sign-in attempt.",
        ].join("\n");
        expect(loginTail(said)).toBe("Login failed: That code wasn't accepted. It may be incomplete, expired, already used, or from an earlier sign-in attempt.");
        // nothing the login said beyond its page: nothing to add
        expect(loginTail("Opening browser to sign in…\nIf the browser didn't open, visit: https://claude.com/cai/oauth/authorize?state=abc\nPaste code here if prompted >")).toBe("");
    });
});

// Failures are shown, not swallowed (brains, models and the service).
describe("brain failures", () => {
    test("a status that can't be read is failed, never signed out", async () => {
        const root = tempDir("status");
        cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
        // even a -32000 server error with a non-auth message must fail rather than report signed-out
        plan(root, { status: { exit: 2, stderr: "panic: config.toml is corrupt\n" }, agyStatusError: { code: -32000, message: "keychain locked" } });
        const host = new TestHost(fakeEnv(root));
        cleanups.push(() => host.close());
        const b = new Brains({
            host: { ...host, packages: packageHost({ codex: brainPackage(root, "codex"), antigravity: brainPackage(root, "antigravity") }) } as never,
            dir: path.join(root, "brains"),
            find: () => null,
            onState: () => {},
        });
        await b.init();
        expect(b.snapshot().codex).toMatchObject({ phase: "failed", installed: true, signedIn: false });
        expect(b.snapshot().codex.error).toContain("panic: config.toml is corrupt");
        expect(b.snapshot().antigravity).toMatchObject({ phase: "failed", installed: true, signedIn: false });
        expect(b.snapshot().antigravity.error).toContain("keychain locked");
    }, SLOW);

    test("a model listing that fails or is empty is an error, and a freshly signed-in Claude or Antigravity still lists its models", async () => {
        const { root, host, b } = await brains({ installed: ["codex", "antigravity", "claude-code"] });
        const run = (_c: string, args: string[], o: { timeoutMs: number }) => host.exec(b.resolve("codex")!, args, { timeoutMs: o.timeoutMs, env: b.env("codex") });
        const claude = () => askClaudeModels(host, { command: b.resolve("claude-code")!, env: b.env("claude-code"), cwd: path.join(root, "models") });
        const antigravity = () => askAntigravityModels(host, { command: b.resolve("antigravity")!, home: b.home("antigravity"), env: b.env("antigravity"), cwd: path.join(root, "models") });
        plan(root, { models: { exit: 1, stderr: "not signed in" } });
        await expect(listModels("codex", b.homes, run, claude, antigravity)).rejects.toThrow("Codex couldn't list its models: not signed in");
        plan(root, { models: { stdout: '{"models":[]}' } });
        await expect(listModels("codex", b.homes, run, claude, antigravity)).rejects.toThrow("Codex's model list is empty.");
        plan(root, { models: { stdout: '{"models":[{"slug":"gpt-x","display_name":"GPT X","visibility":"list","priority":1}]}' } });
        expect(await listModels("codex", b.homes, run, claude, antigravity)).toEqual([{ id: "gpt-x", name: "GPT X", description: null, older: false }]);

        // Antigravity lists models via ACP session/new
        plan(root, { agyModels: [] });
        await expect(listModels("antigravity", b.homes, run, claude, antigravity)).rejects.toThrow("Antigravity's model list is empty.");
        plan(root, {
            agyModels: [
                { value: "gemini-3-flash", name: "Gemini 3 Flash", description: "Fast" },
                { value: "gemini-3.1-pro-high", name: "Gemini 3.1 Pro (High)" },
            ],
        });
        expect(await listModels("antigravity", b.homes, run, claude, antigravity)).toEqual([
            { id: "gemini-3-flash", name: "Gemini 3 Flash", description: "Fast", older: false },
            { id: "gemini-3.1-pro-high", name: "Gemini 3.1 Pro (High)", description: null, older: false },
        ]);

        // no catalog yet: Claude itself is asked, over stream-json
        expect(fs.existsSync(path.join(b.homes.claude, "cache", "model-catalog"))).toBe(false);
        plan(root, { claudeModels: [] });
        await expect(listModels("claude-code", b.homes, run, claude, antigravity)).rejects.toThrow("Claude's model list is empty.");
        plan(root, {
            claudeModels: [
                { value: "default", resolvedModel: "claude-default", displayName: "Default" },
                { value: "opus", resolvedModel: "claude-opus-5-5", description: "Opus 5.5 · Most capable" },
            ],
        });
        expect(await listModels("claude-code", b.homes, run, claude, antigravity)).toEqual([{ id: "claude-opus-5-5", name: "Opus 5.5", description: "Most capable", older: false }]);
        // each Claude it asked was stopped once it answered: nothing reached a model
        const asked = host.started.filter((s) => s.id.includes(".models.") && !s.id.includes(".acp."));
        expect(asked).toHaveLength(2);
        for (const s of asked) await host.gone(s.id);
        expect(host.kills.filter((k) => k.id.includes(".models.") && !k.id.includes(".acp.")).map((k) => k.signal)).toEqual(["SIGTERM", "SIGTERM"]);
    }, SLOW);

    test("a brain's plan usage is read from its harness, which is stopped once it has answered", async () => {
        const { root, host, b } = await brains({ installed: ["codex", "claude-code"] });
        const launch = (h: Harness) => ({ command: b.resolve(h)!, env: b.env(h), cwd: path.join(root, "models") });
        // Claude's get_usage, as Claude Code 2.1 answers it (trimmed): utilization is a percent already
        plan(root, {
            claudeUsage: {
                subscription_type: "max",
                rate_limits_available: true,
                rate_limits: {
                    five_hour: { utilization: 15, resets_at: "2026-11-21T08:50:00.809838+00:00" },
                    seven_day: { utilization: 79, resets_at: "2026-11-23T22:00:00.809857+00:00" },
                    seven_day_opus: null,
                    extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null },
                    limits: [
                        { kind: "session", percent: 15, resets_at: "2026-11-21T08:50:00.809838+00:00", scope: null },
                        { kind: "weekly_scoped", percent: 47, resets_at: "2026-11-23T21:59:59.809991+00:00", scope: { model: { id: null, display_name: "Fable" } } },
                    ],
                },
            },
        });
        expect(await readUsage("claude-code", host, launch("claude-code"))).toEqual({
            plan: "Max",
            windows: [
                { id: "session", label: "Session", used: 15, resetsAt: "2026-11-21T08:50:00.809Z" },
                { id: "weekly", label: "Weekly", used: 79, resetsAt: "2026-11-23T22:00:00.809Z" },
                { id: "weekly-fable", label: "Weekly · Fable", used: 47, resetsAt: "2026-11-23T21:59:59.809Z" },
            ],
        });
        // an API key: billed by use, no limits
        plan(root, { claudeUsage: { subscription_type: null, rate_limits_available: false, rate_limits: null } });
        expect(await readUsage("claude-code", host, launch("claude-code"))).toEqual({ plan: null, windows: [] });
        // a plan whose limits didn't come back is a failed read, never "no limits"
        plan(root, { claudeUsage: { subscription_type: "max", rate_limits_available: true, rate_limits: null } });
        await expect(readUsage("claude-code", host, launch("claude-code"))).rejects.toThrow("Claude couldn't get its plan's limits right now. Try again in a moment.");

        // Codex's app-server: a Free plan's one window is a month long
        plan(root, {
            codexUsage: {
                rateLimits: { limitId: "codex", primary: { usedPercent: 7, windowDurationMins: 43200, resetsAt: 1796373331 }, secondary: null, planType: "free" },
                rateLimitsByLimitId: { codex: { limitId: "codex", primary: { usedPercent: 7, windowDurationMins: 43200, resetsAt: 1796373331 }, secondary: null, planType: "free" } },
            },
        });
        expect(await readUsage("codex", host, launch("codex"))).toEqual({ plan: "Free", windows: [{ id: "primary", label: "Monthly", used: 7, resetsAt: new Date(1796373331_000).toISOString() }] });
        plan(root, { codexUsage: { rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300 }, secondary: { usedPercent: 120, windowDurationMins: 10080, resetsAt: 1796373331 }, planType: "plus" } } });
        expect(await readUsage("codex", host, launch("codex"))).toEqual({
            plan: "Plus",
            windows: [
                { id: "primary", label: "Session", used: 40, resetsAt: null },
                { id: "secondary", label: "Weekly", used: 100, resetsAt: new Date(1796373331_000).toISOString() },
            ],
        });
        plan(root, { codexUsageError: "not signed in" });
        await expect(readUsage("codex", host, launch("codex"))).rejects.toThrow("Codex couldn't say how much of its plan is used: not signed in");
        await expect(readUsage("opencode", host, launch("codex"))).rejects.toThrow("opencode has no usage limits of its own to show");

        // every harness asked was stopped once it answered: nothing reached a model
        const asked = host.started.filter((s) => s.id.includes(".usage."));
        expect(asked).toHaveLength(6);
        for (const s of asked) await host.gone(s.id);
        expect(host.kills.filter((k) => k.id.includes(".usage.")).map((k) => k.signal)).toEqual(Array(6).fill("SIGTERM"));
    }, SLOW);

    test("a Claude or Antigravity that ends while it is asked for its models is a failed listing, not a crashed service", async () => {
        const root = tempDir("models-exit");
        const host = new TestHost();
        cleanups.push(async () => {
            await host.close();
            fs.rmSync(root, { recursive: true, force: true });
        });
        const quits = path.join(root, "quits.mjs");
        fs.writeFileSync(quits, 'process.stderr.write("no config\\n");\nprocess.exit(0);\n');
        const unhandled: unknown[] = [];
        const note = (e: unknown) => unhandled.push(e);
        process.on("unhandledRejection", note);
        try {
            // a write that is slow to land: Claude has ended before anything awaits its answer
            const slowWrite = { ...host, write: async (id: string) => {
                await host.gone(id);
                // quiet: a write still pending when Claude ends, which is the case under test; nothing waits on its length
                await new Promise((r) => setTimeout(r, 20));
            } };
            await expect(askClaudeModels(slowWrite, { command: quits, env: {}, cwd: path.join(root, "models") })).rejects.toThrow("Claude ended before it listed its models (exit 0): no config");
            // an Antigravity process that exits before start() resolves still surfaces its exit code and stderr
            const slowStart = {
                ...host,
                start: async (o: Parameters<TestHost["start"]>[0]) => {
                    await host.start(o);
                    await host.gone(o.id);
                },
            };
            await expect(askAntigravityModels(slowStart, { command: quits, home: root, env: {}, cwd: path.join(root, "models") })).rejects.toThrow("Antigravity ended before answering (exit 0): no config");
            // the rejection happened while the write was pending; a rejection left unhandled is reported once the task it was in has run
            await new Promise((r) => setImmediate(r));
        } finally {
            process.off("unhandledRejection", note);
        }
        expect(unhandled).toEqual([]);
    }, SLOW);

    test("saved settings that don't read stop the service with why, never taken for a fresh install", async () => {
        const root = tempDir("settings");
        try {
            const written: unknown[] = [];
            const app = new AiApp({ storageDir: async () => root, readSettings: async () => ({ name: "Ada", harness: "codex", compaction: "shred" }), writeSettings: async (s: unknown) => void written.push(s) } as unknown as AppHost);
            const ctx = { state: {} as never, setState: () => {}, emit: () => {} };
            await expect(app.init(ctx)).rejects.toThrow("the agent's settings can't be read (compaction is summarize or forget); they were left as they are");
            await expect(app.ready()).rejects.toThrow("the Agent service didn't start: the agent's settings can't be read");
            expect(written).toEqual([]);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test("a service whose init throws rejects ready(), so its blocks fail instead of hanging", async () => {
        const app = new AiApp({ storageDir: async () => Promise.reject(new Error("the panel's storage is gone")) } as unknown as AppHost);
        const ctx = { state: {} as never, setState: () => {}, emit: () => {} };
        await expect(app.init(ctx)).rejects.toThrow("the panel's storage is gone");
        await expect(app.ready()).rejects.toThrow("the Agent service didn't start: the panel's storage is gone");
        const send = app.flowBlocks().commands!.find((c) => c.id === "send-message")!;
        await expect(Promise.resolve(send.run({ message: "hi" }, { panelId: PANEL_ID, progress: () => {}, signal: new AbortController().signal }))).rejects.toThrow("the Agent service didn't start");
    });
});
