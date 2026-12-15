import styles from "./index.module.css";
import {
    children,
    splitProps,
    Show,
    createMemo,
    createSignal,
    createEffect,
    on,
    createUniqueId,
    onCleanup,
    Index,
    type JSX,
} from "solid-js";
import { ColorPicker } from "./ColorPicker";
import { SymbolPicker } from "./SymbolPicker";
import { symbolName } from "./symbolSearch";
import { isSymbol, parseSymbol, type PaperSymbol } from "../../symbols";
import type { PaperPopoverCloseReason } from "../PaperPopover";
import { showError } from "../../utils/toasts";
import { parseHex, toHex } from "./color";
import { PaperSwatch } from "../PaperSwatch";
import { getVarCss } from "../../utils/theme";
import { t } from "../../lang";
import { PaperIcon } from "../PaperIcon";
import { useSettingListText } from "../../contexts/settingList";
import { callEventHandler } from "../../utils/events";
import { cx } from "../../utils/cx";

type Field = HTMLInputElement | HTMLTextAreaElement;

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
    typeof (value as PromiseLike<unknown> | null)?.then === "function";

/**
 * `ref` is re-declared because the multiline form hands back a textarea, which
 * the inherited input signature cannot express. Attributes that only exist on
 * an input (`type`, `min`, `max`, `step`, `pattern`) have no effect on a
 * multiline field and are ignored.
 */
/** a field's height: the same as a PaperButton of the same size */
export type PaperInputSize = "small" | "medium" | "large";

export interface PaperInputProps extends Omit<JSX.InputHTMLAttributes<HTMLInputElement>, "ref" | "size"> {
    /** The field's name, shown in a notch of its top border. It is the input's accessible name. */
    label?: string;
    icon?: JSX.Element | string;
    /**
     * The field's height, the same as a PaperButton of the same size, so a
     * field and the button beside it line up. Default "medium".
     */
    size?: PaperInputSize;
    fullWidth?: boolean;
    /** Draws the field as wrong, with no words. A field with something to say gets `error`. */
    invalid?: boolean;
    /**
     * What is wrong with the value, said under the field: the field is drawn
     * as wrong, and the message is its description to a screen reader.
     */
    error?: string;
    validate?: (value: string) => boolean;
    defaultValue?: string | number;
    ref?: HTMLInputElement | HTMLTextAreaElement | ((el: HTMLInputElement) => void);
    /** Renders a textarea instead of a single-line field. Every other prop behaves the same. */
    multiline?: boolean;
    /** Visible text rows when multiline. Ignored otherwise. */
    rows?: number;
    /** Whether the browser resize affordance is available when multiline. */
    resize?: boolean;
    /**
     * One control beside the field, such as a "Choose…" button, lined up with
     * its border whether or not it has a label; `error` still goes under the field.
     */
    action?: JSX.Element;
    /**
     * type="color" picks a color in a popover; type="symbol" picks an icon,
     * an emoji or a monogram, kept as a PaperSymbol, and shows it with its name.
     */
    type?: JSX.InputHTMLAttributes<HTMLInputElement>["type"] | "symbol";
    /** For type="color", allow transparency and emit #rrggbbaa. */
    alpha?: boolean;
    /** Hex colors in place of the theme palette. An empty list hides the row. */
    presets?: readonly string[];
    /**
     * A one-time code of this many digits, such as the six-digit code an
     * email sends: one box a digit, backed by one input, so pasting, the
     * keyboard, selection, autofill and a phone's number pad all work as in
     * any field. Whatever isn't a digit is dropped, so "123 456" and
     * "123-456" both fill it. `label` becomes the field's accessible name.
     */
    codeLength?: number;
}

/** what a code field keeps of what was typed or pasted: its digits, as many as fit */
export function paperInputCode(text: string, length: number): string {
    return text.replace(/\D/g, "").slice(0, length);
}

export function PaperInput(props: PaperInputProps) {
    const [local, rest] = splitProps(props, [
        "label",
        "id",
        "icon",
        "size",
        "fullWidth",
        "invalid",
        "error",
        "validate",
        "value",
        "defaultValue",
        "type",
        "disabled",
        "class",
        "classList",
        "onInput",
        "onChange",
        "onBlur",
        "ref",
        "multiline",
        "rows",
        "resize",
        "action",
        "codeLength",
        "onPaste",
        "onKeyUp",
        "onPointerUp",
        "onFocus",
        "alpha",
        "presets",
        "onClick",
        "onKeyDown",
        "name",
        "form",
        "readOnly",
        "readonly",
        "placeholder",
    ]);

    const icon = children(() => local.icon);
    const action = children(() => local.action);

    // what the parent holds, as text; undefined when the field is its own.
    // Handlers read this memo, never the prop: a prop written as a condition
    // compiles to a getter that makes a computation each time it is read.
    const controlled = createMemo(() => (local.value !== undefined ? String(local.value) : undefined));

    const [internalValue, setInternalValue] = createSignal(controlled() ?? String(local.defaultValue ?? ""));

    createEffect(
        on(controlled, (value) => {
            if (value !== undefined) setInternalValue(value);
        }),
    );

    // in a PaperSettingList, the list's record holds the value
    const listValue = useSettingListText(() => local.name, "PaperInput");
    const currentValue = () => {
        const value = controlled();
        if (value !== undefined) return value;
        const fromList = listValue();
        return fromList !== undefined ? String(fromList) : internalValue();
    };

    const isColor = () => local.type === "color" && !local.multiline;
    const isSymbolField = () => local.type === "symbol" && !local.multiline;
    // a field whose value is chosen in a popover, not typed
    const isPicker = () => isColor() || isSymbolField();
    const readOnly = () => local.readOnly ?? local.readonly;
    const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
    const [preview, setPreview] = createSignal<string>();
    let valueInput: HTMLInputElement | undefined;

    // a symbol field shows its icon/emoji/monogram and its name: icon and emoji
    // names come from their lists, and an unknown icon name marks the field invalid.
    const [symbolText, setSymbolText] = createSignal("");
    const [unknownIcon, setUnknownIcon] = createSignal(false);
    let naming = 0;
    createEffect(on([isSymbolField, currentValue], ([symbolField, value]) => {
        const mine = ++naming;
        setUnknownIcon(false);
        if (!symbolField) return;
        if (!isSymbol(value)) {
            setSymbolText(value);
            return;
        }
        const parts = parseSymbol(value);
        const name = symbolName(value);
        if (typeof name === "string") {
            setSymbolText(name);
            return;
        }
        setSymbolText("");
        name.then(
            (text) => {
                if (mine !== naming) return;
                if (text === undefined) {
                    setUnknownIcon(true);
                    setSymbolText(value);
                } else {
                    setSymbolText(text);
                }
            },
            (err: unknown) => {
                if (mine === naming) {
                    showError(parts.kind === "icon" ? t("symbolInput.iconsFailed") : t("symbolInput.emojiFailed"), err);
                }
            },
        );
    }));
    const displayed = () => (isColor() ? preview() ?? currentValue() : currentValue());
    const triggerText = () => (isColor() ? displayed() : symbolText());
    const swatch = () => {
        const color = parseHex(displayed(), !!local.alpha);
        return color && toHex(color, !!local.alpha);
    };
    const closePicker = (reason?: PaperPopoverCloseReason) => {
        const field = anchor();
        setAnchor(undefined);
        setPreview(undefined);
        // an outside click moved focus to what was clicked; don't steal it back
        if (reason !== "outside") field?.focus({ preventScroll: true });
    };
    const togglePicker = (field: HTMLButtonElement) => {
        if (!isPicker() || field.disabled || readOnly()) return;
        if (anchor()) closePicker();
        else setAnchor(field);
    };
    // a pick is an edit of the hidden input: its handlers and form read the real value
    const commitValue = (next: string) => {
        if (!valueInput || next === currentValue()) return;
        valueInput.value = next;
        valueInput.dispatchEvent(new InputEvent("input", { bubbles: true }));
        valueInput.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const pickSymbol = (symbol: PaperSymbol) => {
        commitValue(symbol);
        closePicker();
    };
    createEffect(on([isPicker, () => local.disabled, readOnly, currentValue], () => {
        if (!isPicker() || local.disabled || readOnly()) setAnchor(undefined);
        setPreview(undefined);
    }, { defer: true }));

    const isInvalid = () => {
        if (local.error) return true;
        if (local.invalid !== undefined) return local.invalid;
        if (isColor() && currentValue() && !parseHex(currentValue(), !!local.alpha)) return true;
        if (isSymbolField() && currentValue() && (!isSymbol(currentValue()) || unknownIcon())) return true;
        if (local.validate) return !local.validate(currentValue());
        return false;
    };

    // A controlled field shows what its parent holds. Typing is never undone:
    // a parent that takes or reshapes each keystroke answers through `value`.
    // Once the person commits an edit (the change event, then blur when they
    // leave), the caller's change and blur handlers read what was typed, and
    // the parent gets until the next task to answer, or until the promise a
    // handler returned settles. Only then does a field whose parent kept
    // another value go back to it, unless the person has typed again since.
    let typed = 0;
    let resync: { answers: unknown[]; timer: ReturnType<typeof setTimeout> } | undefined;
    onCleanup(() => {
        if (resync) clearTimeout(resync.timer);
    });

    const showParentValue = (field: Field, since: number) => {
        const value = controlled();
        if (since !== typed || value === undefined) return;
        if (isColor()) setPreview(undefined);
        if (field.value !== value) field.value = value;
    };

    const queueResync = (field: Field, answer: unknown) => {
        if (controlled() === undefined) return;
        if (resync) {
            resync.answers.push(answer);
            return;
        }
        const since = typed;
        const answers = [answer];
        const timer = setTimeout(() => {
            resync = undefined;
            const waits = answers.filter(isThenable);
            if (!waits.length) {
                showParentValue(field, since);
                return;
            }
            let left = waits.length;
            const settled = () => {
                left -= 1;
                if (left === 0) showParentValue(field, since);
            };
            for (const wait of waits) {
                // a rejection still reaches the page's unhandled-rejection report
                Promise.resolve(wait).then(settled, (err: unknown) => {
                    settled();
                    throw err;
                });
            }
        });
        resync = { answers, timer };
    };

    const handleInput: JSX.InputEventHandler<Field, InputEvent> = (e) => {
        typed += 1;
        const length = local.codeLength;
        if (length) {
            // autofill and typing can bring spaces or dashes: the field keeps the digits
            const field = e.currentTarget;
            const cleaned = paperInputCode(field.value, length);
            if (field.value !== cleaned) {
                const caret = paperInputCode(field.value.slice(0, field.selectionStart ?? field.value.length), length).length;
                field.value = cleaned;
                field.setSelectionRange(caret, caret);
            }
            followSelection(field);
        }
        if (controlled() === undefined) setInternalValue(e.currentTarget.value);
        callEventHandler<Field, InputEvent>(local.onInput as never, e);
    };

    const handleChange: JSX.EventHandler<Field, Event> = (e) => {
        if (controlled() === undefined) setInternalValue(e.currentTarget.value);
        const answer = callEventHandler<Field, Event>(local.onChange as never, e);
        queueResync(e.currentTarget, answer);
    };

    const handleBlur: JSX.EventHandler<Field, FocusEvent> = (e) => {
        const answer = callEventHandler<Field, FocusEvent>(local.onBlur as never, e);
        // the blur that ends a committed edit is part of it
        if (resync) resync.answers.push(answer);
    };

    // A code field: what is selected shows on the boxes, since the input's own
    // text and caret are hidden under them
    const [selection, setSelection] = createSignal<{ start: number; end: number } | null>(null);
    const followSelection = (field: HTMLInputElement | HTMLTextAreaElement) => {
        if (document.activeElement !== field) return setSelection(null);
        const start = field.selectionStart ?? field.value.length;
        setSelection({ start, end: field.selectionEnd ?? start });
    };
    let codeField: HTMLInputElement | undefined;
    const onSelectionChange = () => {
        if (codeField) followSelection(codeField);
    };
    createEffect(
        on(
            () => Boolean(local.codeLength),
            (code) => {
                if (!code) return;
                document.addEventListener("selectionchange", onSelectionChange);
                onCleanup(() => document.removeEventListener("selectionchange", onSelectionChange));
            },
        ),
    );
    // a box is lit when the caret is at it, or it is selected; a full field's caret sits on its last box
    const boxLit = (index: number) => {
        const at = selection();
        const length = local.codeLength ?? 0;
        if (!at) return false;
        if (at.start !== at.end) return index >= at.start && index < at.end;
        return index === Math.min(at.start, length - 1);
    };

    // A paste is cleaned before the field's maxlength can cut it: "123 456"
    // keeps all six digits. A whole code replaces what was there.
    const handlePaste: JSX.EventHandler<HTMLInputElement, ClipboardEvent> = (e) => {
        callEventHandler<HTMLInputElement, ClipboardEvent>(local.onPaste as never, e);
        const length = local.codeLength;
        if (!length || e.defaultPrevented) return;
        e.preventDefault();
        const field = e.currentTarget;
        const digits = (e.clipboardData?.getData("text") ?? "").replace(/\D/g, "");
        if (!digits) return;
        const start = field.selectionStart ?? field.value.length;
        const end = field.selectionEnd ?? start;
        const whole = digits.length >= length;
        const next = whole ? paperInputCode(digits, length) : paperInputCode(field.value.slice(0, start) + digits + field.value.slice(end), length);
        const caret = whole ? next.length : Math.min(start + digits.length, next.length);
        field.value = next;
        field.setSelectionRange(caret, caret);
        field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: digits }));
    };

    // the boxes are one input: a press lands the caret on the box pressed
    const handlePointerUp: JSX.EventHandler<HTMLInputElement, PointerEvent> = (e) => {
        callEventHandler<HTMLInputElement, PointerEvent>(local.onPointerUp as never, e);
        const length = local.codeLength;
        const field = e.currentTarget;
        if (!length || field.selectionStart !== field.selectionEnd) return followSelection(field);
        const rect = field.getBoundingClientRect();
        const box = rect.width > 0 ? Math.floor(((e.clientX - rect.left) / rect.width) * length) : field.value.length;
        const caret = Math.max(0, Math.min(box, field.value.length));
        field.setSelectionRange(caret, caret);
        followSelection(field);
    };

    const isMultiline = () => Boolean(local.multiline);
    const generatedId = createUniqueId();
    const fieldId = () => local.id ?? (local.label ? `paper-input-${generatedId}` : undefined);
    const errorId = `paper-input-error-${generatedId}`;
    const popoverId = `paper-input-popover-${generatedId}`;
    const describedBy = () =>
        [rest["aria-describedby"], local.error ? errorId : undefined].filter(Boolean).join(" ") || undefined;

    // a symbol field draws its value, unless the value isn't a known symbol
    const fieldSymbol = () => (isSymbolField() && !unknownIcon() && isSymbol(currentValue()) ? currentValue() : undefined);
    // width:fit-content assumes a single-line field; a textarea should fill the
    // frame it is given, and its resize handle must not be clipped.
    const className = () =>
        cx(
            styles.PaperInput,
            styles[`size-${local.size ?? "medium"}`],
            local.fullWidth ? styles.fullWidth : "",
            isColor() || fieldSymbol() || (!isPicker() && icon()) ? styles.hasIcon : "",
            isPicker() ? styles.picker : "",
            local.label ? styles.labelled : "",
            isInvalid() ? styles.invalid : "",
            local.disabled ? styles.disabled : "",
            isMultiline() ? styles.multiline : "",
            isMultiline() && local.resize === false ? styles.fixedSize : "",
        );

    const codeBox = () => (
        <div
            class={cx(styles.code, local.fullWidth ? styles.fullWidth : "", isInvalid() ? styles.invalid : "", local.disabled ? styles.disabled : "")}
            style={{ "--paper-input-code-length": String(local.codeLength) }}
        >
            <div class={styles.codeBoxes} aria-hidden="true">
                <Index each={Array.from({ length: local.codeLength ?? 0 })}>
                    {(_, index) => (
                        <span class={styles.codeBox} data-filled={currentValue()[index] !== undefined ? "true" : "false"} data-lit={boxLit(index) ? "true" : "false"}>
                            {currentValue()[index] ?? ""}
                        </span>
                    )}
                </Index>
            </div>
            <input
                {...rest}
                id={fieldId()}
                name={local.name}
                form={local.form}
                placeholder={local.placeholder}
                readOnly={readOnly()}
                onClick={local.onClick as never}
                onKeyDown={local.onKeyDown as never}
                class={styles.codeField}
                type="text"
                inputmode="numeric"
                autocomplete="one-time-code"
                pattern={`[0-9]{${local.codeLength}}`}
                maxlength={local.codeLength}
                spellcheck={false}
                aria-label={rest["aria-label"] ?? local.label}
                disabled={local.disabled}
                ref={(el: HTMLInputElement) => {
                    codeField = el;
                    if (typeof local.ref === "function") (local.ref as (el: HTMLInputElement) => void)(el);
                }}
                value={currentValue()}
                aria-invalid={isInvalid() ? "true" : undefined}
                aria-describedby={describedBy()}
                onInput={handleInput as never}
                onChange={handleChange as never}
                onBlur={(e) => {
                    setSelection(null);
                    handleBlur(e as never);
                }}
                onFocus={(e) => {
                    callEventHandler<HTMLInputElement, FocusEvent>(local.onFocus as never, e);
                    followSelection(e.currentTarget);
                }}
                onKeyUp={(e) => {
                    callEventHandler<HTMLInputElement, KeyboardEvent>(local.onKeyUp as never, e);
                    followSelection(e.currentTarget);
                }}
                onPointerUp={handlePointerUp}
                onPaste={handlePaste}
            />
        </div>
    );

    const fieldBox = () => (
        <div class={className()}>
            <Show when={local.label}>
                {/* the legend cuts the notch in the border; the visible name is the label */}
                <fieldset class={styles.outline} aria-hidden="true">
                    <legend>
                        <span>{local.label}</span>
                    </legend>
                </fieldset>
                <label class={styles.label} for={fieldId()}>
                    {local.label}
                </label>
            </Show>
            <Show when={!isPicker() && icon()}>
                {typeof icon() === "string" ? (
                    <PaperIcon class={styles.inputIcon} zeroHeight>
                        {icon()}
                    </PaperIcon>
                ) : (
                    <span class={styles.inputIcon}>{icon()}</span>
                )}
            </Show>
            <Show
                when={isMultiline()}
                fallback={
                    <Show
                        when={isPicker()}
                        fallback={
                            <input
                                {...rest}
                                id={fieldId()}
                                name={local.name}
                                form={local.form}
                                placeholder={local.placeholder}
                                type={local.type ?? "text"}
                                readOnly={readOnly()}
                                onClick={local.onClick as never}
                                onKeyDown={local.onKeyDown as never}
                                disabled={local.disabled}
                                ref={local.ref as never}
                                value={currentValue()}
                                aria-invalid={isInvalid() ? "true" : undefined}
                                aria-describedby={describedBy()}
                                onInput={handleInput as never}
                                onChange={handleChange as never}
                                onBlur={handleBlur as never}
                                onPaste={local.onPaste as never}
                                onKeyUp={local.onKeyUp as never}
                                onPointerUp={local.onPointerUp as never}
                                onFocus={local.onFocus as never}
                            />
                        }
                    >
                        <input
                            ref={(el) => (valueInput = el)}
                            type="hidden"
                            name={local.name}
                            form={local.form}
                            disabled={local.disabled}
                            value={currentValue()}
                            onInput={handleInput as never}
                            onChange={handleChange as never}
                        />
                        <button
                            {...(rest as unknown as JSX.ButtonHTMLAttributes<HTMLButtonElement>)}
                            type="button"
                            role="combobox"
                            id={fieldId()}
                            class={styles.trigger}
                            disabled={local.disabled}
                            aria-readonly={readOnly() ? "true" : undefined}
                            aria-label={rest["aria-label"] ?? (local.label ? undefined
                                : isColor() ? t("colorInput.label") : t("symbolInput.label"))}
                            aria-haspopup="dialog"
                            aria-expanded={Boolean(anchor())}
                            aria-controls={anchor() ? popoverId : undefined}
                            aria-invalid={isInvalid() ? "true" : undefined}
                            aria-describedby={describedBy()}
                            ref={local.ref as never}
                            onClick={(event) => {
                                callEventHandler(local.onClick as never, event);
                                if (!event.defaultPrevented) togglePicker(event.currentTarget);
                            }}
                            onKeyDown={(event) => {
                                callEventHandler(local.onKeyDown as never, event);
                                if (event.defaultPrevented || !["Enter", " ", "ArrowDown"].includes(event.key)) return;
                                event.preventDefault();
                                togglePicker(event.currentTarget);
                            }}
                            onBlur={handleBlur as never}
                        >
                            <Show when={isColor()}>
                                <span class={styles.triggerIcon}>
                                    <PaperSwatch size="large" color={swatch()}
                                        style={{ "box-shadow": `inset 0 0 0 ${getVarCss("border-width")} ${getVarCss("border-strong")}` }} />
                                </span>
                            </Show>
                            <Show when={fieldSymbol()}>
                                {/* in a box of its own: the box's size would override an emoji's or a monogram's scale */}
                                {(symbol) => <span class={styles.triggerIcon}><PaperIcon symbol={symbol()} /></span>}
                            </Show>
                            <Show
                                when={triggerText()}
                                fallback={
                                    <Show when={local.placeholder}>
                                        <span class={styles.placeholder}>{local.placeholder}</span>
                                    </Show>
                                }
                            >
                                {(text) => <span class={styles.triggerText}>{text()}</span>}
                            </Show>
                        </button>
                    </Show>
                }
            >
                <textarea
                    {...(rest as unknown as JSX.TextareaHTMLAttributes<HTMLTextAreaElement>)}
                    id={fieldId()}
                    name={local.name}
                    form={local.form}
                    placeholder={local.placeholder}
                    readOnly={readOnly()}
                    onClick={local.onClick as never}
                    onKeyDown={local.onKeyDown as never}
                    rows={local.rows ?? 4}
                    disabled={local.disabled}
                    ref={local.ref as never}
                    value={currentValue()}
                    aria-invalid={isInvalid() ? "true" : undefined}
                    aria-describedby={describedBy()}
                    onInput={handleInput as never}
                    onChange={handleChange as never}
                    onBlur={handleBlur as never}
                    onPaste={local.onPaste as never}
                    onKeyUp={local.onKeyUp as never}
                    onPointerUp={local.onPointerUp as never}
                    onFocus={local.onFocus as never}
                />
            </Show>
        </div>
    );

    return (
        <div
            class={cx(styles.field, local.fullWidth || isMultiline() ? styles.fullWidth : "", local.class)}
            classList={local.classList}
            data-disabled={local.disabled ? "true" : "false"}
            data-invalid={isInvalid() ? "true" : "false"}
        >
            {/* one parent for the box whether or not an action comes and goes: it is never moved */}
            <div class={cx(styles.line, action() ? styles.withAction : "")}>
                <Show when={local.codeLength} fallback={fieldBox()}>
                    {codeBox()}
                </Show>
                <Show when={action()}>{action()}</Show>
            </div>
            <Show when={anchor()} keyed>
                {(field) => isColor()
                    ? <ColorPicker id={popoverId} anchor={field} value={currentValue()} displayed={displayed()} alpha={!!local.alpha}
                        presets={local.presets} preview={setPreview} commit={commitValue} close={closePicker} />
                    : <SymbolPicker id={popoverId} anchor={field} value={currentValue()} pick={pickSymbol} close={closePicker} />}
            </Show>
            <Show when={local.error}>
                <span id={errorId} class={styles.error}>
                    {local.error}
                </span>
            </Show>
        </div>
    );
}
