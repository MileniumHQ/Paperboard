// Stops whatever a crashed or interrupted bench run left behind: only processes
// carrying this run's data folders.
import { join } from "node:path";
import { processes, ROOT, stop } from "./lib";

for (const dir of ["data", "daemon-data"]) {
    const found = processes([], join(ROOT, dir));
    console.log(dir, found.map((p) => `${p.pid} ${p.role}`).join(", ") || "nothing running");
    const main = found.find((p) => p.role === "app:main+daemon" || p.role === "daemon") ?? found[0];
    if (main) await stop(main.pid, join(ROOT, dir));
}
