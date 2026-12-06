import { errorMessage } from "./errors";
import { currentFrameSession, onFrameSession } from "./frameSession";

// A widget can hand its panel something to open with, such as files dropped
// on it: `widget.openPanel(handoff)`. The shell opens the panel on the
// widget's computer and gives the handoff to that panel's page alone, once
// the page says it takes handoffs (onPanelHandoff). The page says it took
// it, and the widget hears so. A handoff is anything a structured clone
// carries (File objects included).

/** a page tells its shell it takes handoffs */
export const HANDOFF_LISTEN_MESSAGE = "paperboard:handoff-listen";
/** the shell gives a page a handoff */
export const HANDOFF_MESSAGE = "paperboard:handoff";
/** a page tells its shell it took a handoff, or why it couldn't */
export const HANDOFF_TAKEN_MESSAGE = "paperboard:handoff-taken";
/** the shell tells a widget whether its panel took what it handed over */
export const WIDGET_HANDOFF_RESULT_MESSAGE = "paperboard:widget-handoff-result";

/** how long the shell holds a handoff for a page to take it, opening the panel included */
export const HANDOFF_WAIT_MS = 15_000;

export type PanelHandoffHandler = (handoff: unknown) => void | Promise<void>;

let handler: PanelHandoffHandler | null = null;
/** the generation the shell was told this document takes handoffs under */
let told: string | null = null;

// the shell hears this document takes handoffs once it has a generation to say it under
function tell(): void {
    const session = currentFrameSession();
    if (!handler || !session || session.widget || told === session.generation) return;
    told = session.generation;
    window.parent.postMessage({ type: HANDOFF_LISTEN_MESSAGE, generation: session.generation }, "*");
}

/**
 * Takes what a widget of this panel hands over as it opens the panel. One
 * handler per page; a handoff made before the page opened arrives once it
 * is set. A handler that throws tells the widget why. Returns a function
 * that stops taking them; handoffs sent after that fail for their widget.
 */
export function onPanelHandoff(take: PanelHandoffHandler): () => void {
    if (typeof window === "undefined" || window.parent === window) throw new Error("onPanelHandoff works in a panel page the shell opened");
    if (handler) throw new Error("onPanelHandoff can only be set once per page");
    handler = take;
    tell();
    return () => {
        if (handler === take) handler = null;
    };
}

if (typeof window !== "undefined" && window.parent !== window) {
    onFrameSession(tell);
    const receive = (event: MessageEvent) => {
        if (event.source !== window.parent || typeof event.data?.type !== "string") return;
        const session = currentFrameSession();
        if (event.data.type !== HANDOFF_MESSAGE || !session || event.data.generation !== session.generation || typeof event.data.requestId !== "string") return;
        const { requestId, handoff } = event.data as { requestId: string; handoff: unknown };
        const answer = (error?: string) =>
            window.parent.postMessage({ type: HANDOFF_TAKEN_MESSAGE, generation: session.generation, requestId, ...(error === undefined ? {} : { error }) }, "*");
        const take = handler;
        if (!take) return answer("The panel stopped taking what widgets hand it.");
        Promise.resolve()
            .then(() => take(handoff))
            .then(
                () => answer(),
                (err: unknown) => answer(errorMessage(err)),
            );
    };
    window.addEventListener("message", receive);
    window.addEventListener("pagehide", () => window.removeEventListener("message", receive), { once: true });
}
