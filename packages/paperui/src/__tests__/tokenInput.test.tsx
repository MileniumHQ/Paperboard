import { render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { describe, expect, test } from "vitest";
import {
    findTokenTrigger,
    normalizeTokens,
    PaperTokenInput,
    parseTokenText,
    sliceTokens,
    spliceTokens,
    tokensToPlainText,
    tokenTextLength,
    type PaperTokenText,
} from "../index";
import { isInToken, offsetOf, pointAt, readTokens, renderTokens } from "../components/PaperTokenInput/dom";

const UP: PaperTokenText = [{ text: "Up " }, { token: "uptime" }, { text: " now" }];

describe("token text", () => {
    test("a token is one character", () => {
        expect(tokenTextLength(UP)).toBe(8);
        expect(sliceTokens(UP, 2, 4)).toEqual([{ text: " " }, { token: "uptime" }]);
        expect(sliceTokens(UP, 3, 4)).toEqual([{ token: "uptime" }]);
    });

    test("an edit replaces a range and keeps one form", () => {
        // deleting the token joins the text around it
        expect(spliceTokens(UP, 3, 4, [])).toEqual([{ text: "Up  now" }]);
        // a token typed into the middle of a word splits it
        expect(spliceTokens([{ text: "abcd" }], 2, 2, [{ token: "x" }])).toEqual([{ text: "ab" }, { token: "x" }, { text: "cd" }]);
        expect(spliceTokens(UP, 0, 8, [{ text: "" }])).toEqual([]);
        expect(normalizeTokens([{ text: "a" }, { text: "" }, { text: "b" }, { token: "t" }, { token: "t" }])).toEqual([{ text: "ab" }, { token: "t" }, { token: "t" }]);
    });

    test("the clipboard form reads back, and anything else is refused", () => {
        expect(parseTokenText(JSON.stringify(UP))).toEqual(UP);
        expect(parseTokenText("{uptime}")).toBeNull();
        expect(parseTokenText('[{"value":"x"}]')).toBeNull();
        expect(parseTokenText('{"text":"x"}')).toBeNull();
        expect(tokensToPlainText(UP)).toBe("Up {uptime} now");
    });

    test("`{` opens a search up to the caret, in the same run of text", () => {
        const text: PaperTokenText = [{ text: "Hi {up" }, { token: "t" }, { text: "x {a}b" }];
        expect(findTokenTrigger(text, 6)).toEqual({ start: 3, query: "up" });
        expect(findTokenTrigger(text, 4)).toEqual({ start: 3, query: "" });
        expect(findTokenTrigger(text, 3)).toBeNull();
        // right after a token: no run of text holds the caret yet
        expect(findTokenTrigger(text, 7)).toBeNull();
        expect(findTokenTrigger(text, 11)).toEqual({ start: 9, query: "a" });
        expect(findTokenTrigger(text, 13)).toBeNull();
        expect(findTokenTrigger([{ text: "{a\nb" }], 4)).toBeNull();
    });
});

describe("the field's DOM", () => {
    const makeToken = (token: string) => {
        const element = document.createElement("span");
        element.textContent = token;
        return element;
    };

    test("text round-trips through the DOM, and every offset through a DOM point", () => {
        const root = document.createElement("div");
        for (const text of [UP, [{ token: "a" }, { token: "b" }], [{ text: "line\n" }], [] as PaperTokenText]) {
            renderTokens(root, text, makeToken);
            expect(readTokens(root)).toEqual(text);
            for (let offset = 0; offset <= tokenTextLength(text); offset++) {
                const point = pointAt(root, offset);
                expect(offsetOf(root, point.node, point.offset)).toBe(offset);
            }
        }
    });

    test("beside a token the caret is in the neighbouring text", () => {
        const root = document.createElement("div");
        renderTokens(root, UP, makeToken);
        expect(pointAt(root, 3)).toEqual({ node: root.childNodes[0], offset: 3 });
        expect(pointAt(root, 4)).toEqual({ node: root.childNodes[2], offset: 0 });
    });

    test("a point inside a token is before it at its start, after it anywhere else", () => {
        const root = document.createElement("div");
        renderTokens(root, UP, makeToken);
        const label = root.childNodes[1]!.firstChild!;
        expect(offsetOf(root, label, 0)).toBe(3);
        expect(offsetOf(root, label, 3)).toBe(4);
        expect(offsetOf(root, label, 6)).toBe(4);
        // a selection's ends inside a token take the token whole
        expect(offsetOf(root, label, 3, "before")).toBe(3);
        expect(offsetOf(root, label, 0, "after")).toBe(4);
        // the field moves such a point out, since typing there does nothing
        expect(isInToken(root, label)).toBe(true);
        expect(isInToken(root, root.childNodes[0]!)).toBe(false);
        expect(isInToken(root, root)).toBe(false);
    });

    test("text the browser wrapped (in composition) still reads back", () => {
        const root = document.createElement("div");
        root.innerHTML = 'a<span data-paper-token="t">t</span><span>b<br>c</span>';
        expect(readTokens(root)).toEqual([{ text: "a" }, { token: "t" }, { text: "b\nc" }]);
        expect(offsetOf(root, root.childNodes[2]!.lastChild!, 1)).toBe(5);
    });
});

describe("PaperTokenInput", () => {
    const setup = (initial: PaperTokenText = UP) => {
        const [value, setValue] = createSignal<PaperTokenText>(initial);
        const changes: PaperTokenText[] = [];
        const view = render(() => (
            <PaperTokenInput
                label="Text"
                value={value()}
                options={[{ token: "uptime" }, { token: "players" }]}
                onChange={(next) => {
                    changes.push(next);
                    setValue(next);
                }}
            />
        ));
        const editor = view.container.querySelector<HTMLElement>("[role=combobox]")!;
        const caret = (anchor: number, focus = anchor) => {
            const a = pointAt(editor, anchor);
            const f = pointAt(editor, focus);
            document.getSelection()!.setBaseAndExtent(a.node, a.offset, f.node, f.offset);
        };
        const input = (inputType: string, data: string | null = null) =>
            editor.dispatchEvent(new InputEvent("beforeinput", { inputType, data, bubbles: true, cancelable: true }));
        const clipboard = (type: "copy" | "cut" | "paste", data: Record<string, string> = {}) => {
            const event = new Event(type, { bubbles: true, cancelable: true });
            Object.defineProperty(event, "clipboardData", {
                value: { getData: (kind: string) => data[kind] ?? "", setData: (kind: string, text: string) => void (data[kind] = text) },
            });
            editor.dispatchEvent(event);
            return data;
        };
        return { value, setValue, changes, editor, caret, input, clipboard };
    };

    test("shows its text as text and tokens", () => {
        const { editor } = setup();
        expect(readTokens(editor)).toEqual(UP);
        expect(editor.querySelector("[data-paper-token]")!.getAttribute("contenteditable")).toBe("false");
    });

    test("Backspace after a token and Delete before it remove it whole", () => {
        const { value, caret, input } = setup();
        caret(4);
        input("deleteContentBackward");
        expect(value()).toEqual([{ text: "Up  now" }]);

        const other = setup();
        other.caret(3);
        other.input("deleteContentForward");
        expect(other.value()).toEqual([{ text: "Up  now" }]);
    });

    test("typing replaces the selection, a token in it too", () => {
        const { value, caret, input, editor } = setup();
        caret(2, 5);
        input("insertText", "!");
        expect(value()).toEqual([{ text: "Up!now" }]);
        // the caret is after what was typed
        const sel = document.getSelection()!;
        expect(offsetOf(editor, sel.focusNode!, sel.focusOffset)).toBe(3);
    });

    test("one line: a pasted line break is a space, and Enter adds nothing", () => {
        const { value, caret, input, clipboard } = setup([{ text: "ab" }]);
        caret(1);
        input("insertParagraph");
        expect(value()).toEqual([{ text: "ab" }]);
        clipboard("paste", { "text/plain": "x\ny" });
        expect(value()).toEqual([{ text: "ax yb" }]);
    });

    test("copy and paste keep tokens; plain text from outside stays text", () => {
        const { value, caret, clipboard } = setup();
        caret(3, 4);
        const copied = clipboard("copy");
        expect(copied["text/plain"]).toBe("{uptime}");

        caret(8);
        clipboard("paste", copied);
        expect(value()).toEqual([...UP, { token: "uptime" }]);

        caret(0);
        clipboard("paste", { "text/plain": "{players} " });
        expect(value()[0]).toEqual({ text: "{players} Up " });
    });

    test("cut takes the token out and puts it on the clipboard", () => {
        const { value, caret, clipboard } = setup();
        caret(2, 4);
        const cut = clipboard("cut");
        expect(value()).toEqual([{ text: "Up now" }]);
        expect(parseTokenText(cut["application/x-paper-tokens+json"]!)).toEqual([{ text: " " }, { token: "uptime" }]);
    });

    test("undo and redo step back through edits, typing undone as one", () => {
        const { value, caret, input, editor } = setup([{ text: "ab" }]);
        caret(2);
        input("insertText", "c");
        input("insertText", "d");
        caret(0, 4);
        input("deleteContentBackward");
        expect(value()).toEqual([]);

        const key = (init: KeyboardEventInit) => editor.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }));
        key({ key: "z", ctrlKey: true });
        expect(value()).toEqual([{ text: "abcd" }]);
        key({ key: "z", ctrlKey: true });
        expect(value()).toEqual([{ text: "ab" }]);
        key({ key: "z", ctrlKey: true, shiftKey: true });
        expect(value()).toEqual([{ text: "abcd" }]);
        input("historyRedo");
        expect(value()).toEqual([]);
    });

    test("text the parent sets is drawn; the same text again leaves the field as it is", () => {
        const { setValue, editor, changes } = setup();
        const token = editor.querySelector("[data-paper-token]");
        setValue(UP.map((segment) => ({ ...segment })));
        expect(editor.querySelector("[data-paper-token]")).toBe(token);

        setValue([{ token: "players" }]);
        expect(readTokens(editor)).toEqual([{ token: "players" }]);
        // the parent's own change isn't sent back to it
        expect(changes).toHaveLength(0);
    });
});
