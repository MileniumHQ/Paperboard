// How a panel talks with Paperboard. This file comes with Paperboard: don't change it. The panel is in panel.ts.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import type { Node } from "./components";

/** One open window of the panel. What `window` in `run` gave is in it too, and is that window's alone. */
export interface Opened {
    /** The language it's in, such as "en" or "es-419". */
    readonly lang: string;
    /** Shows a passing note in it. */
    toast(title: string, message?: string, variant?: "info" | "success" | "warning" | "danger"): void;
    /** Opens a page in the person's browser. */
    browse(address: string): void;
    /** Puts text on the person's clipboard. */
    copy(text: string): void;
}

interface Shown extends Opened {
    own: object;
    /** What it shows, with its handlers left out. */
    last: string;
    /** The handlers of what it showed lately: a press can still be on its way when something else is shown. */
    handlers: Map<number, Handler[]>;
}
type Handler = (value: unknown) => unknown;

const KEPT = 20;
const HEAD = 9;
const [CONTROL, VIEW, STREAM] = [0, 1, 2];

function given(name: string): string {
    const value = process.env[name];
    if (value) return value;
    console.error(`${name} isn't set. Paperboard starts this program: add it with import_panel, or in the Panel Library.`);
    process.exit(1);
}

const windows = new Map<number, Shown>();
const pictures = new Map<string, Uint8Array>();
let view: (window: any) => Node = () => ({ Text: "" });
let begin: () => object = () => ({});
let version = 0;

// Windows has a pipe for it, whose name is in that file
const place = given("PAPERBOARD_SOCKET");
const socket = connect(process.platform === "win32" ? readFileSync(place, "utf8") : place);

function send(kind: number, to: number, message: object | Buffer) {
    const body = Buffer.isBuffer(message) ? message : Buffer.from(JSON.stringify(message));
    const head = Buffer.alloc(4 + HEAD);
    head.writeUInt32LE(HEAD + body.length, 0);
    head.writeUInt8(kind, 4);
    head.writeBigUInt64LE(BigInt(to), 5);
    socket.write(Buffer.concat([head, body]));
}

function draw(to: number, window: Shown) {
    const handlers: Handler[] = [];
    const root = view(Object.assign(window.own, { lang: window.lang, toast: window.toast, browse: window.browse, copy: window.copy }));
    // A handler is told apart by when it was shown, and its place in that
    const said = JSON.stringify(root, (_, value) => (typeof value === "function" ? `\0${handlers.push(value) - 1}` : value));
    if (said === window.last) {
        window.handlers.set(Math.max(...window.handlers.keys()), handlers);
        return;
    }
    window.last = said;
    window.handlers.set(++version, handlers);
    if (window.handlers.size > KEPT) window.handlers.delete(Math.min(...window.handlers.keys()));
    send(VIEW, to, { is: "show", root: JSON.parse(said, (_, value) => (typeof value === "string" && value[0] === "\0" ? [version, Number(value.slice(1))] : value)) });
}

let waits = false;
/** Shows every window what `view` gives now. It's done by itself after each handler: call it when something else changed. */
export function redraw() {
    if (waits) return;
    waits = true;
    queueMicrotask(() => {
        waits = false;
        for (const [to, window] of windows) draw(to, window);
    });
}

async function use(window: Shown, [shown, at]: [number, number], value: unknown) {
    const handler = window.handlers.get(shown)?.[at];
    if (!handler) return;
    try {
        const went = handler(value);
        redraw();
        await went;
    } catch (error) {
        console.error(error);
        window.toast(error instanceof Error ? error.message : String(error), "", "danger");
    }
    redraw();
}

function open(to: number, lang: string): Shown {
    const say = (message: object) => send(VIEW, to, message);
    return {
        lang,
        own: begin(),
        last: "",
        handlers: new Map(),
        toast: (title, message = "", variant = "info") => say({ is: "toast", title, message, variant }),
        browse: (address) => say({ is: "browse", address }),
        copy: (text) => say({ is: "copy", text }),
    };
}

let ready = () => {};
function hear(kind: number, from: number, message: any) {
    if (kind === CONTROL) {
        if (message.is === "openView" && !message.by && !message.computer) windows.set(message.view, open(message.view, message.lang));
        else if (message.is === "closeView") {
            windows.delete(message.view);
            for (const own of printed.values()) own.leave(message.view);
        } else if (message.is === "secrets") {
            if (message.why) console.error(`The saved secrets can't be read: ${message.why}`);
            kept = message.values ?? {};
        } else if (message.is === "secretNotKept") for (const window of windows.values()) window.toast(message.why, "", "danger");
        else if (message.is === "refused") throw new Error(message.why);
        // The last that's said at the start
        else if (message.is === "shared") ready();
        const window = message.is === "openView" && windows.get(message.view);
        if (window) draw(message.view, window);
        return;
    }
    const window = windows.get(from);
    if (kind !== VIEW || !window) return;
    if (message.is === "act") void use(window, message.on, message.value);
    else if (message.is === "askPicture") {
        const picture = pictures.get(message.name);
        if (picture) send(VIEW, from, { is: "picture", name: message.name, data: Buffer.from(picture).toString("base64") });
    } else if (message.is === "fetch") {
        const own = printed.get(message.file);
        if (own) own.show(from, message.stream);
        else send(VIEW, from, { is: "noFile", stream: message.stream, why: `This panel has no ${message.file}` });
    } else if (message.is === "drawn") for (const own of printed.values()) own.drawn(from, message.stream, message.bytes);
    else if (message.is === "unwatch") for (const own of printed.values()) own.leave(from, message.stream);
}

/** What a line in a `PaperConsole` is: what a program said, or what someone told it. */
export type LineKind = "output" | "command" | "info" | "warn" | "error";
interface Reader {
    window: number;
    stream: number;
    /** The number of the line it gets next. */
    next: number;
    /** How many bytes are on their way to it. */
    under: number;
}
const LINES = 1000;
const MOST_UNDER = 256 * 1024;

class Printed {
    private lines: string[] = [];
    /** How many lines are gone. Never none, so that whoever has nothing yet has missed some. */
    private gone = 1;
    private readers: Reader[] = [];
    /** For the `file` of a `PaperConsole`. */
    constructor(readonly file: string) {}

    /** Adds to its end. What has several lines becomes several. Colors that a program printed are shown. */
    add(text: string, type: LineKind = "output") {
        for (const content of text.replace(/\r?\n$/, "").split(/\r?\n/)) this.lines.push(line(type, content));
        const over = this.lines.length - LINES;
        if (over > 0) {
            this.lines.splice(0, over);
            this.gone += over;
        }
        this.feed();
    }
    clear() {
        this.gone += this.lines.length + 1;
        this.lines = [];
        this.feed();
    }

    /** @internal */
    show(window: number, stream: number) {
        send(VIEW, window, { is: "file", stream, info: { live: true } });
        this.readers.push({ window, stream, next: 0, under: 0 });
        this.feed();
    }
    /** @internal */
    drawn(window: number, stream: number, bytes: number) {
        const reader = this.readers.find((own) => own.window === window && own.stream === stream);
        if (reader) reader.under -= bytes;
        this.feed();
    }
    /** @internal */
    leave(window: number, stream?: number) {
        this.readers = this.readers.filter((own) => own.window !== window || (stream !== undefined && own.stream !== stream));
    }

    // Whoever falls behind misses the middle of a flood
    private feed() {
        const end = this.gone + this.lines.length;
        for (const reader of this.readers) {
            if (reader.next === end || reader.under > MOST_UNDER) continue;
            const text = (reader.next < this.gone ? line("clear", "") : "") + this.lines.slice(Math.max(0, reader.next - this.gone)).join("");
            const bytes = Buffer.from(text);
            const head = Buffer.alloc(4);
            head.writeUInt32LE(reader.stream, 0);
            send(STREAM, reader.window, Buffer.concat([head, bytes]));
            reader.under += bytes.length;
            reader.next = end;
        }
    }
}
const line = (type: LineKind | "clear", content: string) => `${JSON.stringify({ type, content: content.slice(0, 8000) })}\n`;
const printed = new Map<string, Printed>();

/** What something printed, for a `PaperConsole`: the last 1000 lines by this name, which is the same one each time. */
export function output(name: string): Printed {
    const file = `console/${name}`;
    const own = printed.get(file) ?? new Printed(file);
    printed.set(file, own);
    return own;
}

let waiting = Buffer.alloc(0);
socket.on("data", (bytes) => {
    waiting = Buffer.concat([waiting, bytes as Buffer]);
    while (waiting.length >= 4) {
        const length = waiting.readUInt32LE(0);
        if (length === 0) process.exit(0);
        if (waiting.length < 4 + length) return;
        const [kind, from, body] = [waiting.readUInt8(4), Number(waiting.readBigUInt64LE(5)), waiting.subarray(4 + HEAD, 4 + length)];
        waiting = waiting.subarray(4 + length);
        if (kind === CONTROL || kind === VIEW) hear(kind, from, JSON.parse(body.toString()));
    }
});
socket.on("error", (error) => {
    console.error(`Lost Paperboard: ${error.message}`);
    process.exit(1);
});
socket.on("close", () => process.exit(0));

let kept: Record<string, string> = {};
send(CONTROL, 0, { is: "helloPanel", protocol: 1, token: given("PAPERBOARD_TOKEN") });
await new Promise<void>((done) => (ready = done));

/**
 * Shows the panel in every window that opens it. `view` says what a window shows, from the panel's own state and from
 * `window`: what's only that window's, such as which page it's on. `window` makes that for each new one.
 */
export function run<Own extends object>(panel: { window?: () => Own; view: (window: Own & Opened) => Node }) {
    view = panel.view;
    begin = panel.window ?? (() => ({}));
    for (const window of windows.values()) window.own = begin();
    redraw();
}

/** The path of a file of the panel's own data. It's kept when the panel is updated or removed. */
export const data = (file: string) => join(given("PAPERBOARD_PANEL_DATA"), file);

/** Something that's kept as JSON in the panel's data. Change `value`, then `save()`. */
export function stored<T>(name: string, initial: T): { value: T; save(): void } {
    const file = data(`${name}.json`);
    return {
        value: existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : initial,
        save() {
            // Whole or not at all, also when the computer stops halfway
            writeFileSync(`${file}.new`, JSON.stringify(this.value, null, 4));
            renameSync(`${file}.new`, file);
        },
    };
}

/** API keys, tokens and passwords, which belong nowhere else. */
export const secrets = {
    get: (name: string): string | undefined => kept[name],
    /** Forgets it without a value. */
    set(name: string, value?: string) {
        if (value === undefined) delete kept[name];
        else kept[name] = value;
        send(CONTROL, 0, { is: "keepSecret", name, value: value ?? null });
    },
};

/** Whether the panel has something to do while no window shows it. It's then started with Paperboard, too. */
export const keepRunning = (on: boolean) => send(CONTROL, 0, { is: "keepRunning", on });

/** Says that something went wrong while nobody looked, or without `why` that it's over. It shows on the panel in Home. */
export const report = (key: string, title?: string, why?: string) =>
    send(CONTROL, 0, { is: "report", key, problem: title === undefined ? null : { title: { en: title }, why: { en: why ?? "" } } });

/** The name to show a PNG, JPEG, WebP or GIF by, for props such as `src` and `picture`. */
export function picture(file: Uint8Array): string {
    const name = createHash("sha256").update(file).digest("hex").slice(0, 16);
    pictures.set(name, file);
    return name;
}
