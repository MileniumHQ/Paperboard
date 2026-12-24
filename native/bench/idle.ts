// Idle memory (PSS) and CPU: wait 60 s, sample, then count CPU over the next 60 s.
//   idle.ts app       the desktop app on Home, then with a Terminal tab open
//   idle.ts daemon    the standalone daemon with its panel services
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { homeListed, launch, load, openTerminal, ROOT, sample, shell, sleep, startDaemon, stop } from "./lib";

const what = process.argv[2] ?? "app";
const rounds = Number(process.argv[3] ?? 3);
for (let i = 1; i <= rounds; i++) {
    console.log(what, "round", i, "load", load());
    if (what === "daemon") {
        const d = await startDaemon();
        await sleep(60_000);
        console.log(JSON.stringify({ state: "daemon", ...(await sample([d.child.pid], join(ROOT, "daemon-data"))) }));
        await stop(d.child.pid, join(ROOT, "daemon-data"));
        continue;
    }
    const tabs = join(ROOT, "data/files/dev.paperboard.terminal/tabs.json");
    if (existsSync(tabs)) unlinkSync(tabs);
    const app = launch();
    const c = await shell();
    await homeListed(c);
    await sleep(60_000);
    console.log(JSON.stringify({ state: "home", ...(await sample([app.pid])) }));
    await openTerminal(c);
    await sleep(60_000);
    console.log(JSON.stringify({ state: "terminal", ...(await sample([app.pid])) }));
    c.close();
    await stop(app.pid);
}
