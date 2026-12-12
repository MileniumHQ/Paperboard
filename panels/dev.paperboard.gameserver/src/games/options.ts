import type { GameOption } from "./types";
import { t } from "../lang";

type NumberOption = Extract<GameOption, { kind: "number" | "slider" }>;
const stepOf = (field: NumberOption) => field.step ?? 1;

/** Whether a value is in the option's range and on its step; the options screen checks typing with it too. */
export function fitsNumber(field: NumberOption, value: unknown): boolean {
    if (typeof value !== "number" || !Number.isFinite(value) || value < field.min || value > field.max) return false;
    const steps = (value - field.min) / stepOf(field);
    return Math.abs(steps - Math.round(steps)) < 1e-6;
}

/** Refuses text that a console or config line can't hold. */
export function singleLine(value: unknown, label: string): string {
    if (typeof value !== "string" || /[\r\n\0]/.test(value)) throw new Error(t("games.shared.options.singleLine", { label }));
    return value;
}

/** What a number option takes, as its refusal says it. */
export function numberRule(field: NumberOption): string {
    const step = stepOf(field);
    return step === 1
        ? t("games.shared.options.wholeNumber", { label: field.label, min: String(field.min), max: String(field.max) })
        : t("games.shared.options.stepNumber", { label: field.label, min: String(field.min), max: String(field.max), step: String(step) });
}

/** An option's value is rejected unless it fits the option; every game's service checks edits through here. */
export function validateOptionValue(field: GameOption, value: unknown): void {
    switch (field.kind) {
        case "number":
        case "slider":
            if (!fitsNumber(field, value)) throw new Error(numberRule(field));
            return;
        case "boolean":
            if (typeof value !== "boolean") throw new Error(t("games.shared.options.onOrOff", { label: field.label }));
            return;
        case "select":
            if (typeof value !== "string" || !field.choices.some((c) => c.value === value)) throw new Error(t("games.shared.options.oneOf", { label: field.label, choices: field.choices.map((c) => c.label).join(", ") }));
            return;
        case "text":
        case "secret":
            const text = singleLine(value, field.label);
            if (field.kind === "text" && field.maxLength !== undefined && text.length > field.maxLength) throw new Error(t("games.shared.options.tooLong", { label: field.label, max: String(field.maxLength) }));
            return;
    }
}

/** Applies a patch of option values over the previous ones; an unknown id or a bad value refuses the whole patch. */
export function validateOptions(fields: readonly GameOption[], game: string, input: Record<string, unknown>, previous: Record<string, unknown> = {}): Record<string, unknown> {
    const next = { ...previous };
    for (const [id, value] of Object.entries(input)) {
        const field = fields.find((f) => f.id === id);
        if (!field) throw new Error(t("games.shared.options.unknown", { game, id }));
        validateOptionValue(field, value);
        if (field.kind !== "secret") next[id] = value;
    }
    return next;
}
