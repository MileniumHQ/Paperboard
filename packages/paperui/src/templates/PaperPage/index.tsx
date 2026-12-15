import styles from "./index.module.css";
import { splitProps, type JSX, type ParentProps } from "solid-js";
import { resolveSpacing } from "../../utils/theme";
import {
    resolveLayoutStyles,
    type PaperLayoutProps,
} from "../../contexts/layout";
import type { PaperSpacing } from "../../types";
import { mergeStyle } from "../../utils/style";
import { cx } from "../../utils/cx";
import { createElementNarrow } from "../../utils/elementNarrow";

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

    const narrow = createElementNarrow(() => ref);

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
