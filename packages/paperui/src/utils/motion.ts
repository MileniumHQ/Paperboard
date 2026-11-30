// Element.animate() with PaperUI's motion tokens: the durations and easings
// are read from the element, so reduced motion and a theme that changes them
// apply to scripted motion the same as to CSS.
import { prefersReducedMotion } from "../components/PaperPresence";

export type PaperMotionSpeed = "tiny" | "short" | "mid" | "medium" | "long";
export type PaperMotionEase = "standard" | "emphasized" | "symmetric" | "slide" | "spring";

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
