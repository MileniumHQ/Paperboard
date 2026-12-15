// Rich text input mixing literal text with inline value chips.
// Typing `{` opens a filtered listbox of the page's values; Enter or click
// inserts a chip, and Esc leaves `{` as plain text.
import { createEffect, createMemo, createSignal, createUniqueId, For, on, onMount, Show } from "solid-js";
import { cx, getVarCss, PaperIcon, PaperPopover, PaperText } from "@mileniumhq/paperui";
import type { RichText, ValueDefinition, ValueType } from "../lib/contract";
import { t } from "../lang";
import {
    CHIP_ATTR,
    domToRichText,
    filterValues,
    findValueTrigger,
    normalizeRichText,
    renderRichTextToDom,
    richTextEqual,
    richTextToPlainText,
    SENTINEL_ATTR,
} from "./richText";
import styles from "./RichTextField.module.css";

export interface RichTextFieldProps {
    value: RichText;
    onChange: (next: RichText) => void;
    /** The page's declared values, offered by the `{` picker. */
    values: readonly ValueDefinition[];
    label?: string;
    multiline?: boolean;
    placeholder?: string;
    id?: string;
    "aria-label"?: string;
    "aria-labelledby"?: string;
    "aria-describedby"?: string;
    class?: string;
}

interface TriggerState {
    node: Text;
    start: number;
    end: number;
    query: string;
}

function isChipNode(node: Node | null): node is HTMLElement {
    return node instanceof HTMLElement && node.hasAttribute(CHIP_ATTR);
}

function valueTypeLabel(type: ValueType): string {
    switch (type) {
        case "text":
            return t("fields.valueType.text");
        case "number":
            return t("fields.valueType.number");
        case "list":
            return t("fields.valueType.list");
    }
}

export function RichTextField(props: RichTextFieldProps) {
    let boxEl: HTMLDivElement | undefined;
    let editorEl: HTMLDivElement | undefined;

    const uid = createUniqueId();
    const fieldId = () => props.id ?? `builder-richtext-${uid}`;
    const labelId = `builder-richtext-label-${uid}`;
    const listboxId = `builder-richtext-listbox-${uid}`;
    const optionId = (index: number) => `builder-richtext-opt-${uid}-${index}`;

    const [trigger, setTrigger] = createSignal<TriggerState | null>(null);
    const [activeIndex, setActiveIndex] = createSignal(0);
    const [isEmpty, setIsEmpty] = createSignal(normalizeRichText(props.value).length === 0);

    // Tracks a `{` position explicitly dismissed with Escape so keyup doesn't reopen it.
    let dismissed: { node: Text; start: number } | null = null;
    // Last normalized value synced with the DOM, so our own edits don't rebuild the DOM.
    let syncedValue: RichText = normalizeRichText(props.value);

    const knownNames = createMemo(() => new Set(props.values.map((v) => v.name)));
    const filteredValues = createMemo(() => filterValues(props.values, trigger()?.query ?? ""));
    const pickerOpen = () => trigger() !== null;
    const activeOptionId = () => {
        const list = filteredValues();
        if (!pickerOpen() || list.length === 0) return undefined;
        const idx = Math.min(activeIndex(), list.length - 1);
        return optionId(idx);
    };

    createEffect(
        on(
            () => trigger()?.query,
            () => setActiveIndex(0),
        ),
    );

    const applyChipState = (chip: HTMLElement, name: string) => {
        const missing = !knownNames().has(name);
        chip.className = cx(styles.chip, missing ? styles.chipMissing : "");
        chip.setAttribute(
            "aria-label",
            missing ? t("fields.richText.missingChipLabel", { name }) : t("fields.richText.chipLabel", { name }),
        );
        if (missing) chip.title = t("fields.richText.missingValue", { name });
        else chip.removeAttribute("title");
    };

    const createChipElement = (name: string): HTMLSpanElement => {
        const chip = document.createElement("span");
        chip.contentEditable = "false";
        chip.setAttribute(CHIP_ATTR, name);
        chip.setAttribute("role", "img");

        const icon = document.createElement("span");
        icon.className = styles.chipIcon;
        icon.setAttribute("aria-hidden", "true");
        icon.textContent = "data_object";

        const label = document.createElement("span");
        label.className = styles.chipLabel;
        label.textContent = name;

        chip.append(icon, label);
        applyChipState(chip, name);
        return chip;
    };

    const renderFromProps = (value: RichText) => {
        if (!editorEl) return;
        const normalized = normalizeRichText(value);
        syncedValue = normalized;
        setIsEmpty(normalized.length === 0);
        renderRichTextToDom(editorEl, normalized, createChipElement, document, {
            multiline: props.multiline,
        });
    };

    onMount(() => {
        renderFromProps(props.value);
    });

    createEffect(
        on(
            () => props.value,
            (next) => {
                if (!editorEl) return;
                const normalized = normalizeRichText(next);
                if (richTextEqual(normalized, syncedValue)) return;
                renderFromProps(normalized);
                setTrigger(null);
                dismissed = null;
            },
            { defer: true },
        ),
    );

    // Update chip missing/present appearance in place when the page's values list changes.
    createEffect(
        on(
            knownNames,
            () => {
                if (!editorEl) return;
                const chips = editorEl.querySelectorAll<HTMLElement>(`[${CHIP_ATTR}]`);
                for (const chip of chips) {
                    const name = chip.getAttribute(CHIP_ATTR);
                    if (name !== null) applyChipState(chip, name);
                }
            },
            { defer: true },
        ),
    );

    const emitFromDom = () => {
        if (!editorEl) return;
        const next = domToRichText(editorEl, { multiline: props.multiline });
        setIsEmpty(next.length === 0);
        if (richTextEqual(next, syncedValue)) return;
        syncedValue = next;
        props.onChange(next);
    };

    const setCaret = (container: Node, offset: number) => {
        const sel = window.getSelection();
        if (!sel) return;
        const range = document.createRange();
        range.setStart(container, offset);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
    };

    const placeCaretRelativeTo = (node: Node, side: "before" | "after") => {
        const parent = node.parentNode;
        if (!parent) return;
        const idx = Array.prototype.indexOf.call(parent.childNodes, node);
        if (idx < 0) return;
        setCaret(parent, side === "before" ? idx : idx + 1);
    };

    const getEditorRange = (): Range | null => {
        if (!editorEl) return null;
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return null;
        const range = sel.getRangeAt(0);
        if (!editorEl.contains(range.startContainer) || !editorEl.contains(range.endContainer)) return null;
        return range;
    };

    const findAdjacentChipBefore = (range: Range): HTMLElement | null => {
        if (!editorEl || !range.collapsed) return null;
        if (range.startContainer === editorEl) {
            if (range.startOffset > 0) {
                const candidate = editorEl.childNodes[range.startOffset - 1] ?? null;
                if (isChipNode(candidate)) return candidate;
            }
            return null;
        }
        if (range.startOffset !== 0) return null;
        let cur: Node | null = range.startContainer;
        while (cur && cur !== editorEl) {
            let prev = cur.previousSibling;
            while (prev && prev.nodeType === Node.TEXT_NODE && (prev.nodeValue ?? "") === "") {
                prev = prev.previousSibling;
            }
            if (prev) return isChipNode(prev) ? prev : null;
            cur = cur.parentNode;
        }
        return null;
    };

    const findAdjacentChipAfter = (range: Range): HTMLElement | null => {
        if (!editorEl || !range.collapsed) return null;
        if (range.startContainer === editorEl) {
            const candidate = editorEl.childNodes[range.startOffset] ?? null;
            if (isChipNode(candidate)) return candidate;
            return null;
        }
        const len =
            range.startContainer.nodeType === Node.TEXT_NODE
                ? (range.startContainer.nodeValue?.length ?? 0)
                : range.startContainer.childNodes.length;
        if (range.startOffset !== len) return null;
        let cur: Node | null = range.startContainer;
        while (cur && cur !== editorEl) {
            let next = cur.nextSibling;
            while (next && next.nodeType === Node.TEXT_NODE && (next.nodeValue ?? "") === "") {
                next = next.nextSibling;
            }
            if (next) return isChipNode(next) ? next : null;
            cur = cur.parentNode;
        }
        return null;
    };

    const removeChip = (chip: HTMLElement) => {
        const parent = chip.parentNode;
        if (!parent) return;
        const idx = Array.prototype.indexOf.call(parent.childNodes, chip);
        chip.remove();
        setCaret(parent, Math.max(0, idx));
        emitFromDom();
        updateTrigger();
    };

    const updateTrigger = () => {
        const range = getEditorRange();
        if (!range || !range.collapsed || range.startContainer.nodeType !== Node.TEXT_NODE) {
            setTrigger(null);
            dismissed = null;
            return;
        }
        const node = range.startContainer as Text;
        const before = (node.nodeValue ?? "").slice(0, range.startOffset);
        const match = findValueTrigger(before);
        if (!match) {
            setTrigger(null);
            dismissed = null;
            return;
        }
        if (dismissed && dismissed.node === node && dismissed.start === match.start) {
            setTrigger(null);
            return;
        }
        dismissed = null;
        setTrigger({ node, start: match.start, end: range.startOffset, query: match.query });
    };

    const dismissPicker = () => {
        const current = trigger();
        if (current) dismissed = { node: current.node, start: current.start };
        setTrigger(null);
    };

    const insertPickedValue = (def: ValueDefinition) => {
        const current = trigger();
        if (!current || !editorEl) return;
        const { node, start, end } = current;
        const parent = node.parentNode;
        if (!parent || !editorEl.contains(node)) {
            setTrigger(null);
            return;
        }
        const text = node.nodeValue ?? "";
        const before = text.slice(0, start);
        const after = text.slice(end);
        const chip = createChipElement(def.name);

        const frag = document.createDocumentFragment();
        if (before) frag.append(document.createTextNode(before));
        frag.append(chip);
        const afterNode = after ? document.createTextNode(after) : null;
        if (afterNode) frag.append(afterNode);

        parent.replaceChild(frag, node);
        if (afterNode) setCaret(afterNode, 0);
        else placeCaretRelativeTo(chip, "after");

        setTrigger(null);
        dismissed = null;
        emitFromDom();
        editorEl.focus();
    };

    const ensureTrailingSentinel = () => {
        if (!editorEl || !props.multiline) return;
        const existing = editorEl.querySelectorAll(`[${SENTINEL_ATTR}="true"]`);
        for (const el of existing) el.remove();
        const current = domToRichText(editorEl, { multiline: true });
        const last = current[current.length - 1];
        if (last && "text" in last && last.text.endsWith("\n")) {
            const br = document.createElement("br");
            br.setAttribute(SENTINEL_ATTR, "true");
            editorEl.append(br);
        }
    };

    const insertPlainTextAtSelection = (raw: string) => {
        const range = getEditorRange();
        if (!range || !editorEl) return;
        const text = props.multiline ? raw.replace(/\r\n?/g, "\n") : raw.replace(/\r?\n/g, " ");
        range.deleteContents();
        const node = document.createTextNode(text);
        range.insertNode(node);
        setCaret(node, text.length);
        ensureTrailingSentinel();
        emitFromDom();
        updateTrigger();
    };

    const onKeyDown = (e: KeyboardEvent) => {
        if (e.isComposing) return;

        if (pickerOpen()) {
            const list = filteredValues();
            if (e.key === "ArrowDown") {
                e.preventDefault();
                if (list.length > 0) setActiveIndex((i) => (i + 1) % list.length);
                return;
            }
            if (e.key === "ArrowUp") {
                e.preventDefault();
                if (list.length > 0) setActiveIndex((i) => (i - 1 + list.length) % list.length);
                return;
            }
            if (e.key === "Enter") {
                if (list.length > 0) {
                    e.preventDefault();
                    const picked = list[Math.min(activeIndex(), list.length - 1)];
                    if (picked) insertPickedValue(picked);
                    return;
                }
            }
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                dismissPicker();
                return;
            }
        }

        const range = getEditorRange();
        if (!range) return;

        if (e.key === "Backspace" && !e.ctrlKey && !e.metaKey && !e.altKey) {
            const chip = findAdjacentChipBefore(range);
            if (chip) {
                e.preventDefault();
                removeChip(chip);
                return;
            }
        }

        if (e.key === "Delete" && !e.ctrlKey && !e.metaKey && !e.altKey) {
            const chip = findAdjacentChipAfter(range);
            if (chip) {
                e.preventDefault();
                removeChip(chip);
                return;
            }
        }

        if (e.key === "ArrowLeft" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
            const chip = findAdjacentChipBefore(range);
            if (chip) {
                e.preventDefault();
                placeCaretRelativeTo(chip, "before");
                updateTrigger();
                return;
            }
        }

        if (e.key === "ArrowRight" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
            const chip = findAdjacentChipAfter(range);
            if (chip) {
                e.preventDefault();
                placeCaretRelativeTo(chip, "after");
                updateTrigger();
                return;
            }
        }

        if (e.key === "Enter") {
            e.preventDefault();
            if (props.multiline) {
                insertPlainTextAtSelection("\n");
            }
        }
    };

    const onInput = () => {
        ensureTrailingSentinel();
        emitFromDom();
        updateTrigger();
    };

    const onCopy = (e: ClipboardEvent) => {
        const range = getEditorRange();
        if (!range || range.collapsed || !e.clipboardData) return;
        const frag = range.cloneContents();
        const plain = richTextToPlainText(domToRichText(frag, { multiline: props.multiline }));
        e.clipboardData.setData("text/plain", plain);
        e.preventDefault();
    };

    const onCut = (e: ClipboardEvent) => {
        const range = getEditorRange();
        if (!range || range.collapsed || !e.clipboardData) return;
        const frag = range.cloneContents();
        const plain = richTextToPlainText(domToRichText(frag, { multiline: props.multiline }));
        e.clipboardData.setData("text/plain", plain);
        e.preventDefault();
        range.deleteContents();
        ensureTrailingSentinel();
        emitFromDom();
        updateTrigger();
    };

    const onPaste = (e: ClipboardEvent) => {
        const plain = e.clipboardData?.getData("text/plain");
        if (plain === undefined) return;
        e.preventDefault();
        insertPlainTextAtSelection(plain);
    };

    const onBlur = (e: FocusEvent) => {
        const next = e.relatedTarget;
        if (next instanceof Node && boxEl?.contains(next)) return;
        // Delay closing slightly so pointerdown/click on a portaled picker option completes.
        queueMicrotask(() => {
            if (document.activeElement !== editorEl) setTrigger(null);
        });
    };

    const labelledBy = () => {
        if (props["aria-labelledby"]) return props["aria-labelledby"];
        if (props.label) return labelId;
        return undefined;
    };

    const blocksVarStyle = { "--rich-blocks": getVarCss("panel-blocks") };

    return (
        <div class={cx(styles.field, props.class)} style={blocksVarStyle}>
            <div
                ref={boxEl}
                class={cx(styles.box, props.label ? styles.labelled : "", props.multiline ? styles.multiline : "")}
            >
                <Show when={props.label}>
                    <fieldset class={styles.outline} aria-hidden="true">
                        <legend>
                            <span>{props.label}</span>
                        </legend>
                    </fieldset>
                    <span id={labelId} class={styles.label} onClick={() => editorEl?.focus()}>
                        {props.label}
                    </span>
                </Show>

                <div class={styles.editorWrap}>
                    <Show when={isEmpty() && props.placeholder}>
                        <span class={styles.placeholder} aria-hidden="true">
                            {props.placeholder}
                        </span>
                    </Show>
                    <div
                        ref={editorEl}
                        id={fieldId()}
                        class={styles.editor}
                        contentEditable={true}
                        role="combobox"
                        aria-autocomplete="list"
                        aria-haspopup="listbox"
                        aria-expanded={pickerOpen()}
                        aria-controls={pickerOpen() ? listboxId : undefined}
                        aria-activedescendant={activeOptionId()}
                        aria-multiline={props.multiline ? "true" : undefined}
                        aria-label={props["aria-label"]}
                        aria-labelledby={labelledBy()}
                        aria-describedby={props["aria-describedby"]}
                        spellcheck={false}
                        onInput={onInput}
                        onKeyDown={onKeyDown}
                        onKeyUp={updateTrigger}
                        onClick={updateTrigger}
                        onCopy={onCopy}
                        onCut={onCut}
                        onPaste={onPaste}
                        onBlur={onBlur}
                    />
                </div>
            </div>

            <PaperPopover
                open={pickerOpen()}
                anchor={boxEl}
                placement="below"
                flush
                onClose={dismissPicker}
                role="presentation"
                class={styles.pickerPopover}
                style={blocksVarStyle}
            >
                <div
                    id={listboxId}
                    role="listbox"
                    aria-label={t("fields.richText.pickerLabel")}
                    class={styles.pickerList}
                >
                    <Show
                        when={filteredValues().length > 0}
                        fallback={
                            <div class={styles.pickerEmpty} role="status">
                                <PaperText preset="caption" color="text-subtle">
                                    {props.values.length === 0
                                        ? t("fields.noValues")
                                        : t("fields.richText.noMatches")}
                                </PaperText>
                            </div>
                        }
                    >
                        <For each={filteredValues()}>
                            {(def, index) => {
                                const isActive = () => index() === Math.min(activeIndex(), filteredValues().length - 1);
                                return (
                                    <div
                                        id={optionId(index())}
                                        role="option"
                                        aria-selected={isActive()}
                                        class={cx(styles.pickerOption, isActive() ? styles.pickerOptionActive : "")}
                                        onMouseDown={(e) => {
                                            // Keep focus and selection inside the contenteditable until insertion runs.
                                            e.preventDefault();
                                            insertPickedValue(def);
                                        }}
                                        onPointerEnter={() => setActiveIndex(index())}
                                    >
                                        <span class={styles.pickerOptionMain}>
                                            <PaperIcon class={styles.pickerOptionIcon} aria-hidden="true">
                                                data_object
                                            </PaperIcon>
                                            <span class={styles.pickerOptionName}>{def.name}</span>
                                        </span>
                                        <span class={styles.pickerOptionType}>{valueTypeLabel(def.type)}</span>
                                    </div>
                                );
                            }}
                        </For>
                    </Show>
                </div>
            </PaperPopover>
        </div>
    );
}
