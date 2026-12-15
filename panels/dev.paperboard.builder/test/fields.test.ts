import { describe, expect, test } from "bun:test";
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
