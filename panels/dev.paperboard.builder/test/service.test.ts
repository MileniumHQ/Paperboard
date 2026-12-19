// Run the bundled service through Paperboard's registry, including its own
// private calls. Only the test daemon's loopback socket is used.
import "testkit/setup";
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startCrane, type CraneProcess } from "testkit/crane";
import { dataDir } from "testkit/fs";
import { installPanelFiles, serviceCall, stateRead } from "testkit/panels";
import type { Rpc } from "testkit/rpc";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";
import { IMAGE_BYTES, IMAGE_PIECE_BYTES, MAX_RADIUS, PANEL_ID, type PageDocument, type PageStyle, type SiteDocument } from "../src/lib/contract";
import { createDocument, createNode, createPage } from "../src/lib/document";

setDefaultTimeout(TEST_TIMEOUT_MS);
const dir = dataDir();
let daemon: CraneProcess;
let rpc: Rpc;
async function start() {
    daemon = await startCrane({ dataDir: dir });
    rpc = await daemon.rpc();
    await waitFor("Builder to start", async () => !(await rpc.call("blocks:call", stateRead(PANEL_ID))).error);
}
async function stop() {
    await rpc?.close();
    await daemon?.stop();
}
beforeAll(async () => {
    const service = `import ${JSON.stringify(join(import.meta.dir, "../src/service.ts"))};`;
    await installPanelFiles(dir, { id: PANEL_ID, service });
    await start();
});
afterAll(stop);

async function call(method: string, input: unknown) {
    return (await rpc.ok("blocks:call", serviceCall(PANEL_ID, method, input))).result;
}
async function block(entry: string, inputs = {}, choices?: string | true) {
    return (await rpc.ok("blocks:call", { panelId: PANEL_ID, entry, request: { inputs, choices } })).result;
}
const live = (key: string) => block("value.panel-state-key", { field: "values", key });
/** the site's document, and the save it is at */
const loadAt = (site: string): Promise<{ document: SiteDocument; edited: number }> => call("loadSite", { site });
const load = async (site: string) => (await loadAt(site)).document;
/** Saves `document` as `site`, made from the site as it is now; a broken one is refused. */
async function saveSite(site: string, document: unknown, renamed?: { page: string; from: string; to: string }[]) {
    const { edited } = await loadAt(site);
    return call("saveSite", { site, document, base: edited, ...(renamed ? { renamed } : {}) });
}
const sites = async () => (await rpc.ok("blocks:call", stateRead(PANEL_ID))).result.sites as { id: string; name: string; edited: number; error?: string }[];

/** Makes a site; its id and its one page's. */
async function create(name: string) {
    const { id: site } = await call("createSite", { name });
    const [page] = (await load(site)).pages;
    return { site, page: page.id };
}

/** `site` with page `page` holding `document`. */
const withPage = (site: SiteDocument, page: string, document: PageDocument): SiteDocument => ({
    ...site,
    pages: site.pages.map((p) => (p.id === page ? { ...p, ...document } : p)),
});

/** Saves `document` as page `page` of `site`, over the site as it is now; renames are the page's. */
async function savePage(site: string, page: string, document: PageDocument, renamed?: { from: string; to: string }[]) {
    return saveSite(site, withPage(await load(site), page, document), renamed?.map((rename) => ({ page, ...rename })));
}

test("keeps the first of saves made from one save and refuses the rest, rejects broken trees and keeps the last good site", async () => {
    const { site, page } = await create("Site");
    const { document: base, edited } = await loadAt(site);
    // twelve windows each change the site as they read it: the first to land wins, and the others are told it changed
    const documents = Array.from({ length: 12 }, () => withPage(base, page, { ...createDocument(), values: [{ name: crypto.randomUUID(), type: "text" as const }] }));
    const outcomes = await Promise.allSettled(documents.map((document) => call("saveSite", { site, document, base: edited })));
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    for (const outcome of outcomes.slice(1)) expect(outcome.status === "rejected" && String(outcome.reason)).toContain("changed in another window");
    const document = documents[0];
    const now = await loadAt(site);
    expect(now.document).toEqual(document);
    expect(now.edited).toBe((outcomes[0] as PromiseFulfilledResult<number>).value);
    expect(now.edited).toBeGreaterThan(edited);
    const [root] = document.pages;
    for (const child of [
        { ...createNode("text"), type: "unknown" },
        { ...createNode("text"), children: [] },
        { ...createNode("text"), event: "untrusted" },
        { ...createNode("text"), id: root.root.id },
        { ...createNode("text"), props: { text: [{ value: "Undeclared" }] } },
        { ...createNode("stack"), props: { direction: "diagonal" }, children: [createNode("button")] },
    ]) {
        const broken = withPage(document, page, { ...root, root: { ...root.root, children: [child] } });
        await expect(saveSite(site, broken)).rejects.toThrow();
    }
    // a site keeps a page, each page has a name, and no two pages share an id
    for (const pages of [[], [{ ...root, name: " " }], [root, { ...createPage("Other"), id: root.id }]]) {
        await expect(saveSite(site, { ...document, pages })).rejects.toThrow();
    }
    expect(await load(site)).toEqual(document);
    await call("deleteSite", { site });
});

test("saves a site's own colors and fonts and refuses ones Builder can't draw", async () => {
    const { site } = await create("Styled");
    const plain = await load(site);
    const style: PageStyle = {
        ...plain.style,
        accent: "#2da44e",
        surfaces: { page: "#0d1117", cards: "#161b22" },
        headingFont: "Mona Sans",
        bodyFont: "Hubot Sans",
        headingSpacing: "tight",
        radius: 6,
        density: "compact",
        shadows: "flat",
    };
    await saveSite(site, { ...plain, style });
    expect((await load(site)).style).toEqual(style);
    for (const broken of [
        { accent: "red" },
        { accent: "#2DA44E" },
        { surfaces: { cards: "#161b22" } },
        { headingFont: "Comic Sans MS" },
        { radius: MAX_RADIUS + 1 },
        { radius: 2.5 },
        { shadows: "huge" },
    ]) {
        await expect(saveSite(site, { ...plain, style: { ...style, ...broken } })).rejects.toThrow();
    }
    expect((await load(site)).style).toEqual(style);
    await call("deleteSite", { site });
});

test("sites are listed newest edit first, renamed, copied under new page ids, and deleted", async () => {
    const first = await create("First");
    const second = await create("Second");
    await expect(call("createSite", { name: "  " })).rejects.toThrow("Enter a site name.");
    await expect(call("renameSite", { site: first.site, name: "x".repeat(81) })).rejects.toThrow();
    await call("renameSite", { site: first.site, name: " Portfolio " });
    expect((await sites()).map(({ id }) => id).slice(0, 2)).toEqual([second.site, first.site]);
    // an edit moves it to the top; a rename or a value Blocks sets doesn't
    await savePage(first.site, first.page, { ...createDocument(), values: [{ name: "Count", type: "number" }] });
    await block("command.set-page-value", { page: first.page, name: "Count", value: 5 });
    expect((await sites()).slice(0, 2).map(({ id, name }) => ({ id, name }))).toEqual([{ id: first.site, name: "Portfolio" }, { id: second.site, name: "Second" }]);
    // a copy has its own pages, each with what Blocks set it to
    const copy = await call("duplicateSite", { site: first.site });
    expect(copy.name).toBe("Copy of Portfolio");
    const [copied] = (await load(copy.id)).pages;
    expect(copied.id).not.toBe(first.page);
    expect(await live(copied.id)).toEqual({ Count: { type: "number", value: 5 } });
    await block("command.set-page-value", { page: copied.id, name: "Count", value: 6 });
    expect(await block("value.page-value", { page: first.page, name: "Count" })).toBe(5);
    // a page of one site can't be saved into another: Blocks names a page by its id alone
    const other = await load(second.site);
    await expect(saveSite(second.site, { ...other, pages: [...other.pages, copied] })).rejects.toThrow();
    // Blocks offers every page, named with its site
    expect(await block("type.page", {}, true)).toEqual(
        expect.arrayContaining([{ label: "Portfolio · Home", value: first.page }, { label: "Copy of Portfolio · Home", value: copied.id }]),
    );
    for (const { site } of [first, second, { site: copy.id }]) await call("deleteSite", { site });
    expect(await live(copied.id)).toBeNull();
    expect(await sites()).toEqual([]);
    expect(existsSync(join(dir, "files", PANEL_ID, `site-${first.site}.json`))).toBe(false);
});

test("only declared button events are offered and fired", async () => {
    const { site, page } = await create("Controls");
    const document = createDocument();
    const event = "Refresh";
    const button = { ...createNode("button"), event };
    document.root.children = [{ ...createNode("card"), children: [button] }];
    await savePage(site, page, document);
    expect(await block("event.button-pressed", { page }, "event")).toEqual([{ label: event, value: event }]);
    const source = `blocks:${PANEL_ID}:event.button-pressed`;
    await rpc.ok("events:subscribe", { events: [source] });
    await expect(call("fireEvent", { page, event: "Other" })).rejects.toThrow("Other");
    await call("fireEvent", { page, event });
    await waitFor("the button press", () => rpc.events(source).length);
    await savePage(site, page, createDocument());
    await expect(call("fireEvent", { page, event })).rejects.toThrow(event);
    expect(rpc.events(source).map((frame) => frame.payload)).toEqual([{ page, event }]);
    await call("deleteSite", { site });
});

test("typed values survive saves and restart, then disappear with their page", async () => {
    const { site, page } = await create("Values");
    const other = createPage("Second");
    await saveSite(site, { ...(await load(site)), pages: [other, ...(await load(site)).pages] });
    const document = createDocument();
    document.values = [{ name: "Count", type: "number" }, { name: "Names", type: "list" }, { name: "Title", type: "text" }];
    const save = () => savePage(site, page, document);
    await save();
    expect(await live(page)).toEqual({});
    expect(await block("command.set-page-value", { page }, "name")).toEqual(document.values.map(({ name }) => ({ label: name, value: name })));
    const set = (name: string, value: unknown) => block("command.set-page-value", { page, name, value });
    await expect(set("Count", "1")).rejects.toThrow("Count");
    await expect(set("Names", [1])).rejects.toThrow("Names");
    await expect(set("Missing", 2)).rejects.toThrow();
    await Promise.all([set("Count", 0), save(), set("Names", ["Ada"]), set("Title", "Hello")]);
    await block("command.clear-page-value", { page, name: "Title" });
    expect(await block("value.page-value", { page, name: "Title" })).toBeNull();
    await stop();
    await start();
    expect(await block("value.list-pages")).toEqual([other.id, page]);
    expect(await block("type.page", {}, true)).toEqual([{ label: "Values · Second", value: other.id }, { label: "Values · Home", value: page }]);
    expect((await load(site)).pages[1]).toEqual({ ...(await load(site)).pages[1], ...document });
    expect(await block("value.page-value", { page, name: "Count" })).toBe(0);
    expect(await live(page)).toEqual({ Count: { type: "number", value: 0 }, Names: { type: "list", value: ["Ada"] } });
    document.values = [{ name: "Count", type: "text" }];
    await save();
    expect(await live(page)).toEqual({});
    await set("Count", "one");
    // the page deleted from its site goes with its values
    const now = await load(site);
    await saveSite(site, { ...now, pages: now.pages.filter((p) => p.id !== page) });
    expect(await live(page)).toBeNull();
    await expect(set("Count", "two")).rejects.toThrow(page);
    await call("deleteSite", { site });
});

test("pictures read back whole by their own names only, and the ones no page shows go at restart", async () => {
    const { site, page } = await create("Gallery");
    const images = join(dir, "files", PANEL_ID, "images");
    mkdirSync(images, { recursive: true });
    const [shown, behind, logo, dropped] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const bytes = Buffer.alloc(IMAGE_PIECE_BYTES + 10, 7);
    writeFileSync(join(images, shown), bytes);
    writeFileSync(join(images, behind), "a section's fill");
    writeFileSync(join(images, logo), "a navbar's logo");
    writeFileSync(join(images, dropped), "old");
    writeFileSync(join(images, "notes.txt"), "not Builder's");
    const unfinished = `${crypto.randomUUID()}.part`;
    writeFileSync(join(images, unfinished), "half a picture");
    const document = createDocument();
    const image = createNode("image");
    const section = createNode("section");
    const navbar = createNode("navbar");
    document.root.children = [
        { ...navbar, props: { ...navbar.props, logo } },
        { ...image, props: { ...image.props, image: shown } },
        { ...section, props: { ...section.props, background: { image: behind } } },
    ];
    await savePage(site, page, document);
    const pieces = [await call("readImage", { name: shown, offset: 0 }), await call("readImage", { name: shown, offset: IMAGE_PIECE_BYTES })];
    expect(pieces.map((piece) => piece.size)).toEqual([bytes.length, bytes.length]);
    expect(Buffer.concat(pieces.map((piece) => Buffer.from(piece.data, "base64")))).toEqual(bytes);
    await expect(call("readImage", { name: `../site-${site}.json`, offset: 0 })).rejects.toThrow();
    const escaping = { ...document, root: { ...document.root, children: [{ ...image, props: { ...image.props, image: "../notes.txt" } }] } };
    await expect(savePage(site, page, escaping)).rejects.toThrow();
    // a fill is one of Builder's own: a color it can read, or a picture of its own
    for (const background of [{ color: "red" }, { image: "../notes.txt" }, { from: "#000000", to: "#ffffff", direction: "up" }]) {
        const filled = { ...document, root: { ...document.root, props: { ...document.root.props, background } } };
        await expect(savePage(site, page, filled as PageDocument)).rejects.toThrow();
    }
    await stop();
    await start();
    expect(existsSync(join(images, shown))).toBe(true);
    expect(existsSync(join(images, behind))).toBe(true);
    expect(existsSync(join(images, logo))).toBe(true);
    expect(existsSync(join(images, dropped))).toBe(false);
    expect(existsSync(join(images, unfinished))).toBe(false);
    expect(existsSync(join(images, "notes.txt"))).toBe(true);
    await call("deleteSite", { site });
});

test("a dropped picture arrives in order, within its limit, and never over another", async () => {
    const images = join(dir, "files", PANEL_ID, "images");
    const name = crypto.randomUUID();
    const put = (offset: number, bytes: Buffer, to = name) => call("putImage", { name: to, offset, data: bytes.toString("base64") });
    const first = Buffer.from("first piece");
    const second = Buffer.from(", then the rest");
    // a piece of a picture that was never started is refused in words, not with the disk's error
    await expect(put(first.length, second)).rejects.toThrow("Builder has no image by that name.");
    await put(0, first);
    await expect(put(first.length + 1, second)).rejects.toThrow("Builder has no image by that name.");
    await expect(put(0, Buffer.alloc(IMAGE_PIECE_BYTES + 1))).rejects.toThrow();
    await put(first.length, second);
    await call("finishImage", { name });
    expect(readFileSync(join(images, name))).toEqual(Buffer.concat([first, second]));
    // a finished picture is never started over or replaced
    await expect(put(0, first)).rejects.toThrow();
    await expect(call("finishImage", { name })).rejects.toThrow();
    expect(readFileSync(join(images, name))).toEqual(Buffer.concat([first, second]));

    // one that would grow past the limit is refused, and keeps what it had
    const big = crypto.randomUUID();
    writeFileSync(join(images, `${big}.part`), Buffer.alloc(IMAGE_BYTES - 4));
    await expect(put(IMAGE_BYTES - 4, Buffer.alloc(5), big)).rejects.toThrow(`An image can be up to ${IMAGE_BYTES / 1024 / 1024} MB.`);
    await put(IMAGE_BYTES - 4, Buffer.alloc(4), big);
    await call("cancelImage", { name: big });
    expect(existsSync(join(images, `${big}.part`))).toBe(false);
    expect(existsSync(join(images, big))).toBe(false);
});

test("a site whose file breaks is listed with why, keeps every picture, and can still be deleted", async () => {
    const good = await create("Good");
    const [garbled, invalid] = [crypto.randomUUID(), crypto.randomUUID()];
    const folder = join(dir, "files", PANEL_ID);
    writeFileSync(join(folder, `site-${garbled}.json`), "{ not json");
    writeFileSync(join(folder, `site-${invalid}.json`), JSON.stringify({ name: "Shop", created: 1, edited: 1, document: { pages: [] }, values: {} }));
    const unseen = crypto.randomUUID();
    writeFileSync(join(folder, "images", unseen), "maybe the broken site's");
    await stop();
    await start();
    const broken = (await sites()).filter((site) => site.error !== undefined);
    expect(broken.map(({ id, name }) => ({ id, name })).sort((a, b) => a.id.localeCompare(b.id))).toEqual(
        [{ id: garbled, name: "Unreadable site" }, { id: invalid, name: "Shop" }].sort((a, b) => a.id.localeCompare(b.id)),
    );
    expect(broken.every((site) => site.error!.startsWith("This site's file couldn't be read: "))).toBe(true);
    // the good site works as before, and Blocks only offers pages it can use
    expect((await load(good.site)).pages[0].root.children).toEqual([]);
    expect(await block("value.list-pages")).toEqual([good.page]);
    await expect(load(invalid)).rejects.toThrow("This site's file couldn't be read");
    await expect(call("saveSite", { site: invalid, document: await load(good.site), base: 0 })).rejects.toThrow("This site's file couldn't be read");
    await expect(call("duplicateSite", { site: invalid })).rejects.toThrow("This site's file couldn't be read");
    // nothing a broken site might show goes while it is there
    expect(existsSync(join(folder, "images", unseen))).toBe(true);
    await call("deleteSite", { site: garbled });
    await call("deleteSite", { site: invalid });
    expect((await sites()).some((site) => site.error !== undefined)).toBe(false);
    expect(existsSync(join(folder, `site-${invalid}.json`))).toBe(false);
    await stop();
    await start();
    expect(existsSync(join(folder, "images", unseen))).toBe(false);
    await call("deleteSite", { site: good.site });
});

test("what Blocks set a value to moves with its rename, and goes with the value", async () => {
    const { site, page } = await create("Renames");
    const document = createDocument();
    const declare = (...names: string[]) => ({ ...document, values: names.map((name) => ({ name, type: "number" as const })) });
    await savePage(site, page, declare("Count", "Other"));
    await block("command.set-page-value", { page, name: "Count", value: 3 });
    await block("command.set-page-value", { page, name: "Other", value: 4 });
    // renamed twice before one save: it follows both
    await savePage(site, page, declare("Sum", "Other"), [{ from: "Count", to: "Total" }, { from: "Total", to: "Sum" }]);
    expect(await live(page)).toEqual({ Sum: { type: "number", value: 3 }, Other: { type: "number", value: 4 } });
    // swapped through a third name: each takes the other's
    await savePage(site, page, declare("Sum", "Other"), [{ from: "Sum", to: "tmp" }, { from: "Other", to: "Sum" }, { from: "tmp", to: "Other" }]);
    expect(await live(page)).toEqual({ Sum: { type: "number", value: 4 }, Other: { type: "number", value: 3 } });
    // renamed, and a new value made under the old name: the new one starts unset
    await savePage(site, page, declare("Sum", "Other", "Total"), [{ from: "Sum", to: "Total" }]);
    expect(await live(page)).toEqual({ Total: { type: "number", value: 4 }, Other: { type: "number", value: 3 } });
    // a value never set, renamed onto a name another frees in the same save, leaves it unset
    await savePage(site, page, declare("Total", "Other", "New"), [{ from: "Total", to: "Old" }, { from: "New", to: "Total" }]);
    expect(await live(page)).toEqual({ Other: { type: "number", value: 3 } });
    await savePage(site, page, declare("Total"));
    expect(await live(page)).toEqual({});
    await call("deleteSite", { site });
});
