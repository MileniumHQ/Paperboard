// How a world's pieces move (renderer.ts draws them where these put them):
// the build drops each block in, and each stage pops its pieces in or out.
// Every piece moves as a scale, a lift in blocks, and how much of the
// build's grey still covers it.

import type { Owner } from "./mesh";

export type Motion = [scale: number, lift: number, paint: number];
export const STILL: Motion = [1, 0, 0];

/** A CSS cubic-bezier() timing function. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
    const at = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
    const slope = (a: number, b: number, s: number) => 3 * a * (1 - s) ** 2 + 6 * (b - a) * s * (1 - s) + 3 * (1 - b) * s * s;
    return (t) => {
        if (t <= 0 || t >= 1) return t <= 0 ? 0 : 1;
        // solve x(s) = t by Newton's method, then bisection if it stalls
        let s = t;
        for (let i = 0; i < 8; i++) {
            const error = at(x1, x2, s) - t;
            if (Math.abs(error) < 1e-6) return at(y1, y2, s);
            const d = slope(x1, x2, s);
            if (Math.abs(d) < 1e-6) break;
            s -= error / d;
        }
        let [low, high] = [0, 1];
        s = t;
        for (let i = 0; i < 30; i++) {
            if (at(x1, x2, s) < t) low = s;
            else high = s;
            s = (low + high) / 2;
        }
        return at(y1, y2, s);
    };
}

const EASE = cubicBezier(0.25, 0.1, 0.25, 1);
const EASE_IN = cubicBezier(0.42, 0, 1, 1);
const EASE_OUT = cubicBezier(0, 0, 0.58, 1);
const OVERSHOOT = cubicBezier(0.34, 1.8, 0.6, 1);

/** A block's drop takes this long, from its delay. */
export const DROP_MS = 600;
// keyframes: where it is (progress), its scale and lift, and the easing to the next
const DROP: [at: number, scale: number, lift: number, ease: (t: number) => number][] = [
    [0, 0, 1.6, cubicBezier(0.2, 0.8, 0.4, 1)],
    [0.48, 1.08, 0.9, cubicBezier(0.5, 0, 0.9, 0.5)],
    [0.8, 1, -0.06, EASE_OUT],
    [1, 1, 0, EASE_OUT],
];

/** A block `elapsed` ms into the build: it scales in above its place, overshoots, falls in, and its grey turns to its colours. */
export function dropMotion(elapsed: number, delay: number): Motion {
    const k = Math.min(1, Math.max(0, (elapsed - delay) / DROP_MS));
    let i = 0;
    while (i < DROP.length - 2 && k >= DROP[i + 1][0]) i++;
    const [from, scale, lift, ease] = DROP[i];
    const [to, nextScale, nextLift] = DROP[i + 1];
    const t = ease((k - from) / (to - from));
    const paint = k <= 0.45 ? 1 : 1 - EASE((k - 0.45) / 0.55);
    return [scale + (nextScale - scale) * t, lift + (nextLift - lift) * t, paint];
}

/** A piece's pop: from the scale it had when its stage changed to the one it is heading for. */
interface Pop {
    from: number;
    to: number;
    start: number;
    duration: number;
    ease: (t: number) => number;
}

/** A building world's pieces over time: its build, and the stage the reader is at. */
export class Choreography {
    private pops = new Map<number, Pop>();
    private buildStart = Number.NEGATIVE_INFINITY;
    private stage = 1;

    constructor(private owners: Owner[]) {
        owners.forEach((owner, index) => {
            if (owner.kind === "pop") this.pops.set(index, { from: 0, to: 0, start: 0, duration: 0, ease: EASE });
        });
    }

    /** Holds the blocks out of sight until `build` drops them. */
    hold() {
        this.buildStart = Number.POSITIVE_INFINITY;
    }

    build(now: number) {
        this.buildStart = now;
    }

    /** Shows what stands by `stage`: what it adds pops in, a moment apart, and what it lacks shrinks away. */
    setStage(stage: number, now: number) {
        if (stage === this.stage) return;
        this.stage = stage;
        this.owners.forEach((owner, index) => {
            if (owner.kind !== "pop") return;
            const pop = this.pops.get(index);
            if (!pop) return;
            const to = stage >= owner.stage ? 1 : 0;
            if (to === pop.to) return;
            const from = this.scale(pop, now);
            this.pops.set(
                index,
                to ? { from, to, start: now + owner.delay, duration: 650, ease: OVERSHOOT } : { from, to, start: now, duration: 200, ease: EASE_IN },
            );
        });
    }

    private scale(pop: Pop, now: number) {
        if (now <= pop.start) return pop.from;
        if (now >= pop.start + pop.duration) return pop.to;
        return pop.from + (pop.to - pop.from) * pop.ease((now - pop.start) / pop.duration);
    }

    /** Each owner's motion at `now`, and whether any is still moving. */
    motions(now: number): { motions: Motion[]; moving: boolean } {
        let moving = false;
        const motions = this.owners.map((owner, index): Motion => {
            if (owner.kind === "block") {
                const elapsed = now - this.buildStart;
                if (elapsed < owner.delay + DROP_MS) moving ||= Number.isFinite(this.buildStart);
                return dropMotion(elapsed, owner.delay);
            }
            const pop = this.pops.get(index);
            if (!pop) return STILL;
            if (now < pop.start + pop.duration && pop.from !== pop.to) moving = true;
            return [this.scale(pop, now), 0, 0];
        });
        return { motions, moving };
    }
}
