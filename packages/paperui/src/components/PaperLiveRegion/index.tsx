import { splitProps, type JSX } from "solid-js";
import hidden from "../shared/visuallyHidden.module.css";
import { cx } from "../../utils/cx";

export interface PaperLiveRegionProps extends JSX.HTMLAttributes<HTMLDivElement> {
    /** polite waits for the screen reader to finish; assertive interrupts it. Polite by default. */
    politeness?: "polite" | "assertive";
}

/**
 * Words only a screen reader hears, read out each time they change: what a
 * drag just did, or what a search found. It takes no room on the screen.
 */
export function PaperLiveRegion(props: PaperLiveRegionProps) {
    const [local, rest] = splitProps(props, ["politeness", "class", "children"]);
    return (
        <div {...rest} class={cx(hidden.liveRegion, local.class)} aria-live={local.politeness ?? "polite"} aria-atomic="true">
            {local.children}
        </div>
    );
}
