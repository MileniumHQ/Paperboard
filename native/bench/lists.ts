// Long lists: click the panel's tile -> list on screen, then frame intervals while
// scrolling it top to bottom at 40 px per frame (2,400 px/s at 60 Hz).
// Needs gen.ts first.
import { homeListed, launch, load, openPanel, CDP_PORT, shell, sleep, stats, stop } from "./lib";
import { Cdp } from "./cdp";

const RUNS = Number(process.argv[2] ?? 10);
const LISTS = [
    { panel: "Drive", shown: `document.body?.textContent.includes("sketch-0995.json")` },
    { panel: "Blocks", shown: `document.body?.textContent.includes("minutes flow 200")` },
];

const SCROLL = `new Promise((done) => {
    const scroller = [...document.querySelectorAll("*")].filter((e) => e.scrollHeight > e.clientHeight + 50 && /(auto|scroll)/.test(getComputedStyle(e).overflowY))
        .sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
    const frames = []; let last = 0;
    const step = (now) => {
        if (last) frames.push(now - last);
        last = now;
        if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1) return done({ frames, height: scroller.scrollHeight });
        scroller.scrollTop += 40;
        requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
})`;

let gpu = "";
for (const { panel, shown } of LISTS) {
    const open: number[] = [], median: number[] = [], p95: number[] = [], worst: number[] = [], fps: number[] = [];
    let slow = 0, total = 0, height = 0;
    console.log(panel, "load before", load());
    for (let i = -1; i < RUNS; i++) {
        const app = launch();
        const c = await shell();
        await homeListed(c);
        await sleep(1500);
        if (!gpu) {
            const version = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json()) as { webSocketDebuggerUrl: string };
            const browser = await Cdp.connect(version.webSocketDebuggerUrl);
            const info = await browser.send("SystemInfo.getInfo");
            gpu = JSON.stringify({ renderer: info.gpu.auxAttributes?.glRenderer, compositing: info.gpu.featureStatus?.gpu_compositing, raster: info.gpu.featureStatus?.rasterization });
            browser.close();
            console.log("gpu", gpu);
        }
        const { session, ms } = await openPanel(c, panel, shown);
        await sleep(2000);
        const r = await c.eval<{ frames: number[]; height: number }>(SCROLL, session);
        const sorted = [...r.frames].sort((a, b) => a - b);
        const at = (q: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! * 10) / 10;
        const mean = r.frames.reduce((a, b) => a + b, 0) / r.frames.length;
        console.log(panel, i + 1, { openMs: ms, frames: r.frames.length, median: at(0.5), p95: at(0.95), max: at(1), fps: Math.round(10_000 / mean) / 10, load: load() });
        if (i >= 0) {
            open.push(ms); median.push(at(0.5)); p95.push(at(0.95)); worst.push(at(1)); fps.push(1000 / mean);
            slow += r.frames.filter((f) => f > 25).length; total += r.frames.length; height = r.height;
        }
        c.close();
        await stop(app.pid);
    }
    console.log(panel, JSON.stringify({ clickToListMs: stats(open), frameMedianMs: stats(median), frameP95Ms: stats(p95), frameMaxMs: stats(worst), fps: stats(fps), framesOver25ms: slow, frames: total, scrollHeightPx: height, load: load() }));
}
process.exit(0);
