// Editor for a node's optional Show when condition.
// Off: "Add condition" button (or a short Blocks hint when the page has no values).
// On: one sentence-like row — [value] [operator] [comparison] [remove].
import { createMemo, createUniqueId, For, Show } from "solid-js";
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

export function ShowWhenField(props: ShowWhenFieldProps) {
    const uid = createUniqueId();
    const selectedDef = createMemo(() => {
        const cond = props.value;
        if (!cond) return undefined;
        return props.values.find((v) => v.name === cond.value);
    });

    const selectedType = () => selectedDef()?.type;
    const ops = createMemo(() => allowedConditionOps(selectedType()));
    const isMissingValue = () => Boolean(props.value && !selectedDef());

    const addCondition = () => {
        const first = props.values[0];
        if (!first) return;
        props.onChange(defaultConditionForValue(first));
    };

    const handleValueChange = (nextName: string | number) => {
        const cond = props.value;
        if (!cond) return;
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
            const trimmed = raw.trim();
            if (trimmed === "") {
                props.onChange({ ...cond, to: 0 });
                return;
            }
            const parsed = Number(trimmed);
            if (Number.isFinite(parsed)) {
                props.onChange({ ...cond, to: parsed });
            }
            return;
        }
        props.onChange({ ...cond, to: raw });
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
                                type={selectedType() === "number" ? "number" : "text"}
                                value={String(cond().to)}
                                placeholder={
                                    selectedType() === "number"
                                        ? t("fields.showWhen.numberPlaceholder")
                                        : t("fields.showWhen.textPlaceholder")
                                }
                                aria-label={t("fields.showWhen.compareLabel")}
                                onInput={(e) => handleTextInput(e.currentTarget.value)}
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
