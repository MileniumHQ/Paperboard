// Element.animate() with PaperUI's motion tokens: the durations and easings
// are read from the element, so reduced motion and a theme that changes them
// apply to scripted motion the same as to CSS.
import { prefersReducedMotion } from "./reducedMotion";

export type PaperMotionSpeed = "tiny" | "short" | "mid" | "medium" | "long";
export type PaperMotionEase = "standard" | "emphasized" | "symmetric" | "slide";

export interface PaperMotionOptions {
    /** default "medium" */
    speed?: PaperMotionSpeed;
    /** default "emphasized" */
    ease?: PaperMotionEase;
}

/** The duration (in ms; 0 under reduced motion) and easing of PaperUI's tokens on an element, as Element.animate() takes them. */
export function motionTiming(el: Element, options: PaperMotionOptions = {}): { duration: number; easing: string } {
    const style = getComputedStyle(el);
    const token = (name: string) => {
        const value = style.getPropertyValue(name).trim();
        if (!value) throw new Error(`${name} is not set: import @mileniumhq/paperui/style.css`);
        return value;
    };
    const length = token(`--paper-${options.speed ?? "medium"}-transition`);
    const ms = length.endsWith("ms") ? parseFloat(length) : parseFloat(length) * 1000;
    return { duration: prefersReducedMotion(el) ? 0 : ms, easing: token(`--paper-ease-${options.ease ?? "emphasized"}`) };
}

/**
 * Moves an element from where something else was (`from`, its
 * getBoundingClientRect) to where the element is laid out now, scaling
 * between the two sizes. Resolves when it has arrived, at once under reduced
 * motion, and also when the element goes away midway.
 */
export async function flyFrom(el: HTMLElement, from: DOMRectReadOnly, options: PaperMotionOptions = {}): Promise<void> {
    const timing = motionTiming(el, options);
    const to = el.getBoundingClientRect();
    if (timing.duration === 0 || !to.width || !to.height) return;
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    const flight = el.animate(
        [{ transform: `translate(${dx}px, ${dy}px) scale(${from.width / to.width}, ${from.height / to.height})` }, { transform: "none" }],
        { ...timing, fill: "backwards" },
    );
    // quiet: cancelled because the element left the page; there is nowhere left to arrive
    await flight.finished.catch(() => undefined);
}

/**
 * Runs `change`, which lays out the elements under `root` anew, and glides
 * each one that moved from where it was to where it is now, so nothing
 * jumps. Elements are matched before and after by their `key` attribute, so
 * one drawn again (moved to another parent) still glides. Only position
 * glides; a new size shows at once. An element moves with the parent it is
 * in and glides only by what it moved within it. `skip` names keys left to
 * a motion of their own, with everything in them. Resolves when every glide
 * has ended, at once under reduced motion. What `change` throws, it throws.
 */
export function glideLayout(
    root: Element,
    key: string,
    change: () => void,
    options: PaperMotionOptions & { skip?: (key: string) => boolean } = {},
): Promise<void> {
    const timing = motionTiming(root, options);
    if (timing.duration === 0) {
        change();
        return Promise.resolve();
    }
    const selector = `[${CSS.escape(key)}]`;
    const before = new Map<string, DOMRect>();
    for (const el of root.querySelectorAll<HTMLElement>(selector)) before.set(el.getAttribute(key)!, el.getBoundingClientRect());
    change();
    // every element is measured before any glide starts: a glide moves what is in it at once
    const after = [...root.querySelectorAll<HTMLElement>(selector)].map((el) => ({ el, to: el.getBoundingClientRect() }));
    /** where each element starts, from where it is laid out now, its parents' glides included; null when skipped */
    const starts = new Map<Element, { x: number; y: number } | null>();
    const glides: { el: HTMLElement; x: number; y: number }[] = [];
    // in document order, so a parent's start is known before its children's
    for (const { el, to } of after) {
        const name = el.getAttribute(key)!;
        const parent = el.parentElement?.closest(selector);
        const carried = parent ? starts.get(parent) : undefined;
        if (carried === null || options.skip?.(name)) {
            starts.set(el, null);
            continue;
        }
        const from = before.get(name);
        // a new element rides with its parent
        const start = from ? { x: from.left - to.left, y: from.top - to.top } : (carried ?? { x: 0, y: 0 });
        starts.set(el, start);
        const x = start.x - (carried?.x ?? 0);
        const y = start.y - (carried?.y ?? 0);
        if (Math.abs(x) >= 0.5 || Math.abs(y) >= 0.5) glides.push({ el, x, y });
    }
    const flights = glides.map(({ el, x, y }) => el.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], timing));
    // quiet: cancelled because the element left the page; there is nowhere left to arrive
    return Promise.all(flights.map((flight) => flight.finished.catch(() => undefined))).then(() => undefined);
}
