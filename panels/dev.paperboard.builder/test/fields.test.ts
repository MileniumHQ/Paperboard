import { readFileSync } from "node:fs";
import { plugin } from "bun";
import { describe, expect, mock, test } from "bun:test";
import type { RichText, ValueDefinition } from "../src/lib/contract";
import {
    CHIP_ATTR,
    domToRichText,
    filterValues,
    findValueTrigger,
    normalizeRichText,
    renderRichTextToDom,
    richTextEqual,
    richTextToPlainText,
    type RichTextDomContainer,
    type RichTextDomFactory,
    type RichTextDomNode,
} from "../src/fields/richText";
import {
    allowedConditionOps,
    coerceConditionForValue,
    defaultConditionForValue,
} from "../src/fields/condition";

// Bun's default TSX transform targets `solid-js/jsx-dev-runtime`, which doesn't
// export `jsxDEV`, and PaperUI's bundle touches `window` on import. Stub both
// so `ShowWhenField.tsx`'s exported draft helpers can be imported directly.
const tsxTranspiler = new Bun.Transpiler({
    loader: "tsx",
    tsconfig: JSON.stringify({
        compilerOptions: { jsx: "react", jsxFactory: "void", jsxFragmentFactory: "void" },
    }),
});
mock.module("@mileniumhq/paperui", () => ({
    cx: () => "",
    PaperButton: () => null,
    PaperIcon: () => null,
    PaperInput: () => null,
    PaperSelectMenu: () => null,
    PaperSelectMenuItem: () => null,
    PaperText: () => null,
}));
plugin({
    name: "show-when-field-tsx",
    setup(build) {
        build.onLoad({ filter: /ShowWhenField\.tsx$/ }, (args) => ({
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

class FakeNode implements RichTextDomNode {
    readonly nodeType: number;
    nodeValue: string | null;
    readonly tagName?: string;
    readonly childNodes: FakeNode[] = [];
    private attrs = new Map<string, string>();

    constructor(nodeType: number, valueOrTag: string) {
        this.nodeType = nodeType;
        if (nodeType === 3) {
            this.nodeValue = valueOrTag;
        } else {
            this.nodeValue = null;
            this.tagName = valueOrTag.toUpperCase();
        }
    }

    getAttribute(name: string): string | null {
        return this.attrs.get(name) ?? null;
    }

    setAttribute(name: string, value: string): void {
        this.attrs.set(name, value);
    }

    append(...nodes: FakeNode[]): this {
        this.childNodes.push(...nodes);
        return this;
    }

    replaceChildren(...nodes: FakeNode[]): void {
        this.childNodes.length = 0;
        this.childNodes.push(...nodes);
    }
}

const fakeFactory: RichTextDomFactory<FakeNode> = {
    createTextNode: (data) => new FakeNode(3, data),
    createElement: (tag) => new FakeNode(1, tag),
};

function makeFakeChip(name: string): FakeNode {
    const chip = fakeFactory.createElement("span");
    chip.setAttribute(CHIP_ATTR, name);
    const icon = fakeFactory.createElement("span").append(fakeFactory.createTextNode("data_object"));
    const label = fakeFactory.createElement("span").append(fakeFactory.createTextNode(name));
    return chip.append(icon, label);
}

function roundTrip(input: RichText, options?: { multiline?: boolean }): RichText {
    const root: FakeNode & RichTextDomContainer<FakeNode> = fakeFactory.createElement("div");
    renderRichTextToDom(root, input, makeFakeChip, fakeFactory, options);
    return domToRichText(root, options);
}

describe("normalizeRichText", () => {
    test("merges adjacent text segments and drops empty ones", () => {
        expect(
            normalizeRichText([
                { text: "" },
                { text: "Hello " },
                { text: "world" },
                { text: "" },
                { value: "players" },
                { text: "" },
                { text: " online" },
                { text: "!" },
            ]),
        ).toEqual([{ text: "Hello world" }, { value: "players" }, { text: " online!" }]);
    });

    test("returns empty array when only empty text segments exist", () => {
        expect(normalizeRichText([{ text: "" }, { text: "" }])).toEqual([]);
    });

    test("keeps adjacent chips distinct", () => {
        expect(normalizeRichText([{ value: "first" }, { text: "" }, { value: "second" }])).toEqual([
            { value: "first" },
            { value: "second" },
        ]);
    });
});

describe("richTextEqual", () => {
    test("compares normalized forms", () => {
        expect(
            richTextEqual(
                [{ text: "Hi " }, { text: "there" }, { value: "name" }],
                [{ text: "Hi there" }, { value: "name" }, { text: "" }],
            ),
        ).toBe(true);
        expect(richTextEqual([{ value: "a" }], [{ value: "b" }])).toBe(false);
        expect(richTextEqual([{ text: "a" }], [{ value: "a" }])).toBe(false);
    });
});

describe("DOM <-> RichText round trip", () => {
    test("round-trips empty, plain text, mixed chips, and adjacent chips", () => {
        const cases: RichText[] = [
            [],
            [{ text: "Plain title" }],
            [{ value: "status" }],
            [{ text: "Players: " }, { value: "online" }, { text: " / " }, { value: "max" }],
            [{ value: "a" }, { value: "b" }],
            [{ text: "Missing: " }, { value: "deleted_value" }],
        ];
        for (const c of cases) {
            expect(roundTrip(c)).toEqual(c);
        }
    });

    test("does not leak chip icon ligature text into RichText", () => {
        const result = roundTrip([{ value: "serverName" }]);
        expect(result).toEqual([{ value: "serverName" }]);
    });

    test("round-trips multiline text including trailing newline sentinel", () => {
        const cases: RichText[] = [
            [{ text: "Line 1\nLine 2" }],
            [{ text: "Line 1\n" }],
            [{ text: "Hello " }, { value: "user" }, { text: "\nWelcome back!\n" }],
        ];
        for (const c of cases) {
            expect(roundTrip(c, { multiline: true })).toEqual(c);
        }
    });

    test("parses browser-created block divs and brs in multiline mode", () => {
        const root = fakeFactory.createElement("div");
        root.append(
            fakeFactory.createElement("div").append(fakeFactory.createTextNode("First "), makeFakeChip("x")),
            fakeFactory.createElement("div").append(fakeFactory.createElement("br")),
            fakeFactory.createElement("div").append(fakeFactory.createTextNode("Third")),
        );
        expect(domToRichText(root, { multiline: true })).toEqual([
            { text: "First " },
            { value: "x" },
            { text: "\n\nThird" },
        ]);
    });

    test("treats a lone placeholder br in an empty editor as empty RichText", () => {
        const root = fakeFactory.createElement("div").append(fakeFactory.createElement("br"));
        expect(domToRichText(root, { multiline: true })).toEqual([]);
        expect(domToRichText(root, { multiline: false })).toEqual([]);
    });

    test("flattens newlines to spaces in single-line mode and strips zero-width spaces", () => {
        const root = fakeFactory.createElement("div").append(fakeFactory.createTextNode("Hello\u200B\nworld"));
        expect(domToRichText(root, { multiline: false })).toEqual([{ text: "Hello world" }]);
    });

    test("richTextToPlainText formats chips as {name}", () => {
        expect(richTextToPlainText([{ text: "Online: " }, { value: "count" }])).toBe("Online: {count}");
    });
});

describe("value picker trigger and filtering", () => {
    test("finds open `{` trigger before caret", () => {
        expect(findValueTrigger("{")).toEqual({ start: 0, query: "" });
        expect(findValueTrigger("Players: {pl")).toEqual({ start: 9, query: "pl" });
        expect(findValueTrigger("{a} and {b")).toEqual({ start: 8, query: "b" });
    });

    test("returns null when closed or separated by newline", () => {
        expect(findValueTrigger("hello")).toBeNull();
        expect(findValueTrigger("{done}")).toBeNull();
        expect(findValueTrigger("{line1\nline2")).toBeNull();
    });

    test("filters values case-insensitively", () => {
        const values: ValueDefinition[] = [
            { name: "playerCount", type: "number" },
            { name: "ServerStatus", type: "text" },
            { name: "onlinePlayers", type: "list" },
        ];
        expect(filterValues(values, "").map((v) => v.name)).toEqual([
            "playerCount",
            "ServerStatus",
            "onlinePlayers",
        ]);
        expect(filterValues(values, "PLAYER").map((v) => v.name)).toEqual([
            "playerCount",
            "onlinePlayers",
        ]);
        expect(filterValues(values, "xyz")).toEqual([]);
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
