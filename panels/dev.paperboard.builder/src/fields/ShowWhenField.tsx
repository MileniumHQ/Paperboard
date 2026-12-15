// Editor for a node's optional Show when condition.
// Off: "Add condition" button (or a short Blocks hint when the page has no values).
// On: one sentence-like row — [value] [operator] [comparison] [remove].
import { createEffect, createMemo, createSignal, createUniqueId, For, on, Show } from "solid-js";
import {
    cx,
    PaperButton,
    PaperIcon,
    PaperInput,
    PaperSelectMenu,
    PaperSelectMenuItem,
    PaperText,
} from "@mileniumhq/paperui";
import type { Condition, ConditionOp, ValueDefinition, ValueType } from "../lib/contract";
import { t } from "../lang";
import { allowedConditionOps, coerceConditionForValue, defaultConditionForValue } from "./condition";
import styles from "./ShowWhenField.module.css";

export interface ShowWhenFieldProps {
    value: Condition | undefined;
    onChange: (next: Condition | null) => void;
    /** The page's declared values. */
    values: readonly ValueDefinition[];
    class?: string;
}

function opLabel(op: ConditionOp, type: ValueType | undefined): string {
    if (type === "list") {
        if (op === "is") return t("fields.showWhen.op.contains");
        if (op === "isNot") return t("fields.showWhen.op.notContains");
    }
    switch (op) {
        case "is":
            return t("fields.showWhen.op.is");
        case "isNot":
            return t("fields.showWhen.op.isNot");
        case "more":
            return t("fields.showWhen.op.more");
        case "less":
            return t("fields.showWhen.op.less");
    }
}

export interface NumberDraftResult {
    /** Local text kept in the input while editing. */
    draft: string;
    /** Parsed number to commit via `onChange`, or `undefined` when nothing should be sent. */
    commit?: number;
}

/** Parses a number-condition input string; empty or incomplete inputs return `null`. */
export function parseNumberDraft(raw: string): number | null {
    const trimmed = raw.trim();
    if (trimmed === "") return null;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return null;
    return parsed === 0 ? 0 : parsed;
}

/** Applies one keystroke to the number-condition draft without inventing fallback values. */
export function applyNumberDraftInput(raw: string, current: string | number): NumberDraftResult {
    const parsed = parseNumberDraft(raw);
    if (parsed === null) {
        return { draft: raw };
    }
    return {
        draft: raw,
        commit: typeof current === "number" && parsed === current ? undefined : parsed,
    };
}

/** Resolves what the number input displays given an optional local draft and the condition's value. */
export function formatNumberDraft(draft: string | null, current: string | number): string {
    return draft ?? String(current);
}

/** Keeps the local draft only while it still parses to the condition's current number. */
export function reconcileNumberDraft(
    draft: string | null,
    nextTo: string | number,
    valueChanged: boolean,
): string | null {
    if (draft === null || valueChanged) return null;
    return parseNumberDraft(draft) === nextTo ? draft : null;
}

export function ShowWhenField(props: ShowWhenFieldProps) {
    const uid = createUniqueId();
    const [numberDraft, setNumberDraft] = createSignal<string | null>(null);
    const selectedDef = createMemo(() => {
        const cond = props.value;
        if (!cond) return undefined;
        return props.values.find((v) => v.name === cond.value);
    });

    const selectedType = () => selectedDef()?.type;
    const ops = createMemo(() => allowedConditionOps(selectedType()));
    const isMissingValue = () => Boolean(props.value && !selectedDef());

    createEffect(
        on(
            () => [props.value?.value, props.value?.to, selectedType()] as const,
            ([valueName, to, type], prev) => {
                if (type !== "number" || valueName === undefined || to === undefined) {
                    setNumberDraft(null);
                    return;
                }
                setNumberDraft((draft) => reconcileNumberDraft(draft, to, valueName !== prev?.[0]));
            },
            { defer: true },
        ),
    );

    const addCondition = () => {
        const first = props.values[0];
        if (!first) return;
        props.onChange(defaultConditionForValue(first));
    };

    const handleValueChange = (nextName: string | number) => {
        const cond = props.value;
        if (!cond) return;
        setNumberDraft(null);
        const name = String(nextName);
        const def = props.values.find((v) => v.name === name);
        if (!def) {
            props.onChange({ ...cond, value: name });
            return;
        }
        props.onChange(coerceConditionForValue(cond, def));
    };

    const handleOpChange = (nextOp: string | number) => {
        const cond = props.value;
        if (!cond) return;
        const op = String(nextOp) as ConditionOp;
        if (!ops().includes(op)) return;
        props.onChange({ ...cond, op });
    };

    const handleTextInput = (raw: string) => {
        const cond = props.value;
        if (!cond) return;
        if (selectedType() === "number") {
            const next = applyNumberDraftInput(raw, cond.to);
            setNumberDraft(next.draft);
            if (next.commit !== undefined) {
                props.onChange({ ...cond, to: next.commit });
            }
            return;
        }
        props.onChange({ ...cond, to: raw });
    };

    const handleToBlur = () => {
        if (selectedType() === "number") {
            setNumberDraft(null);
        }
    };

    return (
        <div class={cx(styles.root, props.class)}>
            <Show
                when={props.value}
                fallback={
                    <Show
                        when={props.values.length > 0}
                        fallback={
                            <PaperText preset="caption" color="text-subtle">
                                {t("fields.noValues")}
                            </PaperText>
                        }
                    >
                        <div>
                            <PaperButton
                                size="small"
                                variant="outline"
                                type="button"
                                onClick={addCondition}
                            >
                                <PaperIcon aria-hidden="true">
                                    add
                                </PaperIcon>
                                {t("fields.showWhen.add")}
                            </PaperButton>
                        </div>
                    </Show>
                }
            >
                {(cond) => (
                    <div class={styles.row} role="group" aria-label={t("fields.showWhen.groupLabel")}>
                        <div class={styles.valuePicker}>
                            <PaperSelectMenu
                                name={`builder-show-when-value-${uid}`}
                                fullWidth
                                compact
                                value={cond().value}
                                onValueChange={handleValueChange}
                                aria-label={t("fields.showWhen.valueLabel")}
                            >
                                <Show when={isMissingValue()}>
                                    <PaperSelectMenuItem value={cond().value} disabled>
                                        {cond().value}
                                    </PaperSelectMenuItem>
                                </Show>
                                <For each={props.values}>
                                    {(def) => (
                                        <PaperSelectMenuItem value={def.name} icon="data_object">
                                            {def.name}
                                        </PaperSelectMenuItem>
                                    )}
                                </For>
                            </PaperSelectMenu>
                        </div>

                        <div class={styles.opPicker}>
                            <PaperSelectMenu
                                name={`builder-show-when-op-${uid}`}
                                fullWidth
                                compact
                                value={cond().op}
                                onValueChange={handleOpChange}
                                aria-label={t("fields.showWhen.opLabel")}
                            >
                                <For each={ops()}>
                                    {(op) => (
                                        <PaperSelectMenuItem value={op}>
                                            {opLabel(op, selectedType())}
                                        </PaperSelectMenuItem>
                                    )}
                                </For>
                            </PaperSelectMenu>
                        </div>

                        <div class={styles.toInput}>
                            <PaperInput
                                fullWidth
                                type="text"
                                inputMode={selectedType() === "number" ? "decimal" : undefined}
                                value={
                                    selectedType() === "number"
                                        ? formatNumberDraft(numberDraft(), cond().to)
                                        : String(cond().to)
                                }
                                placeholder={
                                    selectedType() === "number"
                                        ? t("fields.showWhen.numberPlaceholder")
                                        : t("fields.showWhen.textPlaceholder")
                                }
                                aria-label={t("fields.showWhen.compareLabel")}
                                onInput={(e) => handleTextInput(e.currentTarget.value)}
                                onBlur={handleToBlur}
                            />
                        </div>

                        <PaperButton
                            class={styles.remove}
                            size="medium"
                            icon
                            variant="text"
                            type="button"
                            aria-label={t("fields.showWhen.remove")}
                            title={t("fields.showWhen.remove")}
                            onClick={() => props.onChange(null)}
                        >
                            <PaperIcon aria-hidden="true">close</PaperIcon>
                        </PaperButton>
                    </div>
                )}
            </Show>
        </div>
    );
}
