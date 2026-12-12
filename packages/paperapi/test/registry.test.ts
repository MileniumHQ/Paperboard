import { describe, expect, test } from "bun:test";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { fetchRegistryJson } from "../src/registryFetch";
import { parseStoreListing, parseStoreManifest, storeListingIn } from "../src/storeListing";
import { panelIn, validatePanelLanguages } from "../src/panelLanguages";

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
            languages: {},
        });
    });

    test("a translated listing has as many screenshots and rows as English, in a language Paperboard has", () => {
        const english = { about: "./store/about.md", screenshots: [{ light: "./store/1-light.png", alt: "Chat" }], credits: [{ name: "Blockly", detail: "The editor" }] };
        const french = { about: "./store/fr-CA/about.md", screenshots: [{ light: "./store/fr-CA/1-light.png", alt: "Discussion" }] };
        expect(parseStoreManifest({ ...english, languages: { "fr-CA": french } })?.languages).toEqual({ "fr-CA": french });
        expect(() => parseStoreManifest({ ...english, languages: { "fr-CA": { description: "Discutez" } } })).toThrow("store.languages.fr-CA.description");
        expect(() => parseStoreManifest({ ...english, languages: { de: french } })).toThrow("es-419 or fr-CA");
        expect(() => parseStoreManifest({ ...english, languages: { en: french } })).toThrow("es-419 or fr-CA");
        expect(() => parseStoreManifest({ ...english, languages: { "fr-CA": { screenshots: [] } } })).toThrow("store.languages.fr-CA.screenshots has 0 entries; store.screenshots has 1");
        expect(() => parseStoreManifest({ ...english, languages: { "fr-CA": { credits: [] } } })).toThrow("store.languages.fr-CA.credits has 0 rows");
        expect(() => parseStoreManifest({ screenshots: [], languages: { "fr-CA": { about: "./store/fr-CA/about.md" } } })).toThrow("an about the listing doesn't have");
    });

    test("a listing shows in the language Paperboard shows, and in English where it isn't translated", () => {
        const listing = parseStoreListing({
            about: "Chat with friends",
            screenshots: [{ light: "/media/1-light.png", alt: "Chat" }],
            credits: [{ name: "Blockly", detail: "The editor" }],
            languages: { "fr-CA": { about: "Discutez entre amis", screenshots: [{ light: "/media/fr-CA-1-light.png", alt: "Discussion" }] }, de: { about: "Plaudern" } },
        })!;
        expect(Object.keys(listing.languages!)).toEqual(["fr-CA"]);
        const french = storeListingIn(listing, "fr-CA");
        expect(french).toEqual({
            about: "Discutez entre amis",
            screenshots: [{ light: "/media/fr-CA-1-light.png", alt: "Discussion" }],
            services: [],
            credits: [{ name: "Blockly", detail: "The editor" }],
            requirements: [],
        });
        expect(storeListingIn(listing, "es-419").about).toBe("Chat with friends");
        expect(storeListingIn(listing, "en").languages).toBeUndefined();
    });

    test("a panel shows its name, description and widgets in the language Paperboard shows, and English where it isn't translated", () => {
        const widgets = [{ id: "status", name: "Server status", description: "Is it up", sizes: ["2x1"], options: [{ id: "server", label: "Server" }] }];
        const languages = validatePanelLanguages({
            "fr-CA": { name: "Serveur de jeu", widgets: { status: { name: "État du serveur", options: { server: "Serveur" } } } },
            "es-419": { description: "Tus servidores" },
        }, widgets);
        const panel = { id: "dev.example.gs", name: "Game Server", description: "Your servers", widgets };
        expect(panelIn(panel, languages, "fr-CA")).toEqual({
            id: "dev.example.gs",
            name: "Serveur de jeu",
            description: "Your servers",
            widgets: [{ id: "status", name: "État du serveur", description: "Is it up", sizes: ["2x1"], options: [{ id: "server", label: "Serveur" }] }],
        });
        expect(panelIn(panel, languages, "es-419")).toEqual({ ...panel, description: "Tus servidores" });
        expect(panelIn(panel, languages, "en")).toBe(panel);
        expect(panelIn(panel, undefined, "fr-CA")).toBe(panel);
    });

    test("a panel's translation names only languages, widgets and options it has", () => {
        const widgets = [{ id: "status", name: "Status", sizes: ["2x1"] }];
        expect(() => validatePanelLanguages({ de: { name: "Spielserver" } }, widgets)).toThrow("languages.de");
        expect(() => validatePanelLanguages({ "fr-CA": { widgets: { players: { name: "Joueurs" } } } }, widgets)).toThrow('no widget "players"');
        expect(() => validatePanelLanguages({ "fr-CA": { widgets: { status: { options: { server: "Serveur" } } } } }, widgets)).toThrow('no option "server"');
        expect(() => validatePanelLanguages({ "fr-CA": { widgets: { status: { description: "État" } } } }, widgets)).toThrow("description the widget doesn't have");
        expect(() => validatePanelLanguages({ "fr-CA": { name: " " } }, widgets)).toThrow("name must be 1-128");
        expect(validatePanelLanguages(undefined, widgets)).toEqual({});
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
