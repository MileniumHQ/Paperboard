// Terminal: click Home tile -> first prompt; "New Tab" -> prompt; cat of a text
// file, Enter -> last line on screen.   terminal.ts [runs] [prompts|cat] [MiB, 50]
import { closeSync, openSync, unlinkSync, existsSync, writeSync } from "node:fs";
import { join } from "node:path";
import { homeListed, launch, load, openTerminal, probe, PROMPT, ROOT, seen, shell, sleep, stats, stop } from "./lib";
import type { Cdp } from "./cdp";

const RUNS = Number(process.argv[2] ?? 12);
const only = process.argv[3]; // "cat": skip the two prompt timings
const MB = Number(process.argv[4] ?? 50);
const tabs = join(ROOT, "data/files/dev.paperboard.terminal/tabs.json");
const big = join(ROOT, `files/big-${MB}.txt`);
if (!existsSync(big)) {
    // MB MiB of 80-column lines, ending in a marker no typed command contains
    const words = "the quick brown fox jumps over a lazy dog while paper boards stack up in the attic".split(" ");
    const fd = openSync(big, "w");
    let size = 0, seed = 1, block = "";
    while (size < MB * 1024 * 1024) {
        let line = "";
        while (line.length < 79) line += words[(seed = (seed * 48271) % 2147483647) % words.length] + " ";
        block += line.slice(0, 79) + "\n";
        size += 80;
        if (block.length > 1 << 20) { writeSync(fd, block); block = ""; }
    }
    writeSync(fd, block + "THE-END-OF-THE-BIG-FILE\n");
    closeSync(fd);
}

async function start() {
    if (existsSync(tabs)) unlinkSync(tabs);
    const app = launch();
    const c = await shell();
    await homeListed(c);
    await sleep(2000);
    return { app, c };
}

const first: number[] = [];
console.log("load before", load());
for (let i = -1; only !== "cat" && i < RUNS; i++) {
    const { app, c } = await start();
    const t = await openTerminal(c);
    if (i >= 0) first.push(t.ms);
    console.log("first open", i + 1, t.ms, load());
    c.close();
    await stop(app.pid);
}
if (first.length) console.log(JSON.stringify({ firstOpenMs: stats(first), load: load() }));

const { app, c } = await start();
const { session } = await openTerminal(c);
const evaluate = <T = unknown>(e: string) => c.eval<T>(e, session);
// xterm ignores typed text while a key is still down, so every Enter is released
const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
const enter = async () => {
    const down = c.send("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...key }, session);
    const up = c.send("Input.dispatchKeyEvent", { type: "keyUp", ...key }, session);
    await Promise.all([down, up]);
};
const click = (label: string) => evaluate<number>(`(() => { const b = document.querySelector('button[aria-label="${label}"]'); const t = Date.now(); b.click(); return t; })()`);
const visibleRows = `[...document.querySelectorAll(".xterm-rows")].filter((r) => r.getBoundingClientRect().width > 0 && getComputedStyle(r).visibility !== "hidden")`;

const newTab: number[] = [];
await sleep(1000);
for (let i = -1; only !== "cat" && i < RUNS; i++) {
    const tag = `tab${i + 1}`;
    await evaluate(`window.pbOld = new Set(document.querySelectorAll(".xterm-rows"))`);
    const shown = seen(c, tag, 20_000);
    await evaluate(probe(`[...document.querySelectorAll(".xterm-rows")].some((r) => !window.pbOld.has(r) && /\\$\\s/.test(r.textContent))`, tag));
    const t0 = await click("New Tab");
    const ms = (await shown) - t0;
    if (i >= 0) newTab.push(ms);
    console.log("new tab", i + 1, ms, load());
    await sleep(500);
    await click("Close");
    await sleep(800);
}
if (newTab.length) console.log(JSON.stringify({ newTabMs: stats(newTab), tabsOpen: await evaluate(`document.querySelectorAll(".xterm-rows").length`), load: load() }));

async function run(c: Cdp, command: string) {
    await evaluate(`${visibleRows}[0].closest(".xterm").querySelector("textarea").focus()`);
    await c.send("Input.insertText", { text: command }, session);
    await sleep(300);
}

const dump = async (why: string) => console.log(why, JSON.stringify((await evaluate<string>(`${visibleRows}.map((r) => r.innerText).join("\\n")`)).slice(-600)));
// a run whose last line never reaches the screen is counted, not timed: the output was cut
if (only === "prompts") { c.close(); await stop(app.pid); process.exit(0); }
const cat: number[] = [];
let cut = 0;
for (let i = -1; i < RUNS; i++) {
    const tag = `cat${i + 1}`;
    await run(c, "clear");
    await enter();
    await sleep(1000);
    await run(c, `cat ${big}`);
    const shown = seen(c, tag, 20_000);
    await evaluate(probe(`${visibleRows}.some((r) => r.textContent.includes("THE-END-OF-THE-BIG-FILE"))`, tag));
    const t0 = Date.now();
    await enter();
    const t = await shown.catch(async () => { await dump(`run ${i + 1}: no end marker`); return null; });
    if (i >= 0) {
        if (t === null) cut++;
        else cat.push(t - t0);
    }
    console.log("cat", i + 1, t === null ? "CUT" : t - t0, load());
    await sleep(1500);
}
console.log(JSON.stringify({ fileMiB: MB, runs: RUNS, cut, catMs: stats(cat), medianMBps: Math.round((MB * 1.048576) / (stats(cat).median / 1000) * 10) / 10, load: load() }));
await c.screenshot(join(ROOT, "terminal.png"), session).catch(async () => c.screenshot(join(ROOT, "terminal.png")));
c.close();
await stop(app.pid);
process.exit(0);
