// What a page shows from its values: rich text with each value in its
// place, a number or list a prop takes from a value, and whether a Show when
// condition holds. Pure, so a page and its tests read values the same way.
import { currentLanguage } from "@mileniumhq/paperapi/strings";
import type { Condition, PropValue, ValueData } from "../lib/contract";

/** A number as words, in Paperboard's language. */
export const numberText = (value: number): string => value.toLocaleString(currentLanguage());

/** The page's values now, by name; a value Blocks never set is absent. */
export type Values = Record<string, ValueData>;

/**
 * A text prop as words: literal text with each value's words in its place.
 * A value that isn't set shows nothing, or, while editing, its name in
 * braces so the author sees where it goes.
 */
export function textOf(value: PropValue | undefined, values: Values, editing: boolean): string {
    if (value === undefined || typeof value === "boolean") return "";
    if (typeof value === "string") return value;
    if (typeof value === "number") return numberText(value);
    if (Array.isArray(value)) return value.map((segment) => ("text" in segment ? segment.text : wordsOf(segment.value, values, editing))).join("");
    return wordsOf(value.value, values, editing);
}

function wordsOf(name: string, values: Values, editing: boolean): string {
    const data = Object.hasOwn(values, name) ? values[name] : undefined;
    if (!data) return editing ? `{${name}}` : "";
    if (data.type === "text") return data.value;
    if (data.type === "number") return numberText(data.value);
    return data.value.join(", ");
}

/** A number prop: its own number, or what the number value it names holds now; undefined when that isn't set. */
export function numberOf(value: PropValue | undefined, values: Values): number | undefined {
    if (typeof value === "number") return value;
    if (value && typeof value === "object" && !Array.isArray(value)) {
        const data = Object.hasOwn(values, value.value) ? values[value.value] : undefined;
        return data?.type === "number" ? data.value : undefined;
    }
    return undefined;
}

/** A list prop: what the list value it names holds now; empty when it names none or that isn't set. */
export function listOf(value: PropValue | undefined, values: Values): string[] {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const data = Object.hasOwn(values, value.value) ? values[value.value] : undefined;
    return data?.type === "list" ? data.value : [];
}

/**
 * Whether a Show when condition holds now. A value that isn't set holds
 * nothing: "is" fails and "is not" passes. A list "is" a text it holds;
 * more and less compare numbers only.
 */
export function holds(condition: Condition, values: Values): boolean {
    const data = Object.hasOwn(values, condition.value) ? values[condition.value] : undefined;
    const to = condition.to;
    const is = (): boolean => {
        if (!data) return false;
        if (data.type === "list") return data.value.includes(String(to));
        if (data.type === "number") return data.value === Number(to);
        return data.value === String(to);
    };
    switch (condition.op) {
        case "is":
            return is();
        case "isNot":
            return !is();
        case "more":
            return data?.type === "number" && data.value > Number(to);
        case "less":
            return data?.type === "number" && data.value < Number(to);
    }
}
