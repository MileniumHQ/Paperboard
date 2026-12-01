import { describe, expect, test } from "bun:test";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { fetchRegistryJson } from "../src/registryFetch";
import { parseStoreListing, parseStoreManifest } from "../src/storeListing";

// Untrusted registry and listing input is bounded.
describe("untrusted registry and listing input is bounded", () => {
    test("parseStoreManifest refuses paths outside store/, traversal, absolute paths and svg screenshots", () => {
        const bad = [
            { about: "./README.md" },
            { about: "./store/../secret.md" },
            { about: "/etc/passwd.md" },
            { about: "store/about.txt" },
            { screenshots: [{ light: "./store/shot.svg" }] },
            { screenshots: [{ light: "../store/shot.png" }] },
            { screenshots: [{ light: "./store/a.png", dark: "C:/shot.png" }] },
            { screenshots: [{ light: "./store/sub/../../x.png" }] },
        ];
        for (const store of bad) expect(() => parseStoreManifest(store)).toThrow(/store\./);
        expect(parseStoreManifest({ about: "./store/about.md", screenshots: [{ light: "./store/1-light.png", dark: "store/1-dark.webp", alt: "Chat" }] })).toEqual({
            about: "./store/about.md",
            screenshots: [{ light: "./store/1-light.png", dark: "store/1-dark.webp", alt: "Chat" }],
            services: [],
            credits: [],
            requirements: [],
        });
    });

    test("parseStoreListing drops javascript: and protocol-relative URLs", () => {
        const listing = parseStoreListing({
            screenshots: [
                { light: "javascript:alert(1)" },
                { light: "//evil.example/x.png" },
                { light: "https://i.example/a.png", dark: "javascript:alert(2)" },
                { light: "/media/b.png", dark: "//evil.example/d.png" },
                { light: "data:image/svg+xml;base64,PHN2Zz4=" },
            ],
        });
        expect(listing?.screenshots).toEqual([{ light: "https://i.example/a.png" }, { light: "/media/b.png" }]);
    });
});

// A registry that can't be read says what to do, never the fetch's own words.
describe("a registry that can't be read", () => {
    const answering = async (handle: http.RequestListener, run: (url: string) => Promise<void>) => {
        const server = http.createServer(handle);
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        try {
            await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/index.json`);
        } finally {
            server.closeAllConnections();
            await new Promise((resolve) => server.close(resolve));
        }
    };

    test("is said not to be reached when nothing listens, and when the answer is cut off", async () => {
        const said = "Couldn't reach Paperboard's registry. Check the internet connection and try again.";
        let closed = "";
        await answering(() => undefined, async (url) => void (closed = url));
        await expect(fetchRegistryJson(closed)).rejects.toThrow(said);
        const cutOff: http.RequestListener = (_req, res) => {
            res.writeHead(200, { "content-length": "1000" });
            res.write('{"panels":', () => res.destroy());
        };
        await answering(cutOff, async (url) => expect(fetchRegistryJson(url)).rejects.toThrow(said));
    });

    test("is said not to have answered in time, before an answer and midway", async () => {
        const said = "Paperboard's registry didn't answer in time.";
        await answering(() => undefined, async (url) => expect(fetchRegistryJson(url, 100)).rejects.toThrow(said));
        await answering((_req, res) => void res.write("{"), async (url) => expect(fetchRegistryJson(url, 100)).rejects.toThrow(said));
    });

    test("names a network's sign-in page, and a refusal keeps its status", async () => {
        await answering((_req, res) => void res.end("<html>Sign in</html>"), async (url) => expect(fetchRegistryJson(url)).rejects.toThrow("sign-in page"));
        await answering((_req, res) => void res.writeHead(404).end(), async (url) => expect(fetchRegistryJson(url)).rejects.toMatchObject({ status: 404 }));
    });
});
