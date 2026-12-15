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
import { IMAGE_BYTES, IMAGE_PIECE_BYTES, MAX_RADIUS, PANEL_ID } from "../src/lib/contract";
import { createDocument, createNode } from "../src/lib/document";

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
const create = (name: string) => call("createPage", { name });
const live = (key: string) => block("value.panel-state-key", { field: "values", key });

test("saves in order, rejects broken trees and keeps the last good document", async () => {
    const id = await create("Page");
    const documents = Array.from({ length: 12 }, () => createDocument());
    await Promise.all(documents.map((document) => call("savePage", { id, document })));
    const document = documents.at(-1)!;
    expect(await call("loadPage", { id })).toEqual(document);
    for (const child of [
        { ...createNode("text"), type: "unknown" },
        { ...createNode("text"), children: [] },
        { ...createNode("text"), event: "untrusted" },
        { ...createNode("text"), id: document.root.id },
        { ...createNode("text"), props: { text: [{ value: "Undeclared" }] } },
        { ...createNode("stack"), props: { direction: "diagonal" }, children: [createNode("button")] },
    ]) {
        const broken = { ...document, root: { ...document.root, children: [child] } };
        await expect(call("savePage", { id, document: broken })).rejects.toThrow();
    }
    expect(await call("loadPage", { id })).toEqual(document);
    await call("closePage", { id });
});

test("saves a page's own colors and fonts and refuses ones Builder can't draw", async () => {
    const id = await create("Styled");
    const plain = createDocument();
    await call("savePage", { id, document: plain });
    const style = {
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
    await call("savePage", { id, document: { ...plain, style } });
    expect((await call("loadPage", { id })).style).toEqual(style);
    for (const broken of [
        { accent: "red" },
        { accent: "#2DA44E" },
        { surfaces: { cards: "#161b22" } },
        { headingFont: "Comic Sans MS" },
        { radius: MAX_RADIUS + 1 },
        { radius: 2.5 },
        { shadows: "huge" },
    ]) {
        await expect(call("savePage", { id, document: { ...plain, style: { ...style, ...broken } } })).rejects.toThrow();
    }
    expect((await call("loadPage", { id })).style).toEqual(style);
    await call("closePage", { id });
});

test("only declared button events are offered and fired", async () => {
    const page = await create("Controls");
    const document = createDocument();
    const event = "Refresh";
    const button = { ...createNode("button"), event };
    document.root.children = [{ ...createNode("card"), children: [button] }];
    await call("savePage", { id: page, document });
    expect(await block("event.button-pressed", { page }, "event")).toEqual([{ label: event, value: event }]);
    const source = `blocks:${PANEL_ID}:event.button-pressed`;
    await rpc.ok("events:subscribe", { events: [source] });
    await expect(call("fireEvent", { page, event: "Other" })).rejects.toThrow("Other");
    await call("fireEvent", { page, event });
    await waitFor("the button press", () => rpc.events(source).length);
    await call("savePage", { id: page, document: createDocument() });
    await expect(call("fireEvent", { page, event })).rejects.toThrow(event);
    expect(rpc.events(source).map((frame) => frame.payload)).toEqual([{ page, event }]);
    await call("closePage", { id: page });
});

test("typed values survive saves and restart, then disappear with their page", async () => {
    const page = await create("First");
    const other = await create("Second");
    await call("renamePage", { id: page, name: "Dashboard" });
    await expect(call("reorderPages", { ids: [page, page] })).rejects.toThrow();
    await call("reorderPages", { ids: [other, page] });
    const document = createDocument();
    document.values = [{ name: "Count", type: "number" }, { name: "Names", type: "list" }, { name: "Title", type: "text" }];
    const save = () => call("savePage", { id: page, document });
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
    expect(await block("value.list-pages")).toEqual([other, page]);
    expect(await block("type.page", {}, true)).toEqual([{ label: "Second", value: other }, { label: "Dashboard", value: page }]);
    expect(await call("loadPage", { id: page })).toEqual(document);
    expect(await block("value.page-value", { page, name: "Count" })).toBe(0);
    expect(await live(page)).toEqual({ Count: { type: "number", value: 0 }, Names: { type: "list", value: ["Ada"] } });
    document.values = [{ name: "Count", type: "text" }];
    await save();
    expect(await live(page)).toEqual({});
    await set("Count", "one");
    await Promise.all([save(), call("closePage", { id: page })]);
    expect(await live(page)).toBeNull();
    await expect(save()).rejects.toThrow(page);
    expect(existsSync(join(dir, "files", PANEL_ID, `page-${page}.json`))).toBe(false);
});

test("pictures read back whole by their own names only, and the ones no page shows go at restart", async () => {
    const page = await create("Gallery");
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
    await call("savePage", { id: page, document });
    const pieces = [await call("readImage", { name: shown, offset: 0 }), await call("readImage", { name: shown, offset: IMAGE_PIECE_BYTES })];
    expect(pieces.map((piece) => piece.size)).toEqual([bytes.length, bytes.length]);
    expect(Buffer.concat(pieces.map((piece) => Buffer.from(piece.data, "base64")))).toEqual(bytes);
    await expect(call("readImage", { name: `../page-${page}.json`, offset: 0 })).rejects.toThrow();
    const escaping = { ...document, root: { ...document.root, children: [{ ...image, props: { ...image.props, image: "../notes.txt" } }] } };
    await expect(call("savePage", { id: page, document: escaping })).rejects.toThrow();
    // a fill is one of Builder's own: a color it can read, or a picture of its own
    for (const background of [{ color: "red" }, { image: "../notes.txt" }, { from: "#000000", to: "#ffffff", direction: "up" }]) {
        const filled = { ...document, root: { ...document.root, props: { ...document.root.props, background } } };
        await expect(call("savePage", { id: page, document: filled })).rejects.toThrow();
    }
    await stop();
    await start();
    expect(existsSync(join(images, shown))).toBe(true);
    expect(existsSync(join(images, behind))).toBe(true);
    expect(existsSync(join(images, logo))).toBe(true);
    expect(existsSync(join(images, dropped))).toBe(false);
    expect(existsSync(join(images, unfinished))).toBe(false);
    expect(existsSync(join(images, "notes.txt"))).toBe(true);
    await call("closePage", { id: page });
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

test("a page whose file breaks is listed with why, keeps every picture, and can still be deleted", async () => {
    const good = await create("Good");
    const [garbled, invalid] = [crypto.randomUUID(), crypto.randomUUID()];
    const folder = join(dir, "files", PANEL_ID);
    writeFileSync(join(folder, `page-${garbled}.json`), "{ not json");
    writeFileSync(join(folder, `page-${invalid}.json`), JSON.stringify({ name: "Shop", created: 1, document: { values: [] }, values: {} }));
    const unseen = crypto.randomUUID();
    writeFileSync(join(folder, "images", unseen), "maybe the broken page's");
    await stop();
    await start();
    const pages = async () => (await rpc.ok("blocks:call", stateRead(PANEL_ID))).result.pages as { id: string; name: string; error?: string }[];
    const broken = (await pages()).filter((page) => page.error !== undefined);
    expect(broken.map(({ id, name }) => ({ id, name })).sort((a, b) => a.id.localeCompare(b.id))).toEqual(
        [{ id: garbled, name: "Unreadable page" }, { id: invalid, name: "Shop" }].sort((a, b) => a.id.localeCompare(b.id)),
    );
    expect(broken.every((page) => page.error!.startsWith("This page's file couldn't be read: "))).toBe(true);
    // the good page works as before, and Blocks only offers pages it can use
    expect((await call("loadPage", { id: good })).root.children).toEqual([]);
    expect(await block("value.list-pages")).not.toContain(invalid);
    await expect(call("loadPage", { id: invalid })).rejects.toThrow("This page's file couldn't be read");
    await expect(call("savePage", { id: invalid, document: createDocument() })).rejects.toThrow("This page's file couldn't be read");
    // nothing a broken page might show goes while it is there
    expect(existsSync(join(folder, "images", unseen))).toBe(true);
    await call("closePage", { id: garbled });
    await call("closePage", { id: invalid });
    expect((await pages()).some((page) => page.error !== undefined)).toBe(false);
    expect(existsSync(join(folder, `page-${invalid}.json`))).toBe(false);
    await stop();
    await start();
    expect(existsSync(join(folder, "images", unseen))).toBe(false);
    await call("closePage", { id: good });
});

test("what Blocks set a value to moves with its rename, and goes with the value", async () => {
    const page = await create("Renames");
    const document = createDocument();
    const declare = (...names: string[]) => ({ ...document, values: names.map((name) => ({ name, type: "number" as const })) });
    await call("savePage", { id: page, document: declare("Count", "Other") });
    await block("command.set-page-value", { page, name: "Count", value: 3 });
    await block("command.set-page-value", { page, name: "Other", value: 4 });
    // renamed twice before one save: it follows both
    await call("savePage", { id: page, document: declare("Sum", "Other"), renamed: [{ from: "Count", to: "Total" }, { from: "Total", to: "Sum" }] });
    expect(await live(page)).toEqual({ Sum: { type: "number", value: 3 }, Other: { type: "number", value: 4 } });
    // swapped through a third name: each takes the other's
    await call("savePage", {
        id: page,
        document: declare("Sum", "Other"),
        renamed: [{ from: "Sum", to: "tmp" }, { from: "Other", to: "Sum" }, { from: "tmp", to: "Other" }],
    });
    expect(await live(page)).toEqual({ Sum: { type: "number", value: 4 }, Other: { type: "number", value: 3 } });
    // renamed, and a new value made under the old name: the new one starts unset
    await call("savePage", { id: page, document: declare("Sum", "Other", "Total"), renamed: [{ from: "Sum", to: "Total" }] });
    expect(await live(page)).toEqual({ Total: { type: "number", value: 4 }, Other: { type: "number", value: 3 } });
    // a value never set, renamed onto a name another frees in the same save, leaves it unset
    await call("savePage", { id: page, document: declare("Total", "Other", "New"), renamed: [{ from: "Total", to: "Old" }, { from: "New", to: "Total" }] });
    expect(await live(page)).toEqual({ Other: { type: "number", value: 3 } });
    await call("savePage", { id: page, document: declare("Total") });
    expect(await live(page)).toEqual({});
    await call("closePage", { id: page });
});
