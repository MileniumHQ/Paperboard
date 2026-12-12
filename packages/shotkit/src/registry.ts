// The stage's registry: the Panel Library lists the repository's panels as
// Origami lists their releases, from their own manifests and store/ files.
// Each listing carries its about text and every language's words, and its
// screenshots are served from here, so a panel's page shows what the store
// would show, in the stage's language.
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";

export interface StageRegistry {
    url: string;
    close(): Promise<void>;
}

type Words = Record<string, any>;

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

/** a store block (or one language of it) as Origami publishes it: about as text, screenshots as the registry's URLs */
function published(words: Words, dir: string, media: (file: string) => string): Words {
    const { about, screenshots, languages, ...rest } = words;
    return {
        ...rest,
        ...(about ? { about: fs.readFileSync(path.join(dir, about), "utf8") } : {}),
        ...(screenshots
            ? {
                  screenshots: (screenshots as Words[]).map((shot) => ({
                      light: media(shot.light),
                      ...(shot.dark ? { dark: media(shot.dark) } : {}),
                      ...(shot.alt ? { alt: shot.alt } : {}),
                  })),
              }
            : {}),
        ...(languages ? { languages: Object.fromEntries(Object.entries(languages as Record<string, Words>).map(([language, translation]) => [language, published(translation, dir, media)])) } : {}),
    };
}

function manifestOf(dir: string): Words {
    return JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")) as Words;
}

/** the registry's index of `panelDirs`, as Origami writes it: each panel's record by its id */
function indexOf(panelDirs: string[], origin: string): Record<string, unknown> {
    return Object.fromEntries(panelDirs.map((dir) => {
        const manifest = manifestOf(dir);
        const media = (file: string) => `${origin}/media/${manifest.id}/${path.posix.normalize(file)}`;
        return [manifest.id, {
            id: manifest.id,
            name: manifest.name,
            version: manifest.version,
            description: manifest.description,
            publisher: manifest.publisher,
            ...(manifest.store ? { store: published(manifest.store, dir, media) } : {}),
            // the name and description in other languages, as Origami keeps the manifest
            ...(manifest.languages ? { manifest: { languages: manifest.languages } } : {}),
        }];
    }));
}

export async function startRegistry(panelDirs: string[]): Promise<StageRegistry> {
    const dirs = new Map(panelDirs.map((dir) => [manifestOf(dir).id as string, dir]));
    let index = "";
    const server = http.createServer((req, res) => {
        // the shell reads it from another origin, which Origami allows too
        const headers = { "Access-Control-Allow-Origin": "*" };
        if (req.method === "GET" && req.url === "/panels/index.json") {
            res.writeHead(200, { ...headers, "Content-Type": "application/json" }).end(index);
            return;
        }
        const media = req.method === "GET" ? /^\/media\/([^/]+)\/(store\/[A-Za-z0-9._/-]+)$/.exec(req.url ?? "") : null;
        const dir = media ? dirs.get(media[1]!) : undefined;
        const type = media ? IMAGE_TYPES[path.extname(media[2]!)] : undefined;
        if (media && dir && type && !media[2]!.split("/").includes("..")) {
            res.writeHead(200, { ...headers, "Content-Type": type }).end(fs.readFileSync(path.join(dir, media[2]!)));
            return;
        }
        res.writeHead(404, { ...headers, "Content-Type": "text/plain" }).end("The stage's registry lists panels and their screenshots only");
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    index = JSON.stringify(indexOf(panelDirs, url));
    return {
        url,
        close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
    };
}
