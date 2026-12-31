// How one page gives way to another, everywhere: into a panel from Home, and into a place in one. Where there's
// room, the page someone goes into rises as the one before it fades, as in the app's window. On a phone it slides in
// over that from the right, and back out.
import { createPaperCompact, getVarCss, motionTiming, type PaperMotionOptions } from "@mileniumhq/paperui";
import { createEffect, createMemo, createSignal, on, onCleanup, untrack, type JSX } from "solid-js";

const COMES: PaperMotionOptions = { speed: "medium", ease: "emphasized" };
const GOES: PaperMotionOptions = { speed: "short", ease: "standard" };
const SLIDES: PaperMotionOptions = { speed: "mid", ease: "emphasized" };

const HERE: Keyframe = { opacity: 1, transform: "none" };
const FADED: Keyframe = { opacity: 0 };
const BELOW: Keyframe = { opacity: 0, transform: `translateY(${getVarCss("uigap")})` };
const AWAY: Keyframe = { transform: "translateX(100%)" };

/**
 * The page that's shown, and the one that someone came from for as long as that takes to leave. They went to another
 * page when its name and its depth are both others. One that only shows something else stays as it is. It fills what
 * it's in.
 */
export function Turn(props: {
    /** Without one, there's no page. */
    page: string | undefined;
    /** How many places deep it is. */
    depth: number;
    children: JSX.Element;
    /** What's there where there's no page. */
    under?: () => HTMLElement | undefined;
    /** Whether a page still comes or leaves. */
    onTurning?: (turning: boolean) => void;
}) {
    const phone = createPaperCompact();
    const now = createMemo<{ page: string | undefined; depth: number; turn: number }>((was) => {
        const { page, depth } = props;
        return { page, depth, turn: !was ? 0 : page !== was.page && depth !== was.depth ? was.turn + 1 : was.turn };
    });
    const turn = createMemo(() => now().turn);
    const shown = createMemo(on(turn, () => (untrack(now).page === undefined ? undefined : ((<div class="turn">{props.children}</div>) as HTMLElement))));
    /** The last turn that's over. */
    const [settled, setSettled] = createSignal(0);
    const pages = createMemo<{ own?: HTMLElement; left?: HTMLElement; depth: number; deeper: boolean }>((was) => {
        const [own, { depth }, isOver] = [shown(), now(), settled() === turn()];
        if (was && own !== was.own) return { own, left: was.own, depth, deeper: depth > was.depth };
        return { own, left: isOver ? undefined : was?.left, depth, deeper: was?.deeper ?? false };
    });

    let moves: Animation[] = [];
    const stop = () => moves.splice(0).forEach((move) => move.cancel());
    const move = (el: HTMLElement | undefined, frames: Keyframe[], options: PaperMotionOptions) => {
        if (el) moves.push(el.animate(frames, { ...motionTiming(el, options), fill: "both" }));
    };
    createEffect(
        on(
            turn,
            (turn) => {
                stop();
                const { own, left, deeper } = untrack(pages);
                const [from, to] = [left ?? props.under?.(), own ?? props.under?.()];
                if (left) left.inert = true;
                left?.classList.toggle("leaves", !deeper);
                props.onTurning?.(true);
                if (untrack(phone)) move(deeper ? to : from, deeper ? [AWAY, HERE] : [HERE, AWAY], SLIDES);
                else {
                    move(from, [HERE, FADED], GOES);
                    move(to, [deeper ? BELOW : FADED, HERE], deeper ? COMES : GOES);
                }
                void Promise.all(moves.map((move) => move.finished)).then(
                    () => {
                        setSettled(turn);
                        props.onTurning?.(false);
                        stop();
                    },
                    // quiet: another turn came before this one was over, and settles instead
                    () => undefined,
                );
            },
            { defer: true },
        ),
    );
    onCleanup(stop);
    // In one list, so that the page that's left isn't taken out and put back, which would scroll it to its top
    return <>{[pages().left, pages().own]}</>;
}
