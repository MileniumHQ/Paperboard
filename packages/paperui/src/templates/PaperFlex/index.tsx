import styles from "./index.module.css";
import {
    splitProps,
    createSignal,
    onCleanup,
    Show,
    type JSX,
    type ParentProps,
} from "solid-js";
import type { PaperSpacing, PaperBackgroundSurface } from "../../types";
import { resolveSpacing, resolveBackground } from "../../utils/theme";
import {
    PaperLayoutContext,
    resolveLayoutStyles,
    type PaperLayoutProps,
    type PaperLayoutContextValue,
} from "../../contexts/layout";
import { mergeStyle } from "../../utils/style";
import { cx } from "../../utils/cx";
import { createElementNarrow } from "../../utils/elementNarrow";

export type PaperFlexSpacing = PaperSpacing;
export type PaperFlexGap = PaperFlexSpacing;
export type PaperFlexPadding = PaperFlexSpacing;
export type PaperFlexBackground = PaperBackgroundSurface | (string & {});

// Centered content taller than its box (a wizard step in a short window)
// starts at the top, where it can be scrolled to, instead of spilling past
// both ends; "safe" where the browser has it
const CENTER = typeof CSS !== "undefined" && CSS.supports("justify-content", "safe center") ? "safe center" : "center";

export interface PaperFlexProps
    extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "onResize">,
        PaperLayoutProps {
    direction?: "row" | "column" | "row-reverse" | "column-reverse";
    align?: JSX.CSSProperties["align-items"];
    justify?: JSX.CSSProperties["justify-content"];
    center?: boolean;
    background?: PaperFlexBackground;
    gap?: PaperFlexGap;
    padding?: PaperFlexPadding;
    paddingX?: PaperFlexPadding;
    paddingY?: PaperFlexPadding;
    wrap?: boolean | JSX.CSSProperties["flex-wrap"];
    /** stacks a row into a full-width column below PAPER_PANEL_COMPACT_WIDTH */
    stackWhenNarrow?: boolean;
    resizable?: boolean;
    onResize?: (size: { width?: number; height?: number }) => void;
}

export function PaperFlex(props: ParentProps<PaperFlexProps>) {
    let containerRef: HTMLDivElement | undefined;

    const [local, rest] = splitProps(props, [
        "direction",
        "align",
        "justify",
        "center",
        "fullWidth",
        "fullHeight",
        "background",
        "gap",
        "padding",
        "paddingX",
        "paddingY",
        "wrap",
        "stackWhenNarrow",
        "overflow",
        "overflowX",
        "overflowY",
        "scrollable",
        "flex",
        "shrink",
        "grow",
        "minWidth",
        "minHeight",
        "maxWidth",
        "maxHeight",
        "width",
        "height",
        "resizable",
        "onResize",
        "ref",
        "class",
        "classList",
        "style",
        "children",
    ]);

    const [resizedWidth, setResizedWidth] = createSignal<number | null>(null);
    const [resizedHeight, setResizedHeight] = createSignal<number | null>(null);
    const [isDragging, setIsDragging] = createSignal(false);

    const isRow = () =>
        local.direction === "row" || local.direction === "row-reverse";

    const stacked = createElementNarrow(
        () => containerRef,
        () => Boolean(local.stackWhenNarrow) && isRow(),
    );

    const effectiveDirection = () =>
        stacked() ? "column" : local.direction || "column";

    const assignRef = (el: HTMLDivElement) => {
        containerRef = el;
        if (typeof local.ref === "function") local.ref(el);
    };

    // a drag still going when this unmounts takes its window listeners with it
    let endDrag: (() => void) | undefined;
    onCleanup(() => endDrag?.());

    const handlePointerDown = (e: PointerEvent) => {
        if (!containerRef) return;
        e.preventDefault();
        endDrag?.();

        const handleEl = e.currentTarget as HTMLElement;
        handleEl.setPointerCapture(e.pointerId);
        setIsDragging(true);

        const rect = containerRef.getBoundingClientRect();
        const computed = window.getComputedStyle(containerRef);

        const startX = e.clientX;
        const startY = e.clientY;
        const startW = rect.width;
        const startH = rect.height;

        const parsePx = (val: string, fallback: number) => {
            const num = parseFloat(val);
            return isNaN(num) || num <= 0 ? fallback : num;
        };

        const minW = parsePx(computed.minWidth, 160);
        const maxW = parsePx(computed.maxWidth, window.innerWidth * 0.8);
        const minH = parsePx(computed.minHeight, 100);
        const maxH = parsePx(computed.maxHeight, window.innerHeight * 0.8);

        const handlePointerMove = (moveEv: PointerEvent) => {
            if (isRow()) {
                const deltaX =
                    local.direction === "row-reverse"
                        ? startX - moveEv.clientX
                        : moveEv.clientX - startX;
                const newW = Math.max(minW, Math.min(maxW, startW + deltaX));
                setResizedWidth(newW);
                local.onResize?.({ width: newW });
            } else {
                const deltaY =
                    local.direction === "column-reverse"
                        ? startY - moveEv.clientY
                        : moveEv.clientY - startY;
                const newH = Math.max(minH, Math.min(maxH, startH + deltaY));
                setResizedHeight(newH);
                local.onResize?.({ height: newH });
            }
        };

        const stop = () => {
            endDrag = undefined;
            window.removeEventListener("pointermove", handlePointerMove);
            window.removeEventListener("pointerup", handlePointerUp);
        };

        const handlePointerUp = (upEv: PointerEvent) => {
            handleEl.releasePointerCapture(upEv.pointerId);
            setIsDragging(false);
            stop();
        };

        endDrag = stop;
        window.addEventListener("pointermove", handlePointerMove);
        window.addEventListener("pointerup", handlePointerUp);
    };

    const style = () => {
        const gapVal = local.gap ? resolveSpacing(local.gap) : undefined;
        const paddingVal = local.padding
            ? resolveSpacing(local.padding)
            : undefined;
        const paddingXVal = local.paddingX
            ? resolveSpacing(local.paddingX)
            : undefined;
        const paddingYVal = local.paddingY
            ? resolveSpacing(local.paddingY)
            : undefined;
        const bgVal = local.background
            ? resolveBackground(local.background)
            : undefined;

        const layoutStyle = resolveLayoutStyles(local);

        const base: JSX.CSSProperties = {
            // the hidden attribute hides it, as it would any element: the
            // inline display would otherwise win over the browser's own rule
            display: props.hidden ? "none" : "flex",
            "flex-direction": effectiveDirection(),
            "align-items": stacked()
                ? "stretch"
                : local.align ?? (local.center ? CENTER : undefined),
            "justify-content":
                local.justify ?? (local.center ? CENTER : undefined),
            "flex-wrap":
                typeof local.wrap === "boolean"
                    ? local.wrap
                        ? "wrap"
                        : "nowrap"
                    : local.wrap,
            gap: gapVal,
            padding: paddingVal,
            "padding-left": paddingXVal,
            "padding-right": paddingXVal,
            "padding-top": paddingYVal,
            "padding-bottom": paddingYVal,
            background: bgVal,
            ...layoutStyle,
        };
        // a dragged size wins over the layout props: a flex share or a token
        // size is where a resizable starts, not where it must stay. It still
        // shrinks when its parent does.
        const dragged = isRow() ? resizedWidth() : resizedHeight();
        if (dragged !== null) {
            base[isRow() ? "width" : "height"] = `${dragged}px`;
            base.flex = "0 1 auto";
        }

        return mergeStyle(base, local.style);
    };

    const handleClass = () => {
        switch (local.direction) {
            case "row":
                return styles.resizeHandleRow;
            case "row-reverse":
                return styles.resizeHandleRowReverse;
            case "column-reverse":
                return styles.resizeHandleColumnReverse;
            case "column":
            default:
                return styles.resizeHandleColumn;
        }
    };

    const layoutContextValue: PaperLayoutContextValue = {
        // read when used, so children follow a direction that changes
        get direction() {
            return effectiveDirection();
        },
        parentIsFlex: true,
    };

    return (
        <PaperLayoutContext.Provider value={layoutContextValue}>
            <div
                ref={assignRef}
                {...rest}
                class={cx(styles.PaperFlex, local.class)}
                classList={local.classList}
                style={style()}
            >
                {local.children}
                <Show when={local.resizable}>
                    <div
                        class={cx(
                            handleClass(),
                            isDragging() ? styles.isDragging : "",
                        )}
                        onPointerDown={handlePointerDown}
                    />
                </Show>
            </div>
        </PaperLayoutContext.Provider>
    );
}
