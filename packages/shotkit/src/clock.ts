// The moment every screenshot is taken at. A stage's pages and its panels'
// services read the same one, so "3 days ago" in a stand-in's data and the
// clock on Home agree, and a scene looks the same whenever it is taken. Time
// still moves on from it (uptimes tick, timeouts fire): only where it starts
// is fixed.

/** the variable a stage tells its stand-ins the moment in, as epoch ms */
export const NOW_ENV = "SHOTKIT_NOW";
/** a Friday morning in December, in the stage's default time zone */
export const DEFAULT_NOW = Date.parse("2026-12-11T18:30:00Z");
/** where the people in the screenshots live, unless a run says otherwise */
export const DEFAULT_TIME_ZONE = "America/Los_Angeles";

const startedAt = performance.now();

function base(): number {
    const told = process.env[NOW_ENV];
    if (told === undefined) return DEFAULT_NOW;
    const at = Number(told);
    if (!Number.isFinite(at)) throw new Error(`${NOW_ENV} must be epoch milliseconds, not ${JSON.stringify(told)}`);
    return at;
}

/** the stage's now, in a stand-in: its moment plus the time since this process started */
export function now(): number {
    return base() + (performance.now() - startedAt);
}

const UNITS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/**
 * A moment before the stage's moment: ago("3d 7h 42m"). It counts back from
 * where the clock starts, not from now(), since every page document starts
 * its clock there: data written a minute into a run still reads "59m ago".
 */
export function ago(span: string): number {
    let total = 0;
    for (const part of span.trim().split(/\s+/)) {
        const match = /^(\d+(?:\.\d+)?)([smhd])$/.exec(part);
        if (!match) throw new Error(`ago() takes spans like "3d 7h 42m", not ${JSON.stringify(span)}`);
        total += Number(match[1]) * UNITS[match[2] as keyof typeof UNITS];
    }
    return base() - total;
}

/**
 * A script that runs before a program's own: Date starts at `at` and moves on
 * with the program's own clock. Every document of a page runs it (panel
 * frames are documents of the same page), and every panel's service.
 */
export function clockScript(at: number): string {
    return `(() => {
    const Real = Date;
    const start = performance.now();
    const now = () => ${at} + (performance.now() - start);
    globalThis.Date = new Proxy(Real, {
        construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [now()], newTarget),
        apply: () => new Real(now()).toString(),
        get: (target, key, receiver) => (key === "now" ? now : Reflect.get(target, key, receiver)),
    });
})();`;
}
