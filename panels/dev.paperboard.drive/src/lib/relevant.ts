// Which photos a description finds: a photo's score is how near it is to the
// words, and even one that has nothing to do with them has some. Measured on
// 1,000 captioned photos of COCO with 63 one-word searches and 300 sentences.

/** A photo that has nothing to do with the words rarely gets this. */
export const LEAST_SCORE = 0.075;
/** Beside a photo that fits well, one with less than this part of its score doesn't. */
const OF_BEST = 0.6;

/** The ones that fit, the best first. */
export function relevant<T extends { score: number }>(found: readonly T[]): T[] {
    const sorted = [...found].sort((a, b) => b.score - a.score);
    const least = Math.max(LEAST_SCORE, (sorted[0]?.score ?? 0) * OF_BEST);
    return sorted.filter(({ score }) => score >= least);
}
