#!/usr/bin/env bun
// Serves the panels as Paperboard's registry does, signed with a key of its own, to try the library and
// updates with. It has the ones that are built: `bun tools/registry.ts [debug|release] [version]`.
import { serve } from "bun";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { nativePanels, packPanel, panelRecord } from "../../scripts/publish/nativePanels";
import { signRecord } from "../../services/origami/scripts/lib/kv";

const [build = "debug", version] = process.argv.slice(2);
const root = join(import.meta.dir, "..");
const systems = { linux: "linux", darwin: "macos", win32: "windows" } as Record<string, string>;
const system = `${systems[process.platform]}-${process.arch}`;
await mkdir(join(root, "target"), { recursive: true });
const work = await mkdtemp(join(root, "target/registry-"));
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const files = new Map<string, Blob | Uint8Array>();
const [panels, packages]: Record<string, unknown>[] = [{}, {}];

const server = serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
        const file = files.get(decodeURIComponent(new URL(request.url).pathname));
        return file ? new Response(file as BodyInit) : new Response("nothing", { status: 404 });
    },
});
const address = `http://127.0.0.1:${server.port}`;

/** The page of one, with its pictures served from here. v0.5's folders have those. */
async function listing(folder: string, store: any, id: string): Promise<any> {
    const at = (path: string) => {
        const name = `/panel/${id}/${path.replace(/^\.\//, "")}`;
        files.set(name, Bun.file(join(folder, path)));
        return address + name;
    };
    const own = { ...store };
    if (store.about) own.about = await Bun.file(join(folder, store.about)).text();
    if (store.screenshots) own.screenshots = store.screenshots.map((shot: any) => ({ ...shot, light: at(shot.light), dark: shot.dark && at(shot.dark) }));
    if (store.languages) own.languages = Object.fromEntries(await Promise.all(Object.entries(store.languages).map(async ([lang, more]) => [lang, await listing(folder, more, id)])));
    return own;
}

for (const own of nativePanels()) {
    const { dir: source, manifest } = own;
    if (version) manifest.version = version;
    const file = join(work, `${manifest.id}.tar.gz`);
    packPanel(own, join(process.env.CARGO_TARGET_DIR ?? join(root, "target"), build), process.platform === "win32", work, file);

    const archive = Bun.file(file);
    const sha256 = createHash("sha256").update(await archive.bytes()).digest("hex");
    const url = `${address}/files/${manifest.id}.tar.gz`;
    const record = panelRecord(manifest.id, manifest.version, { [system]: { url, sha256, size: archive.size } });
    packages[manifest.id] = signRecord(record, privateKey, publicKey.export({ format: "pem", type: "spki" }).toString());
    files.set(`/files/${manifest.id}.tar.gz`, archive);
    files.set(`/panel/${manifest.id}/icon`, Bun.file(join(source, manifest.icon)));
    files.set(`/package/${manifest.id}.json`, Buffer.from(JSON.stringify(packages[manifest.id])));

    const older = join(root, "../panels", manifest.id);
    const { store } = await Bun.file(join(older, "manifest.json")).json();
    panels[manifest.id] = {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        iconUrl: `${address}/panel/${manifest.id}/icon`,
        updatedAt: new Date().toISOString(),
        store: await listing(older, store, manifest.id),
    };
}
files.set("/panels/index.json", Buffer.from(JSON.stringify(panels)));
files.set("/package/index.json", Buffer.from(JSON.stringify(packages)));

const key = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
console.log(`Put this in <Paperboard's folder>/local/endpoints.json: {"paperboard":{"registry":"${address}"}}`);
console.log(`And start Papercrane with PAPERBOARD_RELEASE_PUBLIC_KEY=${key}`);
process.on("SIGINT", () => rm(work, { recursive: true }).then(() => process.exit()));
process.on("SIGTERM", () => rm(work, { recursive: true }).then(() => process.exit()));
