// Made-up data for the long lists: 1,000 files in Drive and 200 projects (the
// most Blocks keeps) in Blocks, written into the throwaway data folder.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./lib";

const drive = join(ROOT, "data/files/dev.paperboard.drive/files");
const blocks = join(ROOT, "data/files/dev.paperboard.blocks");
mkdirSync(drive, { recursive: true });
mkdirSync(join(blocks, "projects"), { recursive: true });

const words = ["invoice", "holiday", "notes", "budget", "recipe", "sketch", "report", "draft", "photo", "minutes"];
const kinds = ["txt", "md", "csv", "json", "pdf", "zip", "log", "js"];
for (let i = 0; i < 1000; i++) {
    const name = `${words[i % words.length]}-${String(i).padStart(4, "0")}.${kinds[i % kinds.length]}`;
    writeFileSync(join(drive, name), "x".repeat(100 + ((i * 7919) % 4000)));
}

const now = Date.UTC(2026, 11, 1);
const projects = Array.from({ length: 200 }, (_, i) => ({
    id: `p-${String(i).padStart(12, "0")}`,
    name: `${words[i % words.length]} flow ${i + 1}`,
    enabled: i % 3 !== 0,
    createdAt: now - i * 3_600_000,
    editedAt: now - i * 60_000,
    preview: {
        bounds: { x: 0, y: 0, w: 260, h: 130 },
        blocks: [0, 1, 2, 3].map((n) => ({ x: n % 2 ? 16 : 0, y: n * 32, path: "M0 0h180v28h-180z", fill: ["blue", "green", "yellow", "red"][n]! })),
    },
}));
writeFileSync(join(blocks, "projects.json"), JSON.stringify({ version: 1, projects }));
