import { readFileSync } from "node:fs";
import { plugin } from "bun";
import { describe, expect, mock, test } from "bun:test";
import type { RichText, ValueDefinition } from "../src/lib/contract";
import { richTextToTokens, tokensToRichText } from "../src/fields/richText";
import {
    allowedConditionOps,
    coerceConditionForValue,
    defaultConditionForValue,
} from "../src/fields/condition";

// Bun's default TSX transform targets `solid-js/jsx-dev-runtime`, which doesn't
// export `jsxDEV`, and PaperUI's bundle touches `window` on import. Stub both
// so `ShowWhenField.tsx`'s exported draft helpers (and the Section it uses) can
// be imported directly.
const tsxTranspiler = new Bun.Transpiler({
    loader: "tsx",
    tsconfig: JSON.stringify({
        compilerOptions: { jsx: "react", jsxFactory: "void", jsxFragmentFactory: "void" },
    }),
});
mock.module("@mileniumhq/paperui", () => ({
    PaperButton: () => null,
    PaperFlex: () => null,
    PaperIcon: () => null,
    PaperInput: () => null,
    PaperSelectMenu: () => null,
    PaperSelectMenuItem: () => null,
    PaperText: () => null,
}));
plugin({
    name: "show-when-field-tsx",
    setup(build) {
        build.onLoad({ filter: /(ShowWhenField|Section)\.tsx$/ }, (args) => ({
            contents: tsxTranspiler.transformSync(readFileSync(args.path, "utf8")),
            loader: "js",
        }));
    },
});
const {
    applyNumberDraftInput,
    formatNumberDraft,
    parseNumberDraft,
    reconcileNumberDraft,
} = await import("../src/fields/ShowWhenField");

describe("rich text as token text", () => {
    test("a value is a token and back, text untouched", () => {
        const text: RichText = [{ text: "Online: " }, { value: "players" }, { text: "\nUp " }, { value: "uptime" }];
        expect(richTextToTokens(text)).toEqual([{ text: "Online: " }, { token: "players" }, { text: "\nUp " }, { token: "uptime" }]);
        expect(tokensToRichText(richTextToTokens(text), new Set(["players", "uptime"]))).toEqual(text);
    });

    test("adjacent values stay two", () => {
        expect(tokensToRichText([{ token: "a" }, { token: "b" }], new Set(["a", "b"]))).toEqual([{ value: "a" }, { value: "b" }]);
    });

    test("a value the page doesn't declare stays as the text it reads as", () => {
        expect(tokensToRichText([{ text: "Hi " }, { token: "guest" }, { text: ", " }, { token: "name" }], new Set(["name"]))).toEqual([{ text: "Hi {guest}, " }, { value: "name" }]);
        expect(tokensToRichText([{ token: "a" }, { token: "b" }], new Set())).toEqual([{ text: "{a}{b}" }]);
    });
});

describe("ShowWhenField condition helpers", () => {
    test("offers more/less only for number values", () => {
        expect(allowedConditionOps("number")).toEqual(["is", "isNot", "more", "less"]);
        expect(allowedConditionOps("text")).toEqual(["is", "isNot"]);
        expect(allowedConditionOps("list")).toEqual(["is", "isNot"]);
        expect(allowedConditionOps(undefined)).toEqual(["is", "isNot"]);
    });

    test("builds sensible default conditions", () => {
        expect(defaultConditionForValue({ name: "players", type: "number" })).toEqual({
            value: "players",
            op: "is",
            to: 0,
        });
        expect(defaultConditionForValue({ name: "status", type: "text" })).toEqual({
            value: "status",
            op: "is",
            to: "",
        });
    });

    test("coerces operator and comparison value when switching value types", () => {
        expect(
            coerceConditionForValue(
                { value: "players", op: "more", to: 5 },
                { name: "status", type: "text" },
            ),
        ).toEqual({ value: "status", op: "is", to: "5" });

        expect(
            coerceConditionForValue(
                { value: "status", op: "isNot", to: "42" },
                { name: "players", type: "number" },
            ),
        ).toEqual({ value: "players", op: "isNot", to: 42 });

        expect(
            coerceConditionForValue(
                { value: "status", op: "is", to: "online" },
                { name: "players", type: "number" },
            ),
        ).toEqual({ value: "players", op: "is", to: 0 });
    });
});

describe("ShowWhenField number draft", () => {
    test("keeps empty and partial numbers local without emitting a fallback value", () => {
        for (const raw of ["", "   ", "-", "+", ".", "-.", "1e", "1e-", "abc", "Infinity", "NaN"]) {
            expect(parseNumberDraft(raw)).toBeNull();
            const res = applyNumberDraftInput(raw, 5);
            expect(res).toEqual({ draft: raw });
            expect(res.commit).toBeUndefined();
            expect(formatNumberDraft(res.draft, 5)).toBe(raw);
        }
    });

    test("commits valid numbers including explicit zero, negatives, and decimals", () => {
        expect(applyNumberDraftInput("0", 5)).toEqual({ draft: "0", commit: 0 });
        expect(applyNumberDraftInput("-3", 5)).toEqual({ draft: "-3", commit: -3 });
        expect(applyNumberDraftInput("-0.5", 5)).toEqual({ draft: "-0.5", commit: -0.5 });
        expect(applyNumberDraftInput(" 42 ", 5)).toEqual({ draft: " 42 ", commit: 42 });

        // Normalizes -0 to 0 while keeping the user's "-0" text as they type "-0.5".
        const negZero = applyNumberDraftInput("-0", 5);
        expect(negZero.draft).toBe("-0");
        expect(Object.is(negZero.commit, 0)).toBe(true);

        // Doesn't re-emit when the parsed number matches the condition's current value.
        expect(applyNumberDraftInput("5", 5)).toEqual({ draft: "5", commit: undefined });
        expect(applyNumberDraftInput("5.", 5)).toEqual({ draft: "5.", commit: undefined });
    });

    test("reverts to the condition's current number when draft clears on blur", () => {
        let conditionTo = 5;
        let draft: string | null = null;
        const emitted: number[] = [];

        const type = (raw: string) => {
            const next = applyNumberDraftInput(raw, conditionTo);
            draft = next.draft;
            if (next.commit !== undefined) {
                conditionTo = next.commit;
                emitted.push(next.commit);
            }
        };
        const blur = () => {
            draft = null;
        };

        // Clearing and typing "-" emit nothing; blur restores "5".
        type("");
        expect(formatNumberDraft(draft, conditionTo)).toBe("");
        type("-");
        expect(formatNumberDraft(draft, conditionTo)).toBe("-");
        expect(emitted).toEqual([]);
        expect(conditionTo).toBe(5);

        blur();
        expect(formatNumberDraft(draft, conditionTo)).toBe("5");
        expect(emitted).toEqual([]);

        // Typing a valid number commits it and keeps it after blur.
        type("-");
        type("-12");
        expect(emitted).toEqual([-12]);
        expect(conditionTo).toBe(-12);
        blur();
        expect(formatNumberDraft(draft, conditionTo)).toBe("-12");
    });

    test("reconciles local draft against external condition updates", () => {
        // Keeps an in-progress draft whose parsed value matches the update we just emitted.
        expect(reconcileNumberDraft("1.", 1, false)).toBe("1.");
        expect(reconcileNumberDraft("-0", 0, false)).toBe("-0");

        // Drops the draft when the condition changes externally or switches values.
        expect(reconcileNumberDraft("", 10, false)).toBeNull();
        expect(reconcileNumberDraft("1.", 99, false)).toBeNull();
        expect(reconcileNumberDraft("5", 5, true)).toBeNull();
        expect(reconcileNumberDraft(null, 5, false)).toBeNull();
    });
});
