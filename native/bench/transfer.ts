// Drive transfer of one 1 GiB file on this computer (no second daemon, see the doc).
//   upload    the Drive panel's own Upload: the file is given to its file input,
//             the page sends 4 MiB pieces to the panel service; timed until the
//             finished file has its name on disk
//   download  GET /panel-files from the standalone daemon, saved to disk (the
//             route Paperboard's "save to this computer" reads)
import { createHash } from "node:crypto";
import { closeSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, renameSync, statSync, unlinkSync, readFileSync, writeSync } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { randomFillSync } from "node:crypto";
import { homeListed, launch, load, openPanel, ROOT, shell, sleep, startDaemon, stats, stop } from "./lib";

const RUNS = Number(process.argv[2] ?? 10);
const SIZE = 1024 ** 3;
const source = join(ROOT, "files/1g.bin");
if (!existsSync(source) || statSync(source).size !== SIZE) {
    const fd = openSync(source, "w");
    const chunk = Buffer.alloc(8 * 1024 * 1024);
    for (let n = 0; n < SIZE; n += chunk.length) writeSync(fd, randomFillSync(chunk));
    closeSync(fd);
}
const hash = async (file: string) => {
    const h = createHash("sha256");
    await pipeline(createReadStream(file), h);
    return h.digest("hex");
};
const want = await hash(source);
const mbps = (ms: number) => Math.round(SIZE / 1e6 / (ms / 1000));

// upload into an empty drive; the long-list files are set aside meanwhile
const drive = join(ROOT, "data/files/dev.paperboard.drive/files");
const aside = `${drive}.aside`;
if (existsSync(drive)) renameSync(drive, aside);
mkdirSync(drive, { recursive: true });
const landed = join(drive, "1g.bin");
const upload: number[] = [];
console.log("upload load before", load());
try {
    const app = launch();
    const c = await shell();
    await homeListed(c);
    await sleep(1500);
    const { session } = await openPanel(c, "Drive", `document.querySelector('input[type="file"]')`);
    await sleep(3000);
    await c.send("DOM.enable", {}, session);
    for (let i = -1; i < RUNS; i++) {
        const { root } = await c.send("DOM.getDocument", {}, session);
        const { nodeIds } = await c.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: 'input[type="file"]' }, session);
        const t0 = performance.now();
        await c.send("DOM.setFileInputFiles", { nodeId: nodeIds[0], files: [source] }, session);
        while (!existsSync(landed)) {
            await sleep(5);
            if (performance.now() - t0 > 600_000) throw new Error("the upload never landed");
        }
        const ms = performance.now() - t0;
        if (i < 0 && (await hash(landed)) !== want) throw new Error("the uploaded file differs from the source");
        if (statSync(landed).size !== SIZE) throw new Error("the uploaded file is short");
        if (i >= 0) upload.push(ms);
        console.log("upload", i + 1, Math.round(ms), "ms", mbps(ms), "MB/s", load());
        unlinkSync(landed);
        await sleep(3000);
    }
    c.close();
    await stop(app.pid);
} finally {
    renameSync(drive, `${drive}.uploaded`);
    if (existsSync(aside)) renameSync(aside, drive);
}
console.log(JSON.stringify({ uploadMs: stats(upload), medianMBps: mbps(stats(upload).median), load: load() }));

const dir = join(ROOT, "daemon-data");
const served = join(dir, "files/dev.paperboard.drive/files");
mkdirSync(served, { recursive: true });
if (!existsSync(join(served, "1g.bin"))) await pipeline(createReadStream(source), createWriteStream(join(served, "1g.bin")));
const d = await startDaemon(dir);
const { port, token } = JSON.parse(readFileSync(join(dir, "local/crane.json"), "utf8")) as { port: number; token: string };
const saved = join(ROOT, "files/saved.bin");
const download: number[] = [];
console.log("download load before", load());
await sleep(3000);
for (let i = -1; i < RUNS; i++) {
    const t0 = performance.now();
    await new Promise<void>((done, fail) => {
        get({ host: "127.0.0.1", port, path: "/panel-files/dev.paperboard.drive/files/1g.bin", headers: { Authorization: `Bearer ${token}` } }, (res) => {
            if (res.statusCode !== 200) return fail(new Error(`HTTP ${res.statusCode}`));
            pipeline(res, createWriteStream(saved)).then(done, fail);
        }).on("error", fail);
    });
    const ms = performance.now() - t0;
    if (i < 0 && (await hash(saved)) !== want) throw new Error("the downloaded file differs from the source");
    if (i >= 0) download.push(ms);
    console.log("download", i + 1, Math.round(ms), "ms", mbps(ms), "MB/s", load());
    unlinkSync(saved);
    await sleep(1000);
}
console.log(JSON.stringify({ downloadMs: stats(download), medianMBps: mbps(stats(download).median), load: load() }));
unlinkSync(join(served, "1g.bin"));
unlinkSync(source);
await stop(d.child.pid, dir);
process.exit(0);
