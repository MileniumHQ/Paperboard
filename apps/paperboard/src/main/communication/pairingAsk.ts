// Pairing that waits for the person: once the code is proven, they see which
// other computers it also adds, and say whether to.
import * as crypto from "node:crypto";
import { PairingTakenBack } from "./papercrane/ConnectionPool";
import type { PairingOutcome } from "../../shared/shellContract";
import { t } from "../../shared/lang";

// a wizard that went away without an answer (a closed window) adds nothing
const ANSWER_MS = 10 * 60_000;

type Paired = { id: string; notice?: string };
const waiting = new Map<string, { answer: (yes: boolean) => void; outcome: Promise<Paired> }>();

/** Runs a pairing until it's done, or until it asks. */
export function startPairing(run: (mayAdd: (names: string[]) => Promise<boolean>) => Promise<Paired>): Promise<PairingOutcome> {
    return new Promise((resolve, reject) => {
        const ask = crypto.randomUUID();
        const outcome = run((alsoAdds) =>
            new Promise((answer) => {
                const timer = setTimeout(() => answer(false), ANSWER_MS);
                waiting.set(ask, {
                    answer: (yes) => {
                        clearTimeout(timer);
                        answer(yes);
                    },
                    outcome,
                });
                resolve({ ask, alsoAdds });
            }),
        ).finally(() => waiting.delete(ask));
        outcome.then(resolve, reject);
    });
}

/** The person's answer; null once nothing was added. */
export async function answerPairing(ask: string, yes: boolean): Promise<Paired | null> {
    const pairing = waiting.get(ask);
    if (!pairing) throw new Error(t("pairing.over"));
    pairing.answer(yes);
    try {
        return await pairing.outcome;
    } catch (err) {
        if (!yes && err instanceof PairingTakenBack) return null;
        throw err;
    }
}
