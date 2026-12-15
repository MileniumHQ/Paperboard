import { afterEach, expect, test, vi } from "vitest";
import { render } from "@solidjs/testing-library";
import { PAPER_PANEL_COMPACT_WIDTH, PaperFlex, usePaperLayout } from "../index";

type ObserverCallback = (entries: Array<{ borderBoxSize: Array<{ inlineSize: number }> }>) => void;

function stubResizeObserver() {
    const callbacks = new Map<Element, ObserverCallback>();
    const observe = vi.fn((el: Element, cb: ObserverCallback) => callbacks.set(el, cb));
    const disconnect = vi.fn((el: Element | undefined) => {
        if (el) callbacks.delete(el);
    });

    vi.stubGlobal(
        "ResizeObserver",
        class {
            private readonly cb: ObserverCallback;
            private el: Element | undefined;
            constructor(cb: ObserverCallback) {
                this.cb = cb;
            }
            observe(el: Element) {
                this.el = el;
                observe(el, this.cb);
            }
            unobserve() {}
            disconnect() {
                disconnect(this.el);
            }
        },
    );

    const resize = (el: Element, width: number) => {
        callbacks.get(el)?.([{ borderBoxSize: [{ inlineSize: width }] }]);
    };

    return { observe, disconnect, resize };
}

afterEach(() => {
    vi.unstubAllGlobals();
});

test("stackWhenNarrow stacks a row below PAPER_PANEL_COMPACT_WIDTH and restores it when wider", () => {
    const { resize } = stubResizeObserver();
    function Child() {
        const layout = usePaperLayout();
        return <span data-dir={layout?.direction}>{layout?.direction}</span>;
    }

    const { container } = render(() => (
        <PaperFlex direction="row" align="center" gap="full" stackWhenNarrow>
            <Child />
        </PaperFlex>
    ));
    const flex = container.firstElementChild as HTMLElement;

    resize(flex, PAPER_PANEL_COMPACT_WIDTH);
    expect(flex.style.flexDirection).toBe("row");
    expect(flex.style.alignItems).toBe("center");
    expect(flex.style.gap).not.toBe("");
    expect(flex.firstElementChild?.getAttribute("data-dir")).toBe("row");

    resize(flex, PAPER_PANEL_COMPACT_WIDTH - 1);
    expect(flex.style.flexDirection).toBe("column");
    expect(flex.style.alignItems).toBe("stretch");
    expect(flex.style.gap).not.toBe("");
    expect(flex.firstElementChild?.getAttribute("data-dir")).toBe("column");

    resize(flex, 800);
    expect(flex.style.flexDirection).toBe("row");
    expect(flex.style.alignItems).toBe("center");
    expect(flex.firstElementChild?.getAttribute("data-dir")).toBe("row");
});

test("row-reverse stacks in reading order when narrow", () => {
    const { resize } = stubResizeObserver();
    const { container } = render(() => (
        <PaperFlex direction="row-reverse" stackWhenNarrow>
            <span>First</span>
            <span>Second</span>
        </PaperFlex>
    ));
    const flex = container.firstElementChild as HTMLElement;

    resize(flex, 800);
    expect(flex.style.flexDirection).toBe("row-reverse");

    resize(flex, 390);
    expect(flex.style.flexDirection).toBe("column");
    expect(flex.style.alignItems).toBe("stretch");
});

test("off by default and ignored on columns without attaching an observer", () => {
    const { observe } = stubResizeObserver();
    const { container: rowContainer } = render(() => (
        <PaperFlex direction="row">
            <span>A</span>
        </PaperFlex>
    ));
    const { container: colContainer } = render(() => (
        <PaperFlex direction="column" stackWhenNarrow>
            <span>B</span>
        </PaperFlex>
    ));

    expect(observe).not.toHaveBeenCalled();
    expect((rowContainer.firstElementChild as HTMLElement).style.flexDirection).toBe("row");
    expect((colContainer.firstElementChild as HTMLElement).style.flexDirection).toBe("column");
});
