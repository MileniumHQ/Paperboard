// Paperboard for programs that aren't panels: a script, a server of your own, another app. They use
// what panels offer, their blocks, over the socket of the Paperboard that runs on this computer. What
// goes over it is described in packages/paper/src (frame.rs, message.rs and blocks.rs).
//
// Only Node's own modules are used, so it runs in Node, Bun and Deno alike.
import * as fs from "node:fs";
import { connect as reach, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { paperboardDirIn, readFileIfThere } from "./dataDir";

const PROTOCOL = 1;
const [CONTROL, VIEW] = [0, 1];
const HEAD = 9;
/** The largest message that Paperboard sends or takes. */
const MOST = 16 * 1024 * 1024;
/** Paperboard's own blocks, which are there without any panel. */
export const PAPERBOARD = "dev.paperboard.self";
const AGAIN_MS = 1000;

/** Values by the key of an input. */
export type Inputs = Record<string, unknown>;

export interface Computer {
    id: string;
    name: string;
    online: boolean;
}

export interface Panel {
    id: string;
    /** By language, such as `en`. */
    name: Record<string, string>;
    description: Record<string, string>;
    version: string;
    /** Whether it has any blocks. */
    blocks: boolean;
}

/** What an input can be now, when that's asked for. */
export interface Choice {
    label: string;
    value: unknown;
}

export interface Field {
    key: string;
    type: string;
    description?: string;
    /** It can be left out. So can one with a `default`. */
    maybe?: boolean;
    default?: unknown;
    /** All it can be. */
    choices?: unknown[];
}

export interface Block {
    kind: "command" | "value" | "event" | "type";
    id: string;
    /** It's used in one of the projects that have this set: `panel:project/kind.id`. */
    set?: string;
    description?: string;
    inputs?: Field[];
    /** The type of what it gives. */
    gives?: string;
    /** What an event tells, or what a type's values have. */
    fields?: Field[];
    /** What it does can't be undone, or it runs whatever it's given in a shell. */
    dangerous?: boolean;
    /** A value that can be listened to. */
    changes?: boolean;
}

/** Something of a panel's that blocks are about, such as one server. */
export interface Project {
    id: string;
    name: string;
    sets: string[];
}

export interface Offer {
    blocks: Block[];
    projects: Project[];
}

export interface Where {
    /** The name or ID of another of your computers. This one when left out. */
    computer?: string;
}

export interface Asking extends Where {
    /** Stops it. */
    signal?: AbortSignal;
}

export interface Running extends Asking {
    /** Hears how far it is, from 0 to 1. */
    progress?: (done: number) => void;
}

/** Why Paperboard or a panel didn't do something. */
export class PaperboardError extends Error {
    override name = "PaperboardError";
}

type News = { is: "progress"; done: number } | { is: "happened" | "done"; value: unknown } | { is: "failed"; why: string };
type Want = { is: string } & Record<string, unknown>;

interface Ask {
    want: Want;
    /** Asks again after the line broke, because it goes on. */
    stays: boolean;
    hear(news: News): void;
    fail(why: Error): void;
}

/** What goes to one panel on one computer, for as long as something is asked there. */
interface Line {
    key: string;
    view: number;
    panel: string;
    computer?: string;
    /** Whether it's there, and otherwise why not, once that's known. */
    state: "opening" | "open" | PaperboardError;
    asks: Map<number, Ask>;
}

/** The panel in a block's ID, and the block's name there. */
function split(id: string): [string, string] {
    const at = id.indexOf(":");
    if (at < 1 || at === id.length - 1) throw new PaperboardError(`"${id}" isn't a block's ID. It's panel:block, such as ${PAPERBOARD}:value.this-computer.`);
    return [id.slice(0, at), id.slice(at + 1)];
}

/** Where the socket is, as `place::socket` has it: systems take about 100 bytes, and a folder can be deeper. */
function socketIn(home: string): string {
    const usual = join(home, "sockets/daemon-v1.sock");
    const folder = process.platform === "darwin" ? process.env.TMPDIR : process.env.XDG_RUNTIME_DIR;
    const bytes = Buffer.from(usual);
    if (folder === undefined || bytes.length <= 90) return usual;
    const name = bytes.reduce((hash, byte) => BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n), 0xcbf29ce484222325n);
    return join(folder, `paperboard-${name.toString(16).padStart(16, "0")}.sock`);
}

function lost(why: { is: string; detail?: string; why?: { is: string; detail?: string; text?: string } }, panel: string, where: string): PaperboardError {
    const words: Record<string, string> = {
        noPanel: `There's no panel ${panel} on ${where}.`,
        disabled: `${panel} is disabled on ${where}.`,
        failed: `${panel} couldn't start on ${where}: ${why.detail}`,
        slow: `${panel} started on ${where}, and said nothing.`,
        away: `${where} can't be reached${why.why?.text ? `: ${why.why.text}` : ""}.`,
    };
    return new PaperboardError(words[why.is] ?? `${panel} stopped on ${where}.`);
}

/**
 * The Paperboard on this computer, and through it the others of yours.
 *
 * It doesn't keep the program running by itself: only what's asked and listened to does.
 */
export class Paperboard {
    /** This computer first. It's as they are now. */
    computers: Computer[] = [];
    private socket?: Socket;
    private joining?: Promise<void>;
    private views = 0;
    private asks = 0;
    private lines = new Map<string, Line>();
    private closed = false;

    /** Its folder is the one in `PAPERBOARD_DIR`, or where Settings has it. */
    static async connect(): Promise<Paperboard> {
        const own = new Paperboard();
        await own.join();
        return own;
    }

    private constructor() {}

    /** The panels that are on a computer. */
    async panels(where: Where = {}): Promise<Panel[]> {
        return ((await this.offer(PAPERBOARD, where)) as { panels?: Panel[] }).panels ?? [];
    }

    /** What a panel offers now. */
    async offer(panel: string, where: Asking = {}): Promise<Offer> {
        return (await this.ask(panel, { is: "list" }, where)) as Offer;
    }

    /** Runs a command, such as `dev.paperboard.gameserver:survival/command.start`, and gives its answer once it's done. */
    async run(block: string, inputs: Inputs = {}, how: Running = {}): Promise<unknown> {
        const [panel, name] = split(block);
        return this.ask(panel, { is: "run", block: name, inputs }, how);
    }

    /** Reads a value. */
    async read(block: string, inputs: Inputs = {}, how: Asking = {}): Promise<unknown> {
        const [panel, name] = split(block);
        return this.ask(panel, { is: "read", block: name, inputs }, how);
    }

    /** Reads a field that isn't in a value itself, such as the topic of a room: `field("panel:type.room", "topic", room)`. */
    async field(type: string, field: string, value: unknown, how: Asking = {}): Promise<unknown> {
        const [panel, name] = split(type);
        return this.ask(panel, { is: "field", block: name, field, value }, how);
    }

    /** What an input can be now. `inputs` are the others, when it depends on them. */
    async choices(block: string, input: string, inputs: Inputs = {}, how: Asking = {}): Promise<Choice[]> {
        const [panel, name] = split(block);
        return (await this.ask(panel, { is: "choices", block: name, input, inputs }, how)) as Choice[];
    }

    /**
     * Hears each time that an event happens, with what it tells, or that a value changed, until what this returns is
     * called. Only those with these inputs, or all. It goes on by itself after the panel, the other computer or
     * Paperboard was away; what happened meanwhile isn't told.
     *
     * When it can't go on, because there's no such block, `failed` hears why. Without that the error ends the program.
     */
    listen(block: string, inputs: Inputs, heard: (values: any) => unknown, how: Where & { failed?: (why: Error) => void } = {}): () => void {
        const [panel, name] = split(block);
        let stop: (() => void) | undefined = () => {};
        const fail = (why: Error) => {
            if (how.failed) how.failed(why);
            else queueMicrotask(() => { throw why; });
        };
        const ask: Ask = {
            want: { is: "listen", block: name, inputs },
            stays: true,
            hear: (news) => {
                if (news.is === "happened") heard(news.value);
            },
            fail,
        };
        this.join().then(() => {
            if (stop) stop = this.begin(panel, how.computer, ask);
        }).catch(fail);
        return () => {
            stop?.();
            stop = undefined;
        };
    }

    /** Ends what's still asked and listened to. */
    close(): void {
        this.closed = true;
        // Whoever listens wanted this
        for (const line of this.lines.values()) for (const [number, ask] of line.asks) if (ask.stays) line.asks.delete(number);
        this.drop(new PaperboardError("The connection to Paperboard was closed."), true);
        this.socket?.end(Buffer.alloc(4));
    }

    private async ask(panel: string, want: Want, how: Running): Promise<unknown> {
        how.signal?.throwIfAborted();
        await this.join();
        return new Promise((done, failed) => {
            let stop = () => {};
            const aborted = () => {
                stop();
                failed(how.signal?.reason);
            };
            const over = () => how.signal?.removeEventListener("abort", aborted);
            how.signal?.addEventListener("abort", aborted);
            try {
                stop = this.begin(panel, how.computer, {
                    want,
                    stays: false,
                    hear: (news) => {
                        if (news.is === "progress") return how.progress?.(news.done);
                        over();
                        // The list goes on until it's stopped
                        stop();
                        if (news.is === "failed") failed(new PaperboardError(news.why));
                        else done(news.value);
                    },
                    fail: (why) => {
                        over();
                        failed(why);
                    },
                });
            } catch (error) {
                over();
                failed(error);
            }
        });
    }

    /** Puts something to a panel, and returns what stops it. */
    private begin(panel: string, computer: string | undefined, ask: Ask): () => void {
        const there = this.find(computer);
        const key = `${there ?? ""}/${panel}`;
        let line = this.lines.get(key);
        if (!line) {
            line = { key, view: this.views++, panel, computer: there, state: "opening", asks: new Map() };
            this.lines.set(key, line);
            this.open(line);
        }
        if (line.state instanceof Error && !ask.stays) throw line.state;
        const [own, number] = [line, this.asks++];
        line.asks.set(number, ask);
        if (line.state === "open") this.put(line, number, ask.want);
        this.hold();
        return () => {
            if (!own.asks.delete(number)) return;
            if (own.state === "open") this.put(own, number, { is: "stop" });
            this.tidy(own);
        };
    }

    /** The ID of another computer, or nothing for this one. */
    private find(computer?: string): string | undefined {
        if (computer === undefined) return undefined;
        const found = this.computers.filter((own) => own.id === computer || own.name.toLowerCase() === computer.toLowerCase());
        if (found.length === 1) return found[0] === this.computers[0] ? undefined : found[0].id;
        if (found.length > 1) throw new PaperboardError(`Several computers are named ${computer}. Use an ID: ${found.map((own) => own.id).join(", ")}.`);
        throw new PaperboardError(`There's no computer ${computer}. There are: ${this.computers.map((own) => own.name).join(", ")}.`);
    }

    private open(line: Line) {
        this.send(CONTROL, 0, { is: "openView", view: line.view, panel: line.panel, computer: line.computer ?? "", by: "script", lang: "en" });
    }

    private put(line: Line, number: number, want: Want) {
        this.send(VIEW, line.view, { ask: number, lang: "en", want });
    }

    /** Closes a line that nothing is asked on. */
    private tidy(line: Line) {
        if (line.asks.size > 0) return;
        if (this.lines.get(line.key) === line) {
            this.lines.delete(line.key);
            this.send(CONTROL, 0, { is: "closeView", view: line.view });
        }
        this.hold();
    }

    /** The program goes on for what's asked, and not for the connection. */
    private hold() {
        if (this.lines.size > 0) this.socket?.ref();
        else this.socket?.unref();
    }

    private send(kind: number, view: number, message: object) {
        const body = Buffer.from(JSON.stringify(message));
        if (HEAD + body.length > MOST) throw new PaperboardError("That's too much to send at once.");
        const head = Buffer.alloc(4 + HEAD);
        head.writeUInt32LE(HEAD + body.length, 0);
        head.writeUInt8(kind, 4);
        head.writeBigUInt64LE(BigInt(view), 5);
        this.socket?.write(Buffer.concat([head, body]));
    }

    /** Connects, unless it is or that's under way. */
    private join(): Promise<void> {
        if (this.closed) return Promise.reject(new PaperboardError("The connection to Paperboard was closed."));
        this.joining ??= this.meet().catch((error) => {
            this.joining = undefined;
            throw error;
        });
        return this.joining;
    }

    private meet(): Promise<void> {
        return new Promise((done, failed) => {
            const away = (error: NodeJS.ErrnoException) => {
                const none = error.code === "ENOENT" || error.code === "ECONNREFUSED";
                failed(none ? new PaperboardError("Paperboard isn't running on this computer. Open it, then try again.") : error);
            };
            let place: string;
            try {
                place = socketIn(paperboardDirIn(homedir(), join, readFileIfThere(fs)));
                // Windows has a pipe for it, whose name is in that file
                if (process.platform === "win32") place = fs.readFileSync(place, "utf8");
            } catch (error) {
                return away(error as NodeJS.ErrnoException);
            }
            const socket = reach(place);
            let greeted = false;
            const hear = (kind: number, view: number, message: any) => {
                if (kind === VIEW) return this.answer(view, message);
                if (kind !== CONTROL) return;
                if (message.is === "welcome") this.views = message.views;
                else if (message.is === "computers") {
                    this.computers = [{ ...message.own, online: true }, ...message.others].map(({ id, name, online }) => ({ id, name, online }));
                    if (greeted) return;
                    greeted = true;
                    // What was listened to before Paperboard stopped
                    for (const line of this.lines.values()) {
                        line.view = this.views++;
                        line.state = "opening";
                        this.open(line);
                    }
                    this.hold();
                    done();
                } else if (message.is === "refused") {
                    // Such as another version of Paperboard, so trying again is no use
                    const why = new PaperboardError(message.why);
                    failed(why);
                    this.drop(why, true);
                } else if (message.is === "openView") this.opened(message.view);
                else if (message.is === "viewLost") this.broke(message.view, message.why);
            };
            let waiting: Buffer = Buffer.alloc(0);
            socket.on("data", (bytes: Buffer) => {
                waiting = waiting.length > 0 ? Buffer.concat([waiting, bytes]) : bytes;
                while (waiting.length >= 4) {
                    const length = waiting.readUInt32LE(0);
                    if (length === 0) return void socket.end();
                    if (length < HEAD || length > MOST) return void socket.destroy(new PaperboardError("What's at Paperboard's place doesn't speak as it does."));
                    if (waiting.length < 4 + length) return;
                    const [kind, view, body] = [waiting.readUInt8(4), Number(waiting.readBigUInt64LE(5)), waiting.subarray(4 + HEAD, 4 + length)];
                    waiting = waiting.subarray(4 + length);
                    // Streams are for windows
                    if (kind === CONTROL || kind === VIEW) hear(kind, view, JSON.parse(body.toString()));
                }
            });
            socket.on("error", away);
            socket.on("close", () => {
                if (!greeted) return failed(new PaperboardError("Paperboard ended the connection."));
                this.socket = this.joining = undefined;
                this.drop(new PaperboardError("Paperboard stopped. What was under way may have been done."), false);
                if (this.lines.size > 0) this.again();
            });
            this.socket = socket;
            this.send(CONTROL, 0, { is: "helloApp", protocol: PROTOCOL });
        });
    }

    /** Tries until Paperboard is back, such as after an update, to go on listening. */
    private again() {
        setTimeout(() => {
            if (this.closed || this.lines.size === 0) return;
            // quiet: it isn't back yet, and whoever asks something meanwhile is told
            this.join().catch(() => this.again());
        }, AGAIN_MS);
    }

    private opened(view: number) {
        const line = [...this.lines.values()].find((own) => own.view === view);
        if (!line) return;
        line.state = "open";
        for (const [number, ask] of line.asks) this.put(line, number, ask.want);
    }

    private broke(view: number, why: any) {
        const line = [...this.lines.values()].find((own) => own.view === view);
        if (!line) return;
        const where = line.computer === undefined ? "this computer" : (this.computers.find((own) => own.id === line.computer)?.name ?? line.computer);
        line.state = lost(why, line.panel, where);
        // Paperboard sees to it that the line is there again, except to a panel that isn't
        this.over(line, line.state, why.is === "noPanel");
        this.tidy(line);
    }

    private over(line: Line, why: Error, all: boolean) {
        for (const [number, ask] of [...line.asks]) {
            if (ask.stays && !all) continue;
            line.asks.delete(number);
            ask.fail(why);
        }
    }

    /** The connection is gone, or is about to be. */
    private drop(why: PaperboardError, all: boolean) {
        for (const line of [...this.lines.values()]) {
            line.state = why;
            this.over(line, why, all);
            if (line.asks.size === 0) this.lines.delete(line.key);
        }
    }

    private answer(view: number, { ask: number, news }: { ask: number; news: News }) {
        const line = [...this.lines.values()].find((own) => own.view === view);
        const ask = line?.asks.get(number);
        if (!line || !ask) return;
        if (ask.stays && news.is === "failed") {
            line.asks.delete(number);
            this.tidy(line);
            ask.fail(new PaperboardError(news.why));
        } else ask.hear(news);
    }
}

export const connect = Paperboard.connect;
