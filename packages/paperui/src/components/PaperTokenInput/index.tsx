// A text field whose text can hold tokens: named things shown in place, such
// as a value a page fills in. A token is one character of the text. The
// browser moves the caret and selects as it does in any text (a token is an
// uneditable inline element, which it steps over whole), and every edit it
// asks for (typing, deleting, pasting, undoing) is applied to the token text
// here and drawn again, so the field never holds anything but text and
// tokens. Typing `{` opens a list of the tokens to put in.
import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show } from "solid-js";
import { PaperIcon } from "../PaperIcon";
import { PaperPopover } from "../PaperPopover";
import { cx } from "../../utils/cx";
import { getVarCss } from "../../utils/theme";
import type { PaperColor } from "../../types";
import { t } from "../../lang";
import { isInToken, offsetOf, pointAt, readTokens, renderTokens } from "./dom";
import {
    findTokenTrigger,
    normalizeTokens,
    parseTokenText,
    sliceTokens,
    spliceTokens,
    tokensEqual,
    tokensToPlainText,
    tokenTextLength,
    type PaperTokenSegment,
    type PaperTokenText,
    type TokenTrigger,
} from "./tokens";
import inputStyles from "../PaperInput/index.module.css";
import styles from "./index.module.css";

export * from "./tokens";

/** A token the `{` list offers. */
export interface PaperTokenOption {
    /** what the text stores */
    token: string;
    /** what the token shows; the token itself when left out */
    label?: string;
    /** a word beside it in the list, such as its kind */
    description?: string;
    icon?: string;
}

export interface PaperTokenInputProps {
    value: readonly PaperTokenSegment[];
    /** Each edit, as the whole new text. */
    onChange: (value: PaperTokenText) => void;
    /** The tokens `{` offers. A token in the text that isn't one of them is drawn as missing. */
    options: readonly PaperTokenOption[];
    /** The field's name, in a notch of its border as PaperInput's. */
    label?: string;
    placeholder?: string;
    /** Enter starts a new line. Without it the text is one line, wrapped to the field's width. */
    multiline?: boolean;
    fullWidth?: boolean;
    disabled?: boolean;
    /** The tokens' color. Default "primary". */
    color?: PaperColor;
    /** What the `{` list says when there are no options. */
    emptyText?: string;
    /** The `{` list's accessible name. */
    listLabel?: string;
    id?: string;
    class?: string;
    "aria-label"?: string;
    "aria-describedby"?: string;
}

/** The clipboard form other token fields read back; plain text goes along for everything else. */
const CLIPBOARD_TYPE = "application/x-paper-tokens+json";
/** Edits of one kind this close together undo as one, the way typing does in any field. */
const MERGE_MS = 1000;
const HISTORY_LIMIT = 200;

type EditKind = "type" | "delete" | "other";
interface Snapshot {
    value: PaperTokenText;
    anchor: number;
    focus: number;
}

export function PaperTokenInput(props: PaperTokenInputProps) {
    let editor!: HTMLDivElement;
    let box!: HTMLDivElement;

    const uid = createUniqueId();
    const fieldId = () => props.id ?? `paper-token-input-${uid}`;
    const labelId = `paper-token-input-label-${uid}`;
    const listId = `paper-token-input-list-${uid}`;
    const optionId = (index: number) => `paper-token-input-option-${uid}-${index}`;

    // the text as shown; the parent hears every change
    let text: PaperTokenText = normalizeTokens(props.value);
    const [empty, setEmpty] = createSignal(text.length === 0);
    const [composing, setComposing] = createSignal(false);

    const known = createMemo(() => new Map(props.options.map((option) => [option.token, option])));

    // ─── Drawing ──────────────────────────────────────────────────────────

    const tokenTitle = (token: string) => (known().has(token) ? "" : t("tokenInput.missing", { name: token }));
    const paintToken = (element: HTMLElement, token: string) => {
        const option = known().get(token);
        element.className = cx(styles.token, option ? "" : styles.missing);
        element.textContent = option?.label ?? token;
        const title = tokenTitle(token);
        if (title) element.title = title;
        else element.removeAttribute("title");
    };
    const makeToken = (token: string) => {
        const element = document.createElement("span");
        paintToken(element, token);
        return element;
    };

    const draw = () => {
        renderTokens(editor, text, makeToken);
        setEmpty(text.length === 0);
    };

    // a token whose option comes or goes, or is renamed, is painted again where it is
    createEffect(
        on(
            known,
            () => {
                for (const element of editor.querySelectorAll<HTMLElement>(`.${styles.token}`)) {
                    const token = element.dataset.paperToken;
                    if (token !== undefined) paintToken(element, token);
                }
            },
            { defer: true },
        ),
    );

    // ─── Selection ────────────────────────────────────────────────────────

    const focused = () => document.activeElement === editor;
    /** The selection as offsets, while it is in the field. */
    const selection = (): { anchor: number; focus: number } | null => {
        const sel = document.getSelection();
        if (!sel || !sel.anchorNode || !sel.focusNode) return null;
        if (!editor.contains(sel.anchorNode) || !editor.contains(sel.focusNode)) return null;
        return { anchor: offsetOf(editor, sel.anchorNode, sel.anchorOffset), focus: offsetOf(editor, sel.focusNode, sel.focusOffset) };
    };
    const select = (anchor: number, focus = anchor) => {
        const sel = document.getSelection();
        if (!sel) return;
        const a = pointAt(editor, anchor);
        const f = pointAt(editor, focus);
        sel.setBaseAndExtent(a.node, a.offset, f.node, f.offset);
    };
    const ordered = (range: { anchor: number; focus: number }) => [Math.min(range.anchor, range.focus), Math.max(range.anchor, range.focus)] as const;

    // ─── History ──────────────────────────────────────────────────────────

    let undoStack: Snapshot[] = [];
    let redoStack: Snapshot[] = [];
    let lastEdit: { kind: EditKind; at: number } | null = null;

    const remember = (kind: EditKind, before: { anchor: number; focus: number }) => {
        const now = Date.now();
        const merges = kind !== "other" && lastEdit?.kind === kind && now - lastEdit.at < MERGE_MS;
        if (!merges) {
            undoStack.push({ value: text, ...before });
            if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
        }
        redoStack = [];
        lastEdit = { kind, at: now };
    };
    const restore = (from: Snapshot[], to: Snapshot[]) => {
        const snapshot = from.pop();
        if (!snapshot) return;
        const now = selection() ?? { anchor: tokenTextLength(text), focus: tokenTextLength(text) };
        to.push({ value: text, ...now });
        lastEdit = null;
        text = snapshot.value;
        draw();
        select(snapshot.anchor, snapshot.focus);
        props.onChange(text);
        updateTrigger();
    };
    const undo = () => restore(undoStack, redoStack);
    const redo = () => restore(redoStack, undoStack);

    // ─── Editing ──────────────────────────────────────────────────────────

    /** Replaces from..to with `insert` and puts the caret after it. */
    const edit = (from: number, to: number, insert: readonly PaperTokenSegment[], kind: EditKind) => {
        const before = selection() ?? { anchor: from, focus: to };
        const next = spliceTokens(text, from, to, insert);
        const caret = from + tokenTextLength(normalizeTokens(insert));
        if (tokensEqual(next, text)) {
            select(caret);
            return;
        }
        remember(kind, before);
        text = next;
        draw();
        select(caret);
        props.onChange(text);
        updateTrigger();
    };

    /** Text from outside, as the field takes it: one line unless it is multiline. */
    const plain = (raw: string) => {
        const lines = raw.replace(/\r\n?/g, "\n");
        return props.multiline ? lines : lines.replace(/\n+/g, " ");
    };
    const fitted = (segments: PaperTokenText) => normalizeTokens(segments.map((segment) => ("text" in segment ? { text: plain(segment.text) } : segment)));

    /** The range an input event edits: what the browser says it targets, else the selection. */
    const targetOf = (e: InputEvent): readonly [number, number] | null => {
        const range = e.getTargetRanges?.()[0];
        if (range && editor.contains(range.startContainer) && editor.contains(range.endContainer)) {
            const start = offsetOf(editor, range.startContainer, range.startOffset);
            const end = offsetOf(editor, range.endContainer, range.endOffset);
            return [Math.min(start, end), Math.max(start, end)];
        }
        const sel = selection();
        return sel ? ordered(sel) : null;
    };

    const onBeforeInput = (e: InputEvent) => {
        // composition draws its own text; it is read back when it ends
        if (e.isComposing || e.inputType === "insertCompositionText") return;
        e.preventDefault();
        if (props.disabled) return;
        if (e.inputType === "historyUndo") return undo();
        if (e.inputType === "historyRedo") return redo();
        const target = targetOf(e);
        if (!target) return;
        let [from, to] = target;
        switch (e.inputType) {
            case "insertText":
            case "insertReplacementText": {
                const typed = e.data ?? e.dataTransfer?.getData("text/plain") ?? "";
                return edit(from, to, [{ text: plain(typed) }], e.inputType === "insertText" ? "type" : "other");
            }
            case "insertLineBreak":
            case "insertParagraph":
                if (props.multiline) edit(from, to, [{ text: "\n" }], "other");
                return;
            default:
                if (!e.inputType.startsWith("delete") || e.inputType === "deleteByDrag") return;
                // a browser that names no range deletes the character beside the caret
                if (from === to && !e.getTargetRanges?.().length) {
                    if (e.inputType.endsWith("Backward")) from = Math.max(0, from - 1);
                    else to = Math.min(tokenTextLength(text), to + 1);
                }
                if (from !== to) edit(from, to, [], "delete");
        }
    };

    // an edit the browser made itself (composition) is read back from the screen
    let beforeComposition: { anchor: number; focus: number } | null = null;
    const readBack = () => {
        const next = readTokens(editor);
        const sel = selection();
        if (!tokensEqual(next, text)) {
            remember("other", beforeComposition ?? sel ?? { anchor: 0, focus: 0 });
            text = next;
            props.onChange(text);
        }
        beforeComposition = null;
        // the browser may have split or wrapped text: draw it as the field would
        draw();
        if (sel && focused()) select(sel.anchor, sel.focus);
        updateTrigger();
    };

    const onInput = (e: InputEvent) => {
        if (e.isComposing || composing()) return;
        readBack();
    };

    const onCompositionStart = () => {
        beforeComposition = selection();
        setComposing(true);
        setTrigger(null);
    };
    const onCompositionEnd = () => {
        setComposing(false);
        readBack();
    };

    // ─── Clipboard ────────────────────────────────────────────────────────

    const copySelection = (e: ClipboardEvent): readonly [number, number] | null => {
        const sel = selection();
        if (!sel || sel.anchor === sel.focus || !e.clipboardData) return null;
        e.preventDefault();
        const [from, to] = ordered(sel);
        const piece = sliceTokens(text, from, to);
        e.clipboardData.setData("text/plain", tokensToPlainText(piece.map((segment) => ("token" in segment ? { token: known().get(segment.token)?.label ?? segment.token } : segment))));
        e.clipboardData.setData(CLIPBOARD_TYPE, JSON.stringify(piece));
        return [from, to];
    };
    const onCopy = (e: ClipboardEvent) => void copySelection(e);
    const onCut = (e: ClipboardEvent) => {
        const range = copySelection(e);
        if (range && !props.disabled) edit(range[0], range[1], [], "other");
    };
    const onPaste = (e: ClipboardEvent) => {
        e.preventDefault();
        const sel = selection();
        if (!sel || !e.clipboardData || props.disabled) return;
        const ours = e.clipboardData.getData(CLIPBOARD_TYPE);
        const pasted = (ours && parseTokenText(ours)) || [{ text: e.clipboardData.getData("text/plain") }];
        const [from, to] = ordered(sel);
        edit(from, to, fitted(pasted), "other");
    };

    // text is never dragged out of the field; text dropped in goes in as plain text where it lands
    const onDragStart = (e: DragEvent) => e.preventDefault();
    const onDrop = (e: DragEvent) => {
        e.preventDefault();
        const dropped = e.dataTransfer?.getData("text/plain");
        const point = document.caretRangeFromPoint?.(e.clientX, e.clientY);
        if (!dropped || !point || !editor.contains(point.startContainer) || props.disabled) return;
        editor.focus();
        const at = offsetOf(editor, point.startContainer, point.startOffset);
        edit(at, at, [{ text: plain(dropped) }], "other");
    };

    // ─── The `{` list ─────────────────────────────────────────────────────

    const [trigger, setTrigger] = createSignal<TokenTrigger | null>(null);
    const [active, setActive] = createSignal(0);
    // the `{` Escape closed stays closed until the caret leaves it
    let dismissed: number | null = null;

    const matches = createMemo(() => {
        const query = trigger()?.query.toLowerCase() ?? "";
        return props.options.filter((option) => (option.label ?? option.token).toLowerCase().includes(query) || option.token.toLowerCase().includes(query));
    });
    const open = () => trigger() !== null;
    createEffect(on(() => trigger()?.query, () => setActive(0)));
    const activeIndex = () => Math.min(active(), matches().length - 1);

    function updateTrigger() {
        const sel = focused() && !composing() ? selection() : null;
        const found = sel && sel.anchor === sel.focus ? findTokenTrigger(text, sel.focus) : null;
        if (!found) dismissed = null;
        setTrigger(found && found.start !== dismissed ? found : null);
    }

    const pick = (option: PaperTokenOption) => {
        const found = trigger();
        const sel = selection();
        if (!found || !sel) return;
        edit(found.start, sel.focus, [{ token: option.token }], "other");
    };
    const dismiss = () => {
        dismissed = trigger()?.start ?? null;
        setTrigger(null);
    };

    // A selection that ends inside a token (a click on one, a double-click
    // on its word) takes no typing there: a caret moves beside the token and
    // a range grows to take it whole. A click selects before the field has
    // focus, and a key can come before the selection's event, so both check.
    const keepOutOfTokens = () => {
        const sel = document.getSelection();
        if (sel?.rangeCount && sel.anchorNode && sel.focusNode && (isInToken(editor, sel.anchorNode) || isInToken(editor, sel.focusNode))) {
            if (sel.isCollapsed) {
                const range = selection();
                if (range) select(range.anchor);
            } else {
                const range = sel.getRangeAt(0);
                const start = offsetOf(editor, range.startContainer, range.startOffset, "before");
                const end = offsetOf(editor, range.endContainer, range.endOffset, "after");
                const backward = sel.anchorNode === range.endContainer && sel.anchorOffset === range.endOffset;
                if (backward) select(end, start);
                else select(start, end);
            }
        }
    };

    const onKeyDown = (e: KeyboardEvent) => {
        keepOutOfTokens();
        if (e.isComposing) return;
        if (open()) {
            const count = matches().length;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                if (count > 0) setActive((i) => (i + (e.key === "ArrowDown" ? 1 : count - 1)) % count);
                return;
            }
            if ((e.key === "Enter" || e.key === "Tab") && count > 0) {
                e.preventDefault();
                pick(matches()[activeIndex()]!);
                return;
            }
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                dismiss();
                return;
            }
        }
        const mod = e.ctrlKey || e.metaKey;
        const key = e.key.toLowerCase();
        if (mod && !e.altKey && key === "z") {
            e.preventDefault();
            if (e.shiftKey) redo();
            else undo();
            return;
        }
        if (mod && !e.altKey && !e.shiftKey && key === "y") {
            e.preventDefault();
            redo();
            return;
        }
        // one line: Enter adds nothing
        if (e.key === "Enter" && !props.multiline) e.preventDefault();
    };

    // ─── The parent's value ───────────────────────────────────────────────

    onMount(() => {
        draw();
        const onSelectionChange = () => {
            keepOutOfTokens();
            if (focused()) updateTrigger();
        };
        document.addEventListener("selectionchange", onSelectionChange);
        onCleanup(() => document.removeEventListener("selectionchange", onSelectionChange));
    });

    // text the parent changed (not an echo of this field's own edit) replaces what is shown
    createEffect(
        on(
            () => props.value,
            (value) => {
                const next = normalizeTokens(value);
                if (tokensEqual(next, text)) return;
                const sel = focused() ? selection() : null;
                text = next;
                undoStack = [];
                redoStack = [];
                lastEdit = null;
                draw();
                if (sel) {
                    const length = tokenTextLength(text);
                    select(Math.min(sel.anchor, length), Math.min(sel.focus, length));
                }
                updateTrigger();
            },
            { defer: true },
        ),
    );

    const onBlur = () => setTrigger(null);

    return (
        <div class={cx(inputStyles.field, props.fullWidth || props.multiline ? inputStyles.fullWidth : "", props.class)} data-disabled={props.disabled ? "true" : "false"}>
            <div
                ref={box}
                class={cx(
                    inputStyles.PaperInput,
                    props.fullWidth || props.multiline ? inputStyles.fullWidth : "",
                    props.label ? inputStyles.labelled : "",
                    props.disabled ? inputStyles.disabled : "",
                    styles.box,
                    props.label ? styles.labelled : "",
                    props.disabled ? styles.disabled : "",
                    props.multiline ? styles.multiline : "",
                )}
                style={{ "--paper-token-color": getVarCss(props.color ?? "primary") }}
            >
                <Show when={props.label}>
                    <fieldset class={inputStyles.outline} aria-hidden="true">
                        <legend>
                            <span>{props.label}</span>
                        </legend>
                    </fieldset>
                    <span id={labelId} class={inputStyles.label}>
                        {props.label}
                    </span>
                </Show>
                <Show when={empty() && !composing() && props.placeholder}>
                    <span class={styles.placeholder} aria-hidden="true">
                        {props.placeholder}
                    </span>
                </Show>
                <div
                    ref={editor}
                    id={fieldId()}
                    class={styles.editable}
                    contentEditable={!props.disabled}
                    role="combobox"
                    aria-autocomplete="list"
                    aria-haspopup="listbox"
                    aria-expanded={open()}
                    aria-controls={open() ? listId : undefined}
                    aria-activedescendant={open() && matches().length > 0 ? optionId(activeIndex()) : undefined}
                    aria-multiline={props.multiline ? "true" : "false"}
                    aria-disabled={props.disabled ? "true" : undefined}
                    aria-label={props["aria-label"] ?? (props.label ? undefined : props.placeholder)}
                    aria-labelledby={props["aria-label"] || !props.label ? undefined : labelId}
                    aria-describedby={props["aria-describedby"]}
                    spellcheck={false}
                    onBeforeInput={onBeforeInput}
                    onInput={onInput}
                    onCompositionStart={onCompositionStart}
                    onCompositionEnd={onCompositionEnd}
                    onKeyDown={onKeyDown}
                    onCopy={onCopy}
                    onCut={onCut}
                    onPaste={onPaste}
                    onDragStart={onDragStart}
                    onDrop={onDrop}
                    onBlur={onBlur}
                />
            </div>
            <PaperPopover open={open()} anchor={box} placement="below" flush closeOnOutside={false} role="presentation" class={styles.popover}>
                <div id={listId} role="listbox" aria-label={props.listLabel ?? props.label} class={styles.list}>
                    <Show
                        when={matches().length > 0}
                        fallback={
                            <div class={styles.none} role="status">
                                {props.options.length === 0 ? (props.emptyText ?? t("tokenInput.none")) : t("tokenInput.noMatches")}
                            </div>
                        }
                    >
                        <For each={matches()}>
                            {(option, index) => (
                                <div
                                    id={optionId(index())}
                                    role="option"
                                    aria-selected={index() === activeIndex()}
                                    class={styles.option}
                                    // the field keeps focus and its selection while an option is pressed
                                    onMouseDown={(e) => {
                                        e.preventDefault();
                                        pick(option);
                                    }}
                                    onPointerMove={() => setActive(index())}
                                >
                                    <Show when={option.icon}>
                                        {(icon) => (
                                            <PaperIcon class={styles.optionIcon} aria-hidden="true">
                                                {icon()}
                                            </PaperIcon>
                                        )}
                                    </Show>
                                    <span class={styles.optionLabel}>{option.label ?? option.token}</span>
                                    <Show when={option.description}>
                                        <span class={styles.optionDescription}>{option.description}</span>
                                    </Show>
                                </div>
                            )}
                        </For>
                    </Show>
                </div>
            </PaperPopover>
        </div>
    );
}
