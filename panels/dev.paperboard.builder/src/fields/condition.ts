// Pure helpers for ShowWhenField's condition operators and type coercion.
import type { Condition, ConditionOp, ValueDefinition, ValueType } from "../lib/contract";

/** Operators valid for a value of the given type. */
export function allowedConditionOps(type: ValueType | undefined): readonly ConditionOp[] {
    if (type === "number") return ["is", "isNot", "more", "less"];
    return ["is", "isNot"];
}

/** Default condition when enabling Show when for a page value. */
export function defaultConditionForValue(def: ValueDefinition): Condition {
    return {
        value: def.name,
        op: "is",
        to: def.type === "number" ? 0 : "",
    };
}

/** Adjusts an existing condition when switching to a different page value. */
export function coerceConditionForValue(current: Condition, nextDef: ValueDefinition): Condition {
    const allowed = allowedConditionOps(nextDef.type);
    const op: ConditionOp = allowed.includes(current.op) ? current.op : "is";
    let to: string | number;
    if (nextDef.type === "number") {
        if (typeof current.to === "number" && Number.isFinite(current.to)) {
            to = current.to;
        } else {
            const trimmed = String(current.to).trim();
            const parsed = trimmed === "" ? NaN : Number(trimmed);
            to = Number.isFinite(parsed) ? parsed : 0;
        }
    } else {
        to = String(current.to);
    }
    return { value: nextDef.name, op, to };
}
