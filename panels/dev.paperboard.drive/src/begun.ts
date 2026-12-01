// What this window began on a computer, until the computer says it is over.
// A short one can be over before the call that began it is answered.

const EARLY = 20;

export function createBegun<T>() {
    const waiting = new Map<string, (result: T) => void>();
    const early = new Map<string, T>();
    return {
        begin(id: string, over: (result: T) => void) {
            const result = early.get(id);
            if (result === undefined) return void waiting.set(id, over);
            early.delete(id);
            over(result);
        },
        /** One is over, begun here or not. */
        over(id: string, result: T) {
            const heard = waiting.get(id);
            if (heard) {
                waiting.delete(id);
                return heard(result);
            }
            early.set(id, result);
            if (early.size > EARLY) early.delete(early.keys().next().value!);
        },
    };
}
