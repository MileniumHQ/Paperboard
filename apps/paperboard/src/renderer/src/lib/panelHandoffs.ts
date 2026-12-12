// What a widget hands its panel as it opens it (paperapi's panelHandoff):
// held here for that one panel frame, by its key, until the frame's page
// says it takes handoffs. Each is answered once: taken, or why not, and
// not taken within HANDOFF_WAIT_MS is an answer too.
import { HANDOFF_WAIT_MS } from "@mileniumhq/paperapi";
import { t } from "../../../shared/lang";

export type HandoffAnswer = { taken: true } | { taken: false; error: string };

/** what a widget handed its panel as it asked for it, and how it hears back */
export interface Handoff {
    requestId: string;
    handoff: unknown;
    /** answers the widget; only the first answer counts */
    answer: (result: HandoffAnswer) => void;
}

const queued = new Map<string, Handoff[]>();
const listeners = new Map<string, Set<() => void>>();

/** Holds a handoff for the panel frame `panelKey`; it is answered once, whether its page took it or not. */
export function handOff(panelKey: string, { requestId, handoff, answer }: Handoff): void {
    let answered = false;
    const once = (result: HandoffAnswer) => {
        if (answered) return;
        answered = true;
        clearTimeout(late);
        const left = (queued.get(panelKey) ?? []).filter((held) => held !== entry);
        if (left.length > 0) queued.set(panelKey, left);
        else queued.delete(panelKey);
        answer(result);
    };
    const entry: Handoff = { requestId, handoff, answer: once };
    const late = setTimeout(() => once({ taken: false, error: t("panelHandoffs.late") }), HANDOFF_WAIT_MS);
    queued.set(panelKey, [...(queued.get(panelKey) ?? []), entry]);
    for (const listener of [...(listeners.get(panelKey) ?? [])]) listener();
}

/** Takes what waits for the panel frame `panelKey`; each is then answered by whoever took it. */
export function takeHandoffs(panelKey: string): Handoff[] {
    const taken = queued.get(panelKey) ?? [];
    queued.delete(panelKey);
    return taken;
}

/** Hears that something was handed to the panel frame `panelKey`. */
export function onHandoff(panelKey: string, listener: () => void): () => void {
    const set = listeners.get(panelKey) ?? new Set();
    set.add(listener);
    listeners.set(panelKey, set);
    return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(panelKey);
    };
}
