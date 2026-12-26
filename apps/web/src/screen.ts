// One terminal's emulator. It lives as long as its stream, in view or not, so a tab comes back as it was.
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal, type IMarker } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { copyText, getVar, getVarHex, pasteText, showError } from "@mileniumhq/paperui";
import { say } from "./words";
import { bytesOf } from "./wire";

export interface Wire {
    message(message: object): void;
    stream(stream: number, bytes: Uint8Array): void;
}

function token(name: string): string {
    const value = getVar(name);
    if (!value) throw new Error(`PaperUI has no --paper-${name}`);
    return value;
}

// The native window's colors, from the same tokens
function colors() {
    const [text, red, green, yellow, blue] = ["text", "danger", "success", "warning", "primary"].map(token);
    const [background, selection] = [token("surface-raised"), token("selection")];
    return {
        theme: {
            background,
            foreground: text,
            cursor: blue,
            selectionBackground: selection,
            black: token("surface-sunken"),
            white: text,
            brightBlack: token("text-subtle"),
            brightWhite: text,
            ...{ red, green, yellow, blue },
            ...{ brightRed: red, brightGreen: green, brightYellow: yellow, brightBlue: blue },
        },
        found: {
            matchBackground: getVarHex("selection", background),
            matchOverviewRuler: getVarHex("primary", background),
            activeMatchBackground: getVarHex("warning", background),
            activeMatchColorOverviewRuler: getVarHex("warning", background),
        },
    };
}

/** https anywhere, http only on this computer. */
export function opens(address: string): boolean {
    if (!URL.canParse(address)) return false;
    const { protocol, hostname } = new URL(address);
    return protocol === "https:" || (protocol === "http:" && /^(localhost|.+\.localhost|\[::1\]|127(\.\d+){3})$/i.test(hostname));
}

function open(address: string) {
    if (opens(address)) window.open(address, "_blank", "noopener,noreferrer");
}

/** How a key that a terminal's own menu shows is pressed. */
export const pressed = (key: string) => (/Mac|iPhone|iPad/.test(navigator.platform) ? `⌘${key}` : say("paperui", "shortcut", { key }));

/** What may be pasted: no control characters, as one could end a bracketed paste early. */
export const safe = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "");

export class Screen {
    readonly host = document.createElement("div");
    readonly term: Terminal;
    onFind?: () => void;
    /** A paste that would run each of its lines as it lands. */
    onAsk?: (text: string) => void;
    asks = false;
    /** What typed text is with the keys that are held on a phone. */
    turn = (text: string) => text;
    private readonly fit = new FitAddon();
    private readonly search = new SearchAddon();
    private found = colors().found;
    private asked = "";
    /** Output from before is only shown: nothing answers what it asks. */
    private past = false;
    private undrawn = 0;
    private telling = false;
    private readonly offs: (() => void)[] = [];
    private prompts: IMarker[] = [];
    private started?: IMarker;
    /** Where what the last command printed starts and ends. */
    private output?: [IMarker, IMarker];

    constructor(
        private readonly stream: number,
        private readonly wire: Wire,
    ) {
        this.host.style.cssText = "width:100%;height:100%;overflow:hidden";
        this.term = new Terminal({
            fontFamily: token("font-family-code"),
            fontSize: Number.parseFloat(token("text-size-2")),
            cursorBlink: true,
            allowProposedApi: true,
            linkHandler: { activate: (_event, address) => open(address) },
            theme: colors().theme,
        });
        this.term.loadAddon(this.fit);
        this.term.loadAddon(this.search);
        this.term.loadAddon(new WebLinksAddon((_event, address) => open(address)));
        this.term.attachCustomKeyEventHandler((event) => this.onKey(event));

        // xterm sends its own answers to a program the way it sends what's typed. Only its core tells
        // them apart, and only one window may answer.
        const core = (this.term as any)._core.coreService;
        if (!core?.onUserInput) throw new Error("this xterm doesn't say what was typed");
        let typed = false;
        this.offs.push(core.onUserInput(() => (typed = true)).dispose);
        this.term.onData((data) => {
            const own = !typed && data !== "\x1b[I" && data !== "\x1b[O";
            typed = false;
            if (own && !this.past) wire.message({ is: "answer", stream, text: data });
            else if (!own) wire.stream(stream, bytesOf(this.turn(data)));
        });
        this.term.onBinary((data) => wire.stream(stream, Uint8Array.from(data, (c) => c.charCodeAt(0))));

        // Where a shell says its prompts and its commands' output are. It can say it twice, once by
        // itself and once as Paperboard has it do.
        this.term.parser.registerOscHandler(133, (data) => {
            const here = this.term.registerMarker(0);
            // A program with a screen of its own has no lines to come back to
            if (!here || this.term.buffer.active.type === "alternate") return true;
            if (data[0] === "A") {
                this.prompts = this.prompts.filter((prompt) => prompt.line >= 0 && prompt.line < here.line);
                this.prompts.push(here);
            } else if (data[0] === "C") {
                this.started ??= here;
            } else if (data[0] === "D" && this.started) {
                this.output = [this.started, here];
                this.started = undefined;
            }
            return true;
        });

        const theme = new MutationObserver(() => {
            const next = colors();
            this.term.options.theme = next.theme;
            this.found = next.found;
        });
        theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-paperui-theme"], subtree: true });
        const room = new ResizeObserver(() => this.ask());
        room.observe(this.host);
        this.host.addEventListener("paste", this.onPaste, true);
        this.offs.push(() => theme.disconnect(), () => room.disconnect());
    }

    /** Its element is in the page: it can be measured now. */
    shown() {
        if (this.term.element) return this.ask();
        this.term.open(this.host);
        const { fontSize, fontFamily } = this.term.options;
        this.ask();
        // Cells measured before the font was here have another size
        document.fonts.load(`${fontSize}px ${fontFamily}`).then(
            () => {
                this.term.options.fontFamily = "monospace";
                this.term.options.fontFamily = fontFamily;
                this.ask();
            },
            (error) => showError("Paper Code", error),
        );
    }

    /** Asks for as large a screen as there's room for. `again` on a new connection, which knows nothing of it. */
    ask(again = false) {
        if (!this.term.element || !this.host.clientWidth || !this.host.clientHeight) return;
        const size = this.fit.proposeDimensions();
        if (!size || !Number.isFinite(size.cols) || !Number.isFinite(size.rows)) return;
        const asked = `${size.cols} ${size.rows}`;
        if (asked === this.asked && !again) return;
        this.asked = asked;
        this.wire.message({ is: "resize", stream: this.stream, cols: size.cols, rows: size.rows });
    }

    /** The size it prints at from here on. */
    size(cols: number, rows: number, past: boolean) {
        // In turn with what was printed before
        this.term.write("", () => {
            if (past && !this.past) {
                this.term.reset();
                this.prompts = [];
                this.started = this.output = undefined;
            }
            this.past = past;
            this.term.resize(cols, rows);
        });
    }

    print(bytes: Uint8Array) {
        this.term.write(bytes, () => {
            this.undrawn += bytes.length;
            if (this.telling) return;
            this.telling = true;
            setTimeout(() => {
                this.telling = false;
                this.wire.message({ is: "drawn", stream: this.stream, bytes: this.undrawn });
                this.undrawn = 0;
            }, 8);
        });
    }

    /** Whether it did. It says why when it didn't. */
    async copy(): Promise<boolean> {
        const text = this.term.getSelection();
        const why = !text ? "nothingSelected" : (await copyText(text)) ? undefined : "copyRefused";
        if (why) showError(say("paperui", "terminal.copyFailed"), say("paperui", `terminal.${why}`));
        return !why;
    }

    /** Copies what the last command that ended printed. */
    async copyOutput(): Promise<boolean> {
        const text = this.lastOutput();
        const why = text === undefined ? "noOutput" : (await copyText(text)) ? undefined : "outputRefused";
        if (why) showError(say("paperui", "terminal.copyOutputFailed"), say("paperui", `terminal.${why}`));
        return !why;
    }

    private lastOutput(): string | undefined {
        const [start, end] = this.output ?? [];
        if (!start || !end || start.line < 0) return;
        const lines: string[] = [];
        for (let at = start.line; at < end.line; at++) {
            const line = this.term.buffer.normal.getLine(at);
            if (line?.isWrapped && lines.length) lines.push(lines.pop() + line.translateToString(true));
            else lines.push(line?.translateToString(true) ?? "");
        }
        return lines.map((line) => line.trimEnd()).join("\n").trimEnd();
    }

    /** Scrolls to the prompt before the first line in view, or to the one after it. */
    jump(back = false) {
        const top = this.term.buffer.active.viewportY;
        const prompts = this.prompts.map((prompt) => prompt.line).filter((line) => line >= 0);
        const line = back ? prompts.findLast((line) => line < top) : prompts.find((line) => line > top);
        if (line !== undefined) this.term.scrollToLine(line);
        else if (!back) this.term.scrollToBottom();
    }

    paste(text: string) {
        const clean = safe(text);
        if (this.asks && !this.term.modes.bracketedPasteMode && /[\r\n]/.test(clean)) this.onAsk?.(clean);
        else this.term.paste(clean);
    }

    /** Pastes what's on the clipboard. */
    async pasteCopied() {
        this.term.focus();
        const text = await pasteText();
        if (text !== null) this.paste(text);
        else showError(say("paperui", "terminal.pasteFailed"), say("paperui", "terminal.clipboardUnreadable", { shortcut: pressed("V") }));
    }

    /** False when nothing matches. */
    find(words: string, back = false): boolean {
        const options = { decorations: this.found };
        return back ? this.search.findPrevious(words, options) : this.search.findNext(words, options);
    }

    endFind() {
        this.search.clearDecorations();
        this.term.clearSelection();
        this.term.focus();
    }

    dispose() {
        this.offs.forEach((off) => off());
        this.term.dispose();
        this.host.remove();
    }

    private onPaste = (event: ClipboardEvent) => {
        event.preventDefault();
        event.stopPropagation();
        this.paste(event.clipboardData?.getData("text/plain") ?? "");
    };

    private onKey(event: KeyboardEvent): boolean {
        if (event.type !== "keydown" || !((event.ctrlKey && event.shiftKey) || event.metaKey)) return true;
        if (event.code === "KeyC") this.copy();
        else if (event.code === "KeyF") this.onFind?.();
        else if (event.code === "ArrowUp") this.jump(true);
        else if (event.code === "ArrowDown") this.jump();
        else return true;
        event.preventDefault();
        return false;
    }
}
