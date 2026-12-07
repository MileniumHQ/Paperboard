import { onMount, onCleanup, createEffect, createMemo, on } from "solid-js";
import { Terminal, type IMarker } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { copyText, createLatest, pasteText, showError } from "@mileniumhq/paperui";
import { errorMessage } from "@mileniumhq/paperapi";
import { shellsOn, terminalOn } from "./client";
import { placeOf } from "./lib/placed";
import { shortcutLabel, terminalKeyAction, type TerminalKeyAction } from "./keys";
import { keyBytes, withModifiers, type Modifiers, type NamedKey } from "./lib/softKeys";
import { outputAfter, scrollbackText, type Scrollback } from "./lib/scrollback";
import { linkOpens, outputText, pasteRunsAtOnce, safePaste, promptTarget, type ScreenLine } from "./lib/screen";
import { onThemeChange, screenColors, token } from "./lib/theme";
import { writeRefusal, writeTerminal } from "./lib/terminalWrite";
import styles from "./Terminal.module.css";
import "@xterm/xterm/css/xterm.css";

/** what the panel can do with one session's screen */
export interface TerminalHandle {
    term: Terminal;
    focus(): void;
    /** pastes as typed, asking first when the paste would run at once */
    paste(text: string): Promise<void>;
    /** sends a key the phone's keyboard doesn't have, as the program running now reads it */
    sendKey(key: NamedKey): void;
    /** types text as the keyboard would, so a latched Ctrl or Alt applies to it */
    type(text: string): void;
    /** the last finished command's output; null before one has finished */
    lastOutput(): string | null;
    /** scrolls to the shell's previous or next prompt; false when there is none */
    jumpToPrompt(direction: -1 | 1): boolean;
    /** highlights matches and moves to the next or previous; false when nothing matches */
    find(query: string, direction: -1 | 1): boolean;
    clearFind(): void;
}

export const activeTerminals = new Map<string, TerminalHandle>();

// the command line an OSC 133 C mark carries (cmdline_url=, percent-encoded); "" when it carries none
function commandLine(params: string[]): string {
    const encoded = params.find((p) => p.startsWith("cmdline_url="))?.slice("cmdline_url=".length);
    if (!encoded) return "";
    try {
        return decodeURIComponent(encoded).trim();
    } catch (err) {
        // a line that isn't valid percent-encoding is one the shell didn't say: the tab goes by its program
        console.debug("[terminal] a running command's line wasn't valid percent-encoding:", err);
        return "";
    }
}

export async function copySelection(id: string) {
    const term = activeTerminals.get(id)?.term;
    const selection = term?.getSelection() || window.getSelection()?.toString() || "";
    if (!selection) throw new Error("Nothing is selected. Select text on the screen, then copy.");
    // copyText owns the async-clipboard-plus-fallback path, same as PaperCopyButton
    if (!(await copyText(selection))) throw new Error("The clipboard refused the selection.");
}

export async function pasteClipboard(id: string) {
    const handle = activeTerminals.get(id);
    // readText is denied unless the panel frame holds clipboard focus; the
    // context-menu click can leave focus on the menu, so focus the terminal
    // (and its helper textarea) before reading
    handle?.focus();
    const text = await pasteText();
    // null is unavailable, "" is an empty clipboard: neither writes to the shell
    if (text === null) {
        const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
        throw new Error(`The clipboard couldn't be read here. Paste with ${shortcutLabel("paste", mac)} instead.`);
    }
    if (!text) return;
    if (!handle) throw new Error("This terminal isn't open.");
    await handle.paste(text);
}

export interface TerminalComponentProps {
    /** the session's key: which computer it is on, and its id there */
    id: string;
    /** its computer answers; while it doesn't, the screen stays as it was and types nothing */
    connected: boolean;
    onContextMenu?: (e: MouseEvent | PointerEvent) => void;
    /** the screen took the keyboard */
    onFocus?: () => void;
    /** Ctrl and Alt latched by the key row, applied to the next key typed */
    modifiers?: () => Modifiers;
    /** the next key used up the latched modifiers */
    onModifiersUsed?: () => void;
    /** the shell printed while this screen was hidden */
    onActivity?: () => void;
    /** the shell rang the bell */
    onBell?: () => void;
    /**
     * The command the shell marked as running now, as typed ("" when it
     * didn't say the line), or null once it is back at its prompt. A shell
     * that marks nothing never says.
     */
    onRunning?: (command: string | null) => void;
    /** a shortcut for the panel (find) */
    onKeyAction?: (action: Exclude<TerminalKeyAction, null | "copy">) => void;
    /** this screen has the keyboard in its window: a paste from outside the screen lands here */
    focused: boolean;
    /** asks whether a paste that would run at once should go; resolves true to paste */
    confirmPaste: (text: string) => Promise<boolean>;
}

export function TerminalComponent(props: TerminalComponentProps) {
    let containerRef!: HTMLDivElement;

    onMount(() => {
        const colors = screenColors();

        const openLink = (uri: string) => {
            if (!linkOpens(uri)) {
                showError("Couldn't open the link", `${uri} isn't a web address. Links open when they start with https://, or http:// on this computer.`);
                return;
            }
            window.open(uri, "_blank", "noopener,noreferrer");
        };

        const term = new Terminal({
            fontFamily: token("font-family-code"),
            fontSize: Number.parseFloat(token("text-size-2")),
            cursorBlink: true,
            allowProposedApi: true,
            // links a program prints as links (OSC 8), such as ls --hyperlink
            linkHandler: { activate: (_event, uri) => openLink(uri) },
            theme: colors.theme,
        });
        const fitAddon = new FitAddon();
        term.loadAddon(fitAddon);
        const search = new SearchAddon();
        term.loadAddon(search);
        // addresses printed as text
        term.loadAddon(new WebLinksAddon((_event, uri) => openLink(uri)));
        term.open(containerRef);

        // The shell's marks (see the daemon's shell integration): where each
        // prompt starts, and where each command's output starts and ends. A
        // mark can come twice (fish marks its own prompts too); the second
        // changes nothing.
        let prompts: IMarker[] = [];
        let commands: { start: IMarker; end?: IMarker }[] = [];
        const live = (marker: IMarker) => !marker.isDisposed && marker.line >= 0;
        // the shell marked a prompt and hasn't started a command since
        let atPrompt = false;
        // the command it marked as started and not yet ended
        let running: string | null = null;
        term.parser.registerOscHandler(133, (data) => {
            const [kind, ...params] = data.split(";");
            if (kind === "A") atPrompt = true;
            else if (kind === "C") atPrompt = false;
            // a second mark of the same command (fish marks its own) keeps the line the other said
            if (kind === "C") running = commandLine(params) || running || "";
            else if (kind === "A" || kind === "D") running = null;
            if (kind === "A" || kind === "C" || kind === "D") props.onRunning?.(running);
            if (kind === "A") {
                prompts = prompts.filter(live);
                const marker = term.registerMarker(0);
                if (marker && prompts.some((p) => p.line === marker.line)) marker.dispose();
                else if (marker) prompts.push(marker);
            } else if (kind === "C") {
                commands = commands.filter((c) => live(c.start));
                const open = commands.at(-1);
                if (open && !open.end) return true;
                const marker = term.registerMarker(0);
                if (marker) commands.push({ start: marker });
            } else if (kind === "D") {
                const open = commands.at(-1);
                if (open && !open.end) open.end = term.registerMarker(0);
            }
            return true;
        });
        // The history written back after a reload, at the sizes it was printed
        // at. It holds bells that rang long ago: only a bell rung now is news.
        // It holds a program's old questions to the terminal too (vim asks for
        // its colors): their answers are for a program long gone, and never
        // reach the shell. The screen fits to its box once it is all written.
        let replaying = false;
        term.onBell(() => {
            if (!replaying) props.onBell?.();
        });

        let searchDecorations = colors.search;
        // the app's theme switched: the screen takes the new colors, and so do the matches it highlights
        const offTheme = onThemeChange(() => {
            const next = screenColors();
            term.options.theme = next.theme;
            searchDecorations = next.search;
        });

        // the pty follows the screen: a resize the daemon refused is said
        // once, and sent again on the next fit. Until the session is open its
        // size goes with the open, so a resize never races the shell starting
        let opened = false;
        let sentCols = 0;
        let sentRows = 0;
        let refused = "";
        const shown = () => containerRef.clientWidth > 0 && containerRef.clientHeight > 0;
        const fit = () => {
            // a hidden tab has no size to fit to; it fits when it is shown
            if (replaying || !shown()) return;
            fitAddon.fit();
            if (!opened || !props.connected) return;
            const { cols, rows } = term;
            if (cols === sentCols && rows === sentRows) return;
            const { computer, session } = placeOf(props.id);
            terminalOn(computer).calls
                .resizeTab({ id: session, cols, rows })
                .then(() => {
                    sentCols = cols;
                    sentRows = rows;
                    refused = "";
                })
                .catch((err) => {
                    if (refused === `${cols}x${rows}`) return;
                    refused = `${cols}x${rows}`;
                    showError("Couldn't send the screen size", `The shell didn't take this screen's size, so long lines may wrap wrong: ${errorMessage(err)}`);
                });
        };
        let disposed = false;
        // fit before attach so the pty starts at its real size
        fit();
        // The code font loads when something first draws with it, so the cells were measured with the fallback
        // until then: measure again once it is in, and fit to the true cell size.
        const codeFont = `${term.options.fontSize}px ${term.options.fontFamily}`;
        if (!document.fonts.check(codeFont)) {
            document.fonts.load(codeFont).then(
                () => {
                    if (disposed) return;
                    // xterm measures a cell when its font option changes, so the option is set again
                    const family = term.options.fontFamily;
                    term.options.fontFamily = "monospace";
                    term.options.fontFamily = family;
                    fit();
                },
                (err) => {
                    if (!disposed) showError("Couldn't load the code font", err);
                },
            );
        }
        const resizeObserver = new ResizeObserver(fit);
        resizeObserver.observe(containerRef);

        term.attachCustomKeyEventHandler((arg) => {
            // paste is left to the native paste event (see keys.ts)
            const action = terminalKeyAction(arg);
            if (!action) return true;
            if (action === "copy") {
                copySelection(props.id).catch((err) => showError("Couldn't copy", err));
            } else if (action === "previous-prompt" || action === "next-prompt") {
                handle.jumpToPrompt(action === "previous-prompt" ? -1 : 1);
            } else {
                props.onKeyAction?.(action);
            }
            arg.preventDefault();
            return false;
        });

        let disconnect: (() => void) | null = null;
        // the latest connect; an older one's late answer is ignored
        const attempt = createLatest();
        // set while the session is not usable: the next keypress opens it
        // again instead of typing into a shell that does not exist
        let stopped = false;
        const stop = (line: string, action: string) => {
            if (stopped) return;
            stopped = true;
            term.write(`\r\n\x1b[31m${line}\x1b[0m\r\n${action}\r\n`);
        };
        const hidden = () => containerRef.getClientRects().length === 0;
        const connect = () => {
            const { computer, session } = placeOf(props.id);
            const shells = shellsOn(computer);
            const current = attempt();
            stopped = false;
            opened = false;
            disconnect?.();
            term.reset();
            replaying = false;
            prompts = [];
            commands = [];
            running = null;
            props.onRunning?.(null);
            // output that arrives while the scrollback is on its way waits
            // here, then joins it without repeating what the scrollback holds
            let pending: string[] | null = [];
            const offData = shells.onData(session, (data) => {
                if (pending) pending.push(data);
                else term.write(data);
                if (hidden()) props.onActivity?.();
            });
            const offExit = shells.onExit(session, (code) => {
                // nothing runs in a shell that is gone
                running = null;
                props.onRunning?.(null);
                stop(`This shell exited${code ? ` with code ${code}` : ""}.`, "Press any key to start a new one.");
            });
            disconnect = () => {
                offData();
                offExit();
            };
            // a hidden screen has no size of its own to give the shell; it gives one when it is shown
            const size = shown() ? { cols: term.cols, rows: term.rows } : {};
            terminalOn(computer).calls
                .openTab({ id: session, ...size })
                .then((scrollback) => {
                    if (!current()) return;
                    opened = true;
                    sentCols = size.cols ?? 0;
                    sentRows = size.rows ?? 0;
                    replay(scrollback, current, () => {
                        if (!current()) return;
                        // what the shell printed while the history was on its way, at the size it is now
                        term.write(outputAfter(scrollbackText(scrollback), pending!));
                        pending = null;
                        // the screen may have changed size while it opened
                        fit();
                    });
                })
                .catch((err) => {
                    if (!current()) return;
                    pending = null;
                    // the shell could not start, or the computer is unreachable
                    console.error("[terminal] could not open session:", err);
                    stop(`Could not open this terminal: ${errorMessage(err)}`, "Press any key to try again.");
                });
        };
        // Writes the history run by run, each at the size it was printed at,
        // as the live screen took them: a line a shell drew for one width
        // lands where it drew it, and reflows as the live one did.
        const replay = (scrollback: Scrollback, current: () => boolean, done: () => void) => {
            replaying = true;
            let next = 0;
            const step = () => {
                if (!current()) return;
                const run = scrollback[next++];
                if (!run) {
                    replaying = false;
                    done();
                    return;
                }
                if (run.cols && run.rows && (run.cols !== term.cols || run.rows !== term.rows)) term.resize(run.cols, run.rows);
                term.write(run.text, step);
            };
            step();
        };
        // a keystroke the daemon refused means the session is gone: say so,
        // and let the next key reconnect instead of typing into nothing
        const send = (data: string) => {
            // nothing is kept for a computer that isn't there: the panel says it's away
            if (!props.connected) return;
            if (stopped) {
                connect();
                return;
            }
            // an oversized paste is refused whole, and the session is fine
            const refusal = writeRefusal(data);
            if (refusal) {
                showError("Couldn't paste", refusal);
                return;
            }
            const { computer, session } = placeOf(props.id);
            writeTerminal(shellsOn(computer), session, data).catch((err) => {
                console.error("[terminal] write failed:", err);
                stop(`Lost this terminal: ${errorMessage(err)}`, "Press any key to try again.");
            });
        };
        term.onData((data) => {
            if (replaying) return;
            const typed = withModifiers(data, props.modifiers?.() ?? { ctrl: false, alt: false });
            if (typed.consumed) props.onModifiersUsed?.();
            send(typed.data);
        });

        const handle: TerminalHandle = {
            term,
            focus: () => term.focus(),
            sendKey: (key) => {
                const mods = props.modifiers?.() ?? { ctrl: false, alt: false };
                // user input, so it reaches the shell the way a typed key does
                term.input(keyBytes(key, term.modes.applicationCursorKeysMode, mods), true);
                props.onModifiersUsed?.();
            },
            type: (text) => term.input(text, true),
            paste: async (copied) => {
                const text = safePaste(copied);
                if (pasteRunsAtOnce(text, { atPrompt, bracketedPaste: term.modes.bracketedPasteMode }) && !(await props.confirmPaste(text))) return;
                // as the keyboard pastes: bracketed when the shell asked for it
                term.paste(text);
                term.focus();
            },
            lastOutput: () => {
                const done = [...commands].reverse().find((c) => c.end && live(c.start) && live(c.end));
                if (!done) return null;
                const buffer = term.buffer.active;
                const lines: ScreenLine[] = [];
                for (let y = done.start.line; y < done.end!.line; y++) {
                    const line = buffer.getLine(y);
                    if (line) lines.push({ text: line.translateToString(true), wrapped: line.isWrapped });
                }
                return outputText(lines);
            },
            jumpToPrompt: (direction) => {
                const line = promptTarget(prompts.filter(live).map((p) => p.line), term.buffer.active.viewportY, direction);
                if (line === null) {
                    if (direction > 0) term.scrollToBottom();
                    return false;
                }
                term.scrollToLine(line);
                return true;
            },
            find: (query, direction) =>
                direction > 0
                    ? search.findNext(query, { decorations: searchDecorations })
                    : search.findPrevious(query, { decorations: searchDecorations }),
            clearFind: () => {
                search.clearDecorations();
                term.clearSelection();
            },
        };
        activeTerminals.set(props.id, handle);

        // A paste that would run commands as it lands is asked about first,
        // and one with control characters loses them.
        // Taken before xterm's own listener (on its textarea, inside this
        // element) can see it.
        const onPasteHere = (ev: ClipboardEvent) => {
            const text = ev.clipboardData?.getData("text/plain");
            if (!text || (safePaste(text) === text && !pasteRunsAtOnce(text, { atPrompt, bracketedPaste: term.modes.bracketedPasteMode }))) return;
            ev.preventDefault();
            ev.stopPropagation();
            handle.paste(text).catch((err) => showError("Couldn't paste", err));
        };
        containerRef.addEventListener("paste", onPasteHere, true);

        // A native paste with focus outside xterm (for example the context
        // menu item) never reaches xterm's own paste listener. Route it here,
        // but let xterm own pastes inside its element so nothing is written
        // twice.
        const onPaste = (ev: ClipboardEvent) => {
            // every tab stays mounted; only the focused screen may answer a
            // paste delivered outside xterm, or another one would also write
            if (hidden() || !props.focused) return;
            if (containerRef.contains(ev.target as Node | null)) return;
            const text = ev.clipboardData?.getData("text/plain");
            if (!text) return;
            ev.preventDefault();
            handle.paste(text).catch((err) => showError("Couldn't paste", err));
        };
        document.addEventListener("paste", onPaste);

        const onFocusIn = () => props.onFocus?.();
        containerRef.addEventListener("focusin", onFocusIn);

        // opened once its computer answers, and again each time it is back
        const connected = createMemo(() => props.connected);
        createEffect(
            on([() => props.id, connected], ([, now]) => {
                if (now) connect();
                // what an open still out answers now says nothing: the panel says the computer is away
                else {
                    if (!opened) attempt();
                    disconnect?.();
                    disconnect = null;
                }
            }),
        );

        onCleanup(() => {
            disposed = true;
            document.removeEventListener("paste", onPaste);
            containerRef.removeEventListener("paste", onPasteHere, true);
            containerRef.removeEventListener("focusin", onFocusIn);
            resizeObserver.disconnect();
            offTheme();
            disconnect?.();
            activeTerminals.delete(props.id);
            // Sessions are service-owned and survive UI reloads; only the
            // local renderer is disposed here.
            term.dispose();
        });
    });

    // xterm measures its parent to fit, so the padding sits outside it. A tap
    // anywhere on the screen, padding included, takes the keyboard; the
    // click is the gesture a phone allows to raise its on-screen keyboard
    // (a scroll or a long press never becomes a click).
    return (
        <div
            class={styles.screen}
            onClick={() => activeTerminals.get(props.id)?.focus()}
            onContextMenu={(e) => {
                e.preventDefault();
                props.onFocus?.();
                props.onContextMenu?.(e);
            }}
        >
            <div ref={containerRef} class={styles.fit} />
        </div>
    );
}

export default TerminalComponent;
