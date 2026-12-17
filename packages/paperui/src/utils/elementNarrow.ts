import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js";
import { PAPER_PANEL_COMPACT_WIDTH } from "../templates/PaperPanel";

/**
 * Tracks whether an element's own border-box width is below `threshold`
 * (defaults to PAPER_PANEL_COMPACT_WIDTH). When `enabled` is false no
 * ResizeObserver is attached and the accessor returns false.
 */
export function createElementNarrow(
    getEl: () => HTMLElement | undefined,
    enabled: Accessor<boolean> = () => true,
    threshold = PAPER_PANEL_COMPACT_WIDTH,
): Accessor<boolean> {
    const [narrow, setNarrow] = createSignal(
        typeof window !== "undefined" && window.innerWidth < threshold,
    );

    createEffect(
        on(enabled, (active) => {
            if (!active) {
                setNarrow(false);
                return;
            }
            const el = getEl();
            if (!el) return;
            const measure = (width: number) => {
                if (width > 0) setNarrow(width < threshold);
            };
            measure(el.getBoundingClientRect().width);
            if (typeof ResizeObserver === "undefined") return;
            const observer = new ResizeObserver((items) => {
                const w =
                    items[0]?.borderBoxSize?.[0]?.inlineSize ??
                    el.getBoundingClientRect().width;
                if (typeof w === "number") measure(w);
            });
            observer.observe(el);
            onCleanup(() => observer.disconnect());
        }),
    );

    return () => enabled() && narrow();
}
