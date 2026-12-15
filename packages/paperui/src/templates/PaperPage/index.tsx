import styles from "./index.module.css";
import { createSignal, onCleanup, onMount, splitProps, type JSX, type ParentProps } from "solid-js";
import { resolveSpacing } from "../../utils/theme";
import {
    resolveLayoutStyles,
    type PaperLayoutProps,
} from "../../contexts/layout";
import type { PaperSpacing } from "../../types";
import { mergeStyle } from "../../utils/style";
import { cx } from "../../utils/cx";
import { PAPER_PANEL_COMPACT_WIDTH } from "../PaperPanel";

export type PaperPageWidth = "standard" | "wide" | "full";

export interface PaperPageProps
    extends JSX.HTMLAttributes<HTMLDivElement>,
        Omit<PaperLayoutProps, "width"> {
    /** column width; standard keeps content readable at 992px (--paper-page-width) */
    width?: PaperPageWidth;
    padding?: PaperSpacing;
    gap?: PaperSpacing;
}

/**
 * The centered content column used inside a page-variant interface item.
 * Replaces the per-panel `.page` class: full width up to a token, padded,
 * gapped, and centered.
 */
export function PaperPage(props: ParentProps<PaperPageProps>) {
    let ref: HTMLDivElement | undefined;
    // layout props split apart: the style getter must never read children,
    // or every restyle would build the page's contents again
    const [local, layout, rest] = splitProps(props, [
        "width",
        "padding",
        "gap",
        "ref",
        "class",
        "classList",
        "style",
        "children",
    ], [
        "flex",
        "shrink",
        "grow",
        "minWidth",
        "minHeight",
        "maxWidth",
        "maxHeight",
        "height",
        "fullWidth",
        "fullHeight",
        "scrollable",
        "overflow",
        "overflowX",
        "overflowY",
    ]);

    const [narrow, setNarrow] = createSignal(
        typeof window !== "undefined" && window.innerWidth < PAPER_PANEL_COMPACT_WIDTH,
    );

    onMount(() => {
        if (!ref) return;
        const measure = (width: number) => {
            if (width > 0) setNarrow(width < PAPER_PANEL_COMPACT_WIDTH);
        };
        measure(ref.getBoundingClientRect().width);
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver((items) => {
            const w = items[0]?.borderBoxSize?.[0]?.inlineSize ?? ref?.getBoundingClientRect().width;
            if (typeof w === "number") measure(w);
        });
        observer.observe(ref);
        onCleanup(() => observer.disconnect());
    });

    const assignRef = (el: HTMLDivElement) => {
        ref = el;
        if (typeof local.ref === "function") local.ref(el);
    };

    const className = () =>
        cx(
            styles.PaperPage,
            local.width ? styles[local.width] : "",
            narrow() ? styles.narrow : "",
            local.class,
        );

    const pageStyle = () => mergeStyle(
        {
            // width names the column here, not a size token
            ...resolveLayoutStyles(layout),
            ...(local.padding !== undefined ? { padding: resolveSpacing(local.padding) } : {}),
            ...(local.gap !== undefined ? { gap: resolveSpacing(local.gap) } : {}),
        },
        local.style,
    );

    return (
        <div ref={assignRef} {...rest} class={className()} classList={local.classList} style={pageStyle()}>
            {local.children}
        </div>
    );
}
