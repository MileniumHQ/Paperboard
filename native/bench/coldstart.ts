// Cold start: launch -> window mapped (KWin's windowAdded) and -> Home lists the 5 panels.
import { homeListed, launch, load, mappedAt, shell, sleep, stats, stop } from "./lib";

const RUNS = Number(process.argv[2] ?? 12);
const mapped: number[] = [], home: number[] = [];
let late = 0;
console.log("load before", load());
for (let i = -1; i < RUNS; i++) {
    const app = launch();
    const c = await shell();
    const seen = await homeListed(c);
    while (mappedAt(app.pid) === null) await sleep(10);
    const m = mappedAt(app.pid)! - app.started, h = seen.t - app.started;
    console.log(i < 0 ? "warmup" : `run ${i + 1}`, { mapped: m, home: h, already: seen.already, load: load() });
    if (i >= 0) { mapped.push(m); home.push(h); late += Number(seen.already); }
    await sleep(1000);
    c.close();
    await stop(app.pid);
    await sleep(1000);
}
console.log(JSON.stringify({ mappedMs: stats(mapped), homeMs: stats(home), lateAttach: late, load: load() }));
