import styles from "./index.module.css";
import { createEffect, createSignal, For, on, onCleanup, onMount, untrack, type JSX } from "solid-js";
import { ansiColor, sameLook, type AnsiLook, type AnsiShade } from "./ansi";
import { t } from "../../lang";
import { PaperButton } from "../PaperButton";
import { PaperFlex } from "../../templates/PaperFlex";
import { PaperSwatch } from "../PaperSwatch";
import { fromCells, lookOf, replaceCells, toCells, type Cell } from "./cells";
import { draw, offsetAt, placeAt, read } from "./dom";

export { ansiStyle, readAnsi, writeAnsi, type AnsiLook, type AnsiShade, type AnsiText } from "./ansi";

export interface PaperStyledColor extends AnsiShade {
    name: string;
}

export type PaperStyledFormat = "bold" | "italic" | "underline" | "strikethrough" | "hidden";

export interface PaperStyledInputProps {
    /** The text, with ANSI codes for its looks. It is taken over when it changes. */
    value: string;
    /** Called with the text at each change. */
    onInput?: (value: string) => void;
    /** What it is for, to a screen reader. */
    label?: string;
    /** The most lines. Without it there can be any number. */
    lines?: number;
    /** The most characters, without line breaks. */
    maxLength?: number;
    colors?: readonly PaperStyledColor[];
    /** What words without a color have, as one of `colors`. */
    defaultColor?: string;
    /** The looks it offers besides colors: all but `hidden`, which shows the place of words and not what they say. */
    formats?: readonly PaperStyledFormat[];
    autofocus?: boolean;
}

const FORMATS: readonly (readonly [PaperStyledFormat, icon: string, title: () => string])[] = [
    ["bold", "format_bold", () => t("styledInput.bold")],
    ["italic", "format_italic", () => t("styledInput.italic")],
    ["underline", "format_underlined", () => t("styledInput.underline")],
    ["strikethrough", "format_strikethrough", () => t("styledInput.strikethrough")],
    ["hidden", "blur_on", () => t("styledInput.hidden")],
];

/** What the browser calls them, in an input event, and with Ctrl or Cmd. */
const ASKED: Record<string, PaperStyledFormat> = { formatBold: "bold", formatItalic: "italic", formatUnderline: "underline", formatStrikeThrough: "strikethrough" };
const KEYS: Record<string, PaperStyledFormat> = { b: "bold", i: "italic", u: "underline" };

const UNDONE = 100;

type State = { cells: Cell[]; start: number; end: number };

/** Text whose words can look different, with what gives them their looks above. */
export function PaperStyledInput(props: PaperStyledInputProps) {
    let root!: HTMLDivElement;
    let cells: Cell[] = [];
    let said = "";
    // a look picked with nothing selected, for what is typed next at that place
    let next: { look: AnsiLook; at: number } | undefined;
    // where the word ends that is being typed: all of it is undone at once
    let typing: number | undefined;
    let last: [start: number, end: number] | undefined;
    let pressed = false;
    let undo: State[] = [];
    let redo: State[] = [];
    const [look, setLook] = createSignal<AnsiLook>({}, { equals: sameLook });

    const selection = (): [start: number, end: number] | undefined => {
        const own = getSelection();
        if (!own?.anchorNode || !own.focusNode || !root.contains(own.anchorNode) || !root.contains(own.focusNode)) return undefined;
        const [one, other] = [offsetAt(root, own.anchorNode, own.anchorOffset), offsetAt(root, own.focusNode, own.focusOffset)];
        return one < other ? [one, other] : [other, one];
    };

    const refresh = () => {
        const range = selection();
        if (!range) return;
        last = range;
        if (next && (range[0] !== next.at || range[1] !== next.at)) next = undefined;
        setLook(next?.look ?? lookOf(cells, ...range));
    };

    const show = (state: State) => {
        cells = state.cells;
        draw(root, cells, props.colors, props.defaultColor);
        const [from, to] = [placeAt(root, state.start), placeAt(root, state.end)];
        getSelection()?.setBaseAndExtent(...from, ...to);
        refresh();
        said = fromCells(cells);
        props.onInput?.(said);
    };

    const change = (now: State, joins = false) => {
        if (!joins) {
            const [start, end] = selection() ?? [0, 0];
            undo = [...undo, { cells, start, end }].slice(-UNDONE);
            redo = [];
        }
        typing = undefined;
        show(now);
    };

    const back = (undoes: boolean) => {
        const [from, to] = undoes ? [undo, redo] : [redo, undo];
        const state = from.pop();
        if (!state) return;
        const [start, end] = selection() ?? [0, 0];
        to.push({ cells, start, end });
        typing = undefined;
        show(state);
    };

    const turn = (turned: (look: AnsiLook) => AnsiLook) => {
        const range = selection();
        if (!range) return;
        const [start, end] = range;
        if (start === end) {
            next = { look: turned(look()), at: start };
            return setLook(next.look);
        }
        change({ cells: cells.map((cell, at) => (at >= start && at < end && cell.text !== "\n" ? { ...cell, look: turned(cell.look) } : cell)), start, end });
    };

    const offers = (format: PaperStyledFormat) => props.formats?.includes(format) ?? format !== "hidden";

    const turnFormat = (format: PaperStyledFormat) => {
        if (!offers(format)) return;
        const on = !look()[format] || undefined;
        turn((own) => ({ ...own, [format]: on }));
    };

    const insert = (start: number, end: number, text: string) => {
        const own = next?.look ?? (start < end ? cells[start]!.look : lookOf(cells, start));
        next = undefined;
        // a look of its own stays, and what has none takes the one here
        const added = toCells(text.replace(/\r\n?/g, "\n")).map((cell) => (sameLook(cell.look, {}) ? { ...cell, look: own } : cell));
        const joins = start === end && start === typing && !/\s$/.test(text);
        const now = replaceCells(cells, start, end, added, props);
        change({ cells: now.cells, start: now.caret, end: now.caret }, joins);
        typing = now.caret;
    };

    // every change goes through the cells, so the element only ever has what they say
    const onBeforeInput = (event: InputEvent) => {
        if (event.isComposing || event.inputType === "insertCompositionText") return;
        event.preventDefault();
        const kind = event.inputType;
        if (kind === "historyUndo" || kind === "historyRedo") return back(kind === "historyUndo");
        if (ASKED[kind]) return turnFormat(ASKED[kind]);
        const target = event.getTargetRanges()[0];
        const range = target ? [offsetAt(root, target.startContainer, target.startOffset), offsetAt(root, target.endContainer, target.endOffset)] : selection();
        if (!range) return;
        const [start, end] = [Math.min(range[0]!, range[1]!), Math.max(range[0]!, range[1]!)];
        if (kind.startsWith("delete")) {
            if (start < end) change({ ...replaceCells(cells, start, end, [], props), start, end: start });
        } else if (kind === "insertParagraph" || kind === "insertLineBreak") {
            const full = cells.filter((cell, at) => cell.text === "\n" && (at < start || at >= end)).length + 1 >= (props.lines ?? Infinity);
            if (!full) insert(start, end, "\n");
        } else {
            const text = event.data ?? event.dataTransfer?.getData("text/plain");
            if (text) insert(start, end, text);
        }
    };

    // for browsers that don't send these as input events
    const onKeyDown = (event: KeyboardEvent) => {
        if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
        const key = event.key.toLowerCase();
        if (key === "z" || key === "y") back(key === "z" && !event.shiftKey);
        else if (KEYS[key] && !event.shiftKey) turnFormat(KEYS[key]);
        else return;
        event.preventDefault();
    };

    const onPointerDown = () => {
        pressed = true;
        for (const end of ["pointerup", "pointercancel"]) window.addEventListener(end, () => (pressed = false), { once: true });
    };

    // a press puts the caret where it is; any other way in, it's where it was left
    const onFocus = () => {
        if (pressed) return;
        const [start, end] = last ?? [cells.length, cells.length];
        requestAnimationFrame(() => document.activeElement === root && getSelection()?.setBaseAndExtent(...placeAt(root, start), ...placeAt(root, end)));
    };

    const onCompositionEnd = () => {
        const [start, end] = selection() ?? [cells.length, cells.length];
        const now = replaceCells([], 0, 0, read(root), props);
        change({ cells: now.cells, start: Math.min(start, now.caret), end: Math.min(end, now.caret) });
    };

    createEffect(
        on(
            () => props.value,
            (value) => {
                if (value === said) return;
                said = value;
                cells = toCells(value);
                [undo, redo, typing, next, last] = [[], [], undefined, undefined, undefined];
                draw(root, cells, props.colors, props.defaultColor);
                if (document.activeElement === root) getSelection()?.collapse(...placeAt(root, cells.length));
                setLook(lookOf(cells, cells.length));
            },
        ),
    );
    onMount(() => {
        if (untrack(() => props.autofocus)) root.focus({ preventScroll: true });
        document.addEventListener("selectionchange", refresh);
        onCleanup(() => document.removeEventListener("selectionchange", refresh));
    });

    // what's pressed doesn't take the selection
    const stay = (event: MouseEvent) => event.preventDefault();
    const tool = (title: string, pressed: () => boolean | undefined, onClick: () => void, children: () => JSX.Element) => (
        <PaperButton size="tiny" icon title={title} aria-label={title} aria-pressed={pressed()} onMouseDown={stay} onClick={onClick}>
            {children()}
        </PaperButton>
    );
    return (
        <PaperFlex direction="column" gap="half" fullWidth>
            <PaperFlex direction="row" gap="onefourth" align="center" wrap class={styles.palette}>
                <For each={FORMATS.filter(([format]) => offers(format))}>
                    {([format, icon, title]) => tool(title(), () => !!look()[format], () => turnFormat(format), () => icon)}
                </For>
                {tool(t("styledInput.clear"), () => undefined, () => turn(() => ({})), () => "format_clear")}
                <For each={props.colors}>
                    {(own) =>
                        tool(own.name, () => look().color === own.color, () => turn((before) => ({ ...before, color: own.color })), () => (
                            <PaperSwatch color={ansiColor(own.color, props.colors)} />
                        ))
                    }
                </For>
            </PaperFlex>
            <div
                ref={root}
                role="textbox"
                aria-multiline={props.lines !== 1}
                aria-label={props.label}
                contentEditable
                autofocus={props.autofocus}
                spellcheck={false}
                class={styles.editable}
                style={{ "--paper-styled-input-lines": props.lines ?? 3 }}
                onBeforeInput={onBeforeInput}
                onKeyDown={onKeyDown}
                onPointerDown={onPointerDown}
                onFocus={onFocus}
                onCompositionEnd={onCompositionEnd}
            />
        </PaperFlex>
    );
}
