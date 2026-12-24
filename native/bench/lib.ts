// Shared by the bench scripts: launching the built app in the private desktop,
// finding its processes and reading their memory and CPU. See ../docs/baseline.md.
import { readFileSync, readdirSync, openSync } from "node:fs";
import { loadavg } from "node:os";
import { join, resolve } from "node:path";
import { Cdp, targets } from "./cdp";

export const ROOT = process.env.BENCH_ROOT ?? "";
if (!ROOT.startsWith("/var/tmp/")) throw new Error("set BENCH_ROOT (run native/bench/setup.sh)");
export const REPO = resolve(import.meta.dir, "../..");
export const APP = join(REPO, "apps/paperboard/dist/linux-unpacked/paperboard");
export const CDP_PORT = 47911;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const load = () => loadavg().map((n) => n.toFixed(2)).join(" ");
export function stats(values: number[]) {
    const s = [...values].sort((a, b) => a - b);
    const mid = s.length >> 1;
    const r = (n: number) => Math.round(n * 10) / 10;
    return { n: s.length, median: r(s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2), min: r(s[0]!), max: r(s.at(-1)!) };
}

export function appEnv(dataDir = join(ROOT, "data")): Record<string, string> {
    const env: Record<string, string> = {
        PATH: process.env.PATH!, LANG: "en_US.UTF-8", SHELL: "/bin/bash", USER: process.env.USER!,
        XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR!, XDG_SESSION_TYPE: "wayland",
        HOME: join(ROOT, "home"), XDG_CONFIG_HOME: join(ROOT, "cfg"), XDG_DATA_HOME: join(ROOT, "xdg-data"), XDG_CACHE_HOME: join(ROOT, "cache"),
        PAPERBOARD_DIR: dataDir, WAYLAND_DISPLAY: "pb-baseline-wl",
        DBUS_SESSION_BUS_ADDRESS: readFileSync(join(ROOT, "dbus"), "utf8").trim(),
    };
    return env;
}

export type Proc = { pid: number; ppid: number; args: string; role: string };

function read(path: string): string {
    try { return readFileSync(path, "utf8"); } catch { return ""; } // quiet: the process exited while being read
}

function ppidOf(pid: number): number {
    const stat = read(`/proc/${pid}/stat`);
    return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1] ?? 0);
}

export function role(args: string): string {
    const panel = args.match(/panels\/dev\.paperboard\.(\w+)\/dist\/service\.js/);
    if (panel) return `service:${panel[1]}`;
    if (args.includes("paperboard-supervisor") || args.includes("/supervisor")) return "supervisor";
    const type = args.match(/--type=([\w-]+)/);
    if (args.startsWith(APP)) return type ? `app:${type[1]}` : "app:main+daemon";
    if (args.startsWith(join(ROOT, "crane"))) return "daemon";
    if (args.startsWith("bwrap") || args.includes("glycin")) return "app:icon-loader";
    return "workload:" + args.split(" ")[0]!.split("/").pop();
}

/** Every process started from `root` pids, or carrying this run's data folder in its environment. */
export function processes(roots: number[], dataDir = join(ROOT, "data")): Proc[] {
    const all = readdirSync("/proc").filter((d) => /^\d+$/.test(d)).map(Number).filter((p) => p !== process.pid);
    const parents = new Map(all.map((p) => [p, ppidOf(p)]));
    const mine = new Set(roots.filter((p) => parents.has(p)));
    // Electron's main process doesn't keep a readable environment, so its
    // --user-data-dir (ours alone) finds it too
    const profile = dataDir === join(ROOT, "data") ? `--user-data-dir=${join(ROOT, "udd")}` : null;
    for (const p of all) {
        if (read(`/proc/${p}/environ`).split("\0").includes(`PAPERBOARD_DIR=${dataDir}`)) mine.add(p);
        else if (profile && read(`/proc/${p}/cmdline`).split(/[\0 ]/).includes(profile)) mine.add(p);
    }
    for (let grew = true; grew;) {
        grew = false;
        for (const p of all) if (!mine.has(p) && mine.has(parents.get(p)!)) { mine.add(p); grew = true; }
    }
    return [...mine].map((pid) => {
        const args = read(`/proc/${pid}/cmdline`).replaceAll("\0", " ").trim();
        return { pid, ppid: parents.get(pid)!, args, role: role(args) };
    }).filter((p) => p.args);
}

export function pssKb(pid: number): number {
    const m = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+)/m);
    if (!m) throw new Error(`no PSS for ${pid}`);
    return Number(m[1]);
}

/** utime + stime in ms (USER_HZ is 100 on Linux). */
export function cpuMs(pid: number): number {
    const stat = read(`/proc/${pid}/stat`);
    const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return (Number(f[11] ?? 0) + Number(f[12] ?? 0)) * 10;
}

/** Stops only the given processes: SIGTERM to `main`, SIGKILL to whatever of ours outlives it. */
export async function stop(main: number, dataDir = join(ROOT, "data")): Promise<void> {
    const known = processes([main], dataDir).map((p) => p.pid);
    try { process.kill(main, "SIGTERM"); } catch {} // quiet: the main process is gone; its leftovers are handled below
    const alive = () => known.filter((p) => read(`/proc/${p}/cmdline`) !== "");
    for (let i = 0; i < 300 && alive().length; i++) await sleep(50);
    const left = alive();
    if (left.length) console.error("had to SIGKILL", left.map((p) => `${p} ${read(`/proc/${p}/cmdline`).slice(0, 120)}`));
    for (const p of left) try { process.kill(p, "SIGKILL"); } catch {} // quiet: exited between the two
    await sleep(200);
}

export function launch(extra: string[] = []) {
    const log = openSync(join(ROOT, "logs/app.log"), "w");
    const started = Date.now();
    const child = Bun.spawn([APP, "--ozone-platform=wayland", `--user-data-dir=${join(ROOT, "udd")}`, `--remote-debugging-port=${CDP_PORT}`, ...extra], {
        env: appEnv(), stdio: ["ignore", log, log],
    });
    return { pid: child.pid, started };
}

/** Attaches to the shell page as soon as it exists. */
export async function shell(timeoutMs = 30_000): Promise<Cdp> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
        try {
            const t = (await targets(CDP_PORT)).find((t) => t.type === "page" && t.url.includes("shell/index.html"));
            if (t) return await Cdp.connect(t.webSocketDebuggerUrl);
        } catch {} // quiet: polling until the port is open
        await sleep(5);
    }
    throw new Error("the shell page never appeared");
}

export const PANELS = ["Blocks", "Bot Creator", "Drive", "Game Server", "Terminal"];

/** Resolves in the page once Home lists every panel; `already` means it did when we looked. */
export async function homeListed(c: Cdp): Promise<{ t: number; already: boolean }> {
    for (;;) {
        try {
            return await c.eval<{ t: number; already: boolean }>(HOME_LISTED);
        } catch (err) {
            // the first document is replaced by the shell's: ask the new one
            if (!/context was destroyed/i.test(String(err))) throw err;
        }
    }
}

const HOME_LISTED = `new Promise((done, fail) => {
    const names = ${JSON.stringify(PANELS)};
    const listed = () => { const t = document.body?.innerText ?? ""; return names.every((n) => t.includes(n)); };
    if (listed()) return done({ t: Date.now(), already: true });
    const seen = new MutationObserver(() => { if (listed()) { seen.disconnect(); done({ t: Date.now(), already: false }); } });
    seen.observe(document, { subtree: true, childList: true, characterData: true });
    setTimeout(() => fail(new Error("Home never listed the panels")), 30000);
})`;

export function mappedAt(pid: number): number | null {
    const m = readFileSync(join(ROOT, "logs/kwin.log"), "utf8").match(new RegExp(`PBMAP (\\d+) ${pid} `));
    return m ? Number(m[1]) : null;
}


/** PSS (MB) now, per role, and CPU (% of one core) over `cpuSeconds`. */
export async function sample(roots: number[], dataDir = join(ROOT, "data"), cpuSeconds = 60) {
    const procs = processes(roots, dataDir);
    const mb: Record<string, number> = {}, cpu: Record<string, number> = {}, count: Record<string, number> = {};
    for (const p of procs) {
        mb[p.role] = (mb[p.role] ?? 0) + pssKb(p.pid) / 1024;
        count[p.role] = (count[p.role] ?? 0) + 1;
    }
    const before = new Map(procs.map((p) => [p.pid, cpuMs(p.pid)]));
    const started = performance.now();
    await sleep(cpuSeconds * 1000);
    const elapsed = performance.now() - started;
    // processes that started during the window count from zero
    for (const p of processes(roots, dataDir)) cpu[p.role] = (cpu[p.role] ?? 0) + ((cpuMs(p.pid) - (before.get(p.pid) ?? 0)) / elapsed) * 100;
    const r = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).sort().map(([k, v]) => [k, Math.round(v * 10) / 10]));
    return { pssMb: r(mb), totalPssMb: Math.round(Object.values(mb).reduce((a, b) => a + b, 0) * 10) / 10, cpuPercent: r(cpu),
        totalCpuPercent: Math.round(Object.values(cpu).reduce((a, b) => a + b, 0) * 100) / 100, processes: count, load: load() };
}

/** Starts the compiled standalone daemon on a free loopback port; resolves once a TCP connection is accepted. */
export async function startDaemon(dataDir = join(ROOT, "daemon-data")) {
    const env = appEnv(dataDir);
    delete env.WAYLAND_DISPLAY;
    const started = performance.now();
    const child = Bun.spawn([join(ROOT, "crane/papercrane"), "serve", "--headless", "--port", "0", "--host", "127.0.0.1"], { env, stdout: "pipe", stderr: "pipe" });
    let out = "";
    const drain = async (stream: ReadableStream<Uint8Array>) => { for await (const chunk of stream) out += new TextDecoder().decode(chunk); };
    void drain(child.stdout); void drain(child.stderr);
    let port = 0;
    while (!port) {
        port = Number(out.match(/Listening on http:\/\/127\.0\.0\.1:(\d+)/)?.[1] ?? 0);
        if (!port) await sleep(1);
        if (performance.now() - started > 30_000) throw new Error("no listen line:\n" + out);
    }
    (await Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } })).end();
    const listeningMs = performance.now() - started;
    return { child, port, listeningMs, output: () => out, started };
}

/** Panel script: reports the page-clock time of the first frame after `condition` (a JS expression) holds. */
export const probe = (condition: string, tag = "shown") => `(() => {
    let done = false;
    const check = () => {
        if (done || !(${condition})) return;
        done = true; seen.disconnect();
        requestAnimationFrame(() => requestAnimationFrame(() => window.pbSeen(JSON.stringify({ tag: ${JSON.stringify(tag)}, t: Date.now() }))));
    };
    const seen = new MutationObserver(check);
    const start = () => { seen.observe(document, { subtree: true, childList: true, characterData: true }); check(); };
    if (document.documentElement) start(); else addEventListener("DOMContentLoaded", start);
})()`;

export const PROMPT = `[...document.querySelectorAll(".xterm-rows")].some((r) => /\\$\\s/.test(r.textContent))`;

/** Resolves with the next `tag` a probe reports in any session of this connection. */
export function seen(c: Cdp, tag = "shown", timeoutMs = 120_000): Promise<number> {
    return new Promise((ok, no) => {
        const timer = setTimeout(() => no(new Error(`never saw "${tag}"`)), timeoutMs);
        const hear = (p: { name: string; payload: string }) => {
            const m = JSON.parse(p.payload);
            if (p.name !== "pbSeen" || m.tag !== tag) return;
            clearTimeout(timer); c.off("Runtime.bindingCalled", hear); ok(m.t);
        };
        c.on("Runtime.bindingCalled", hear);
    });
}

/**
 * Clicks a panel's tile on Home. `ms` runs from the click to the first frame in
 * which `condition` holds inside the panel's page; `session` talks to that page.
 */
export async function openPanel(c: Cdp, name: string, condition: string): Promise<{ session: string; ms: number }> {
    let session = "";
    const attached = async (p: { sessionId: string; targetInfo: { type: string } }) => {
        const s = p.sessionId;
        if (p.targetInfo.type === "iframe") {
            session = s;
            await c.send("Runtime.enable", {}, s);
            await c.send("Runtime.addBinding", { name: "pbSeen" }, s);
            await c.send("Page.enable", {}, s);
            await c.send("Page.addScriptToEvaluateOnNewDocument", { source: probe(condition), runImmediately: true }, s);
        }
        await c.send("Runtime.runIfWaitingForDebugger", {}, s);
    };
    c.on("Target.attachedToTarget", attached);
    await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    const shown = seen(c);
    const t0 = await c.eval<number>(`(() => { const b = [...document.querySelectorAll("button")].find((e) => e.textContent.trim() === ${JSON.stringify(name)}); const t = Date.now(); b.click(); return t; })()`);
    const t = await shown;
    c.off("Target.attachedToTarget", attached);
    return { session, ms: t - t0 };
}

export const openTerminal = (c: Cdp) => openPanel(c, "Terminal", PROMPT);
