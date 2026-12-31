import styles from "./index.module.css";
import {
    children,
    createEffect,
    on,
    createSignal,
    onCleanup,
    Show,
    splitProps,
    type JSX,
    type ParentProps,
} from "solid-js";
import { ThemedPortal } from "../shared/ThemedPortal";
import { focusablesIn } from "../PaperModal/layer";
import { PaperButton } from "../PaperButton";
import { PaperIcon } from "../PaperIcon";
import { PaperText } from "../PaperText";
import { createNavigationBack } from "../../utils/navigationBack";
import { mergeStyle } from "../../utils/style";
import { cx } from "../../utils/cx";
import { t } from "../../lang";

export type PaperPopoverPlacement = "below" | "above";
export type PaperPopoverCloseReason = "escape" | "outside" | "close";

export interface PaperPopoverProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "title" | "onClose"> {
    open: boolean;
    /** The element the popover points at: usually the button that opens it. */
    anchor: HTMLElement | undefined;
    onClose?: (reason: PaperPopoverCloseReason) => void;
    /** Which side of its anchor it opens on. It flips when there is no room. */
    placement?: PaperPopoverPlacement;
    title?: JSX.Element | string;
    /** Closes on a press outside the popover and its anchor (default true). */
    closeOnOutside?: boolean;
    /**
     * Its content fills it edge to edge, for a PaperList: the popover takes
     * the list's look and its title sits over the list like a group label.
     */
    flush?: boolean;
    /**
     * Its title sits in a bar across the top, the way a PaperModal's does,
     * with a close button when it has onClose: for a popover that is a small
     * window of its own, such as a summary, rather than a menu.
     */
    header?: boolean;
}

// room kept between the popover and the window's edges
const EDGE = 8;
// the tail is a rotated square: its center stays this far inside the box
const TAIL_INSET = 14;

/**
 * Placement for a popover: centered on its anchor, kept inside the
 * viewport, on the requested side unless only the other side has room.
 * The tail's left edge points at the anchor's center wherever the box
 * itself had to move.
 */
export function placePopover(
    anchor: { left: number; right: number; top: number; bottom: number },
    box: { width: number; height: number },
    viewport: { width: number; height: number },
    placement: PaperPopoverPlacement,
    gap: number,
): { left: number; top: number; side: PaperPopoverPlacement; tail: number; maxHeight: number } {
    const center = (anchor.left + anchor.right) / 2;
    const maxLeft = Math.max(EDGE, viewport.width - box.width - EDGE);
    const left = Math.min(maxLeft, Math.max(EDGE, center - box.width / 2));
    const roomBelow = viewport.height - anchor.bottom - gap - EDGE;
    const roomAbove = anchor.top - gap - EDGE;
    const side: PaperPopoverPlacement =
        placement === "below"
            ? roomBelow < box.height && roomAbove > roomBelow ? "above" : "below"
            : roomAbove < box.height && roomBelow > roomAbove ? "below" : "above";
    const top = side === "below" ? anchor.bottom + gap : anchor.top - gap - box.height;
    const tail = Math.min(box.width - TAIL_INSET, Math.max(TAIL_INSET, center - left));
    const maxHeight = Math.max(0, side === "below" ? roomBelow : roomAbove);
    return { left, top: Math.max(EDGE, top), side, tail, maxHeight };
}

// open popovers, newest last: only the topmost one answers Escape and Tab
const openPopovers: HTMLDivElement[] = [];

/**
 * A small bubble pointing at the control that opened it: a list of what a
 * button is doing, a question about it, a short form. It does not dim the
 * page or take focus away from it. Escape and a press outside close it.
 */
export function PaperPopover(props: ParentProps<PaperPopoverProps>) {
    const [local, rest] = splitProps(props, [
        "open",
        "anchor",
        "onClose",
        "placement",
        "title",
        "closeOnOutside",
        "flush",
        "header",
        "class",
        "classList",
        "style",
        "children",
    ]);
    const title = children(() => local.title);
    // one that only its owner closes isn't Back's to close
    createNavigationBack(() => local.open, () => local.onClose?.("escape"), { popup: true, can: () => !!local.onClose });
    let box: HTMLDivElement | undefined;
    const [position, setPosition] = createSignal<ReturnType<typeof placePopover> | null>(null);

    const place = () => {
        if (!box || !local.anchor) return;
        const gap = parseFloat(getComputedStyle(box).getPropertyValue("--popover-gap")) || 10;
        setPosition(
            placePopover(
                local.anchor.getBoundingClientRect(),
                { width: box.offsetWidth, height: box.offsetHeight },
                { width: window.innerWidth, height: window.innerHeight },
                local.placement ?? "below",
                gap,
            ),
        );
    };

    // open, and the anchor it observes: a new anchor is watched instead
    createEffect(on([() => local.open, () => local.anchor], ([open, anchor]) => {
        if (!open) {
            setPosition(null);
            return;
        }
        const current = box;
        if (current) openPopovers.push(current);
        // the anchor moves with layout, the box with its content
        const observer = new ResizeObserver(place);
        if (current) observer.observe(current);
        if (anchor) observer.observe(anchor);
        const onScroll = (event: Event) => {
            if (event.target instanceof Node && current?.contains(event.target)) return;
            place();
        };
        window.addEventListener("scroll", onScroll, true);
        window.addEventListener("resize", place);
        const onKey = (e: KeyboardEvent) => {
            if (!current || openPopovers.at(-1) !== current) return;
            // an inner context menu owns Escape and Tab while it has focus
            if (document.activeElement?.closest("[data-context-level]")) return;
            if (e.key === "Escape") {
                if (e.defaultPrevented) return;
                e.preventDefault();
                e.stopPropagation();
                local.onClose?.("escape");
                return;
            }
            if (e.key === "Tab") {
                const active = document.activeElement;
                const inside = active instanceof Node && current.contains(active);
                if (!inside && active !== local.anchor) return;
                const cycle = focusablesIn(current);
                if (cycle.length === 0) {
                    if (inside) e.preventDefault();
                    return;
                }
                if (!inside) {
                    if (e.shiftKey) return;
                    e.preventDefault();
                    cycle[0]!.focus({ preventScroll: true });
                    return;
                }
                if (e.shiftKey) {
                    if (active === cycle[0] || active === current) {
                        e.preventDefault();
                        cycle.at(-1)!.focus({ preventScroll: true });
                    }
                } else if (active === cycle.at(-1)) {
                    e.preventDefault();
                    cycle[0]!.focus({ preventScroll: true });
                }
            }
        };
        const onOutside = (e: PointerEvent) => {
            if (local.closeOnOutside === false) return;
            const target = e.target instanceof Node ? e.target : null;
            // the anchor's own click opens and closes it
            if (target && (current?.contains(target) || local.anchor?.contains(target))) return;
            local.onClose?.("outside");
        };
        window.addEventListener("keydown", onKey, true);
        document.addEventListener("pointerdown", onOutside, true);
        requestAnimationFrame(place);
        onCleanup(() => {
            const index = current ? openPopovers.indexOf(current) : -1;
            if (index >= 0) openPopovers.splice(index, 1);
            observer.disconnect();
            window.removeEventListener("scroll", onScroll, true);
            window.removeEventListener("resize", place);
            window.removeEventListener("keydown", onKey, true);
            document.removeEventListener("pointerdown", onOutside, true);
        });
    }));

    return (
        <Show when={local.open}>
            <ThemedPortal>
                <div
                    ref={box}
                    role="dialog"
                    data-paper-popover=""
                    {...rest}
                    class={cx(styles.PaperPopover, local.class)}
                    classList={{
                        [styles.placed]: position() !== null,
                        [styles.above]: position()?.side === "above",
                        [styles.flush]: Boolean(local.flush),
                        [styles.withHeader]: Boolean(local.header),
                        ...local.classList,
                    }}
                    style={mergeStyle(
                        {
                            left: `${position()?.left ?? 0}px`,
                            top: `${position()?.top ?? 0}px`,
                            "max-height": position() ? `${position()!.maxHeight}px` : undefined,
                            "--popover-tail": `${position()?.tail ?? 0}px`,
                        },
                        local.style,
                    )}
                >
                    <span class={styles.tail} aria-hidden="true" />
                    <Show
                        when={local.header}
                        fallback={
                            <Show when={title()}>
                                {typeof title() === "string" ? (
                                    local.flush ? (
                                        <PaperText as="div" preset="section" color="text-subtle" class={styles.title}>
                                            {title()}
                                        </PaperText>
                                    ) : (
                                        <PaperText preset="label" class={styles.title}>
                                            {title()}
                                        </PaperText>
                                    )
                                ) : (
                                    title()
                                )}
                            </Show>
                        }
                    >
                        <div class={styles.header}>
                            <PaperText size={3} weight={600}>
                                {title()}
                            </PaperText>
                            <Show when={local.onClose}>
                                <PaperButton size="tiny" icon type="button" variant="text" onClick={() => local.onClose?.("close")} aria-label={t("common.close")} class={styles.close}>
                                    <PaperIcon aria-hidden="true" zeroHeight>
                                        close
                                    </PaperIcon>
                                </PaperButton>
                            </Show>
                        </div>
                    </Show>
                    <div class={styles.body}>{local.children}</div>
                </div>
            </ThemedPortal>
        </Show>
    );
}
