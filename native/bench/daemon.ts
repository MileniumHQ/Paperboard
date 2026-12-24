// Standalone daemon (compiled Bun binary): spawn -> first accepted TCP connection,
// with the 5 panels installed and with none.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { load, ROOT, sleep, startDaemon, stats, stop } from "./lib";

const RUNS = Number(process.argv[2] ?? 15);
const empty = join(ROOT, "daemon-empty");
mkdirSync(empty, { recursive: true });
for (const [label, dir] of [["5 panels", join(ROOT, "daemon-data")], ["no panels", empty]] as const) {
    const times: number[] = [];
    console.log(label, "load before", load());
    for (let i = -1; i < RUNS; i++) {
        const d = await startDaemon(dir);
        if (i >= 0) times.push(d.listeningMs);
        // let the services finish starting so stopping them is clean
        await sleep(1500);
        await stop(d.child.pid, dir);
    }
    console.log(label, JSON.stringify({ listeningMs: stats(times), runs: times.map(Math.round), load: load() }));
}
rmSync(empty, { recursive: true, force: true });
