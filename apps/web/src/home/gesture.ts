import type { Accessor } from "solid-js";

// wheel events closer together than this are one gesture, a trackpad's glide included
const GESTURE_GAP_MS = 200;
// a finger this far, mostly up or down, is a swipe
const SWIPE_PX = 8;

export interface HomeGestureOptions {
    raised: Accessor<boolean>;
    setRaised: (raised: boolean) => void;
    /** Home may rise or sink now: nothing covers the launcher, and Home isn't being arranged */
    enabled: Accessor<boolean>;
    /** the launcher's panels, which scroll on their own when there are many */
    launcher: () => HTMLElement | undefined;
    /** Home's own scrolling area */
    home: () => HTMLElement | undefined;
}

const atBottom = (el: HTMLElement | undefined) => !el || el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
const atTop = (el: HTMLElement | undefined) => !el || el.scrollTop <= 0;

// Scrolling down by any amount at the end of the launcher raises Home;
// scrolling up at the top of Home lowers it. One gesture does one thing:
// one that scrolled the panels or Home, or already moved Home, doesn't move
// it (again), so a trackpad's glide never carries on into the next stop.
export function createHomeGesture(options: HomeGestureOptions) {
    let lastWheel = 0;
    // what the gesture under way has done
    let spent = false;
    // the edge the gesture began at, by the direction it moves Home
    let fromEdge = false;
    let touch: { x: number; y: number; bottom: boolean; top: boolean } | null = null;

    const edge = (down: boolean) => (options.raised() ? !down && atTop(options.home()) : down && atBottom(options.launcher()));
    const move = () => {
        spent = true;
        options.setRaised(!options.raised());
    };

    const onWheel = (event: WheelEvent) => {
        if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || event.deltaY === 0) return;
        const now = event.timeStamp;
        const fresh = now - lastWheel > GESTURE_GAP_MS;
        lastWheel = now;
        const down = event.deltaY > 0;
        if (fresh) {
            spent = false;
            fromEdge = edge(down);
        }
        if (spent || !options.enabled()) return;
        // it scrolls what is under it first; at the edge, it moves Home
        if (!fromEdge || !edge(down)) {
            spent = true;
            return;
        }
        event.preventDefault();
        move();
    };

    const onTouchStart = (event: TouchEvent) => {
        const finger = event.touches[0];
        touch = event.touches.length === 1 && finger
            ? { x: finger.clientX, y: finger.clientY, bottom: atBottom(options.launcher()), top: atTop(options.home()) }
            : null;
        spent = false;
    };
    const onTouchMove = (event: TouchEvent) => {
        const finger = event.touches[0];
        if (!touch || !finger || spent || !options.enabled()) return;
        const dx = finger.clientX - touch.x;
        const dy = finger.clientY - touch.y;
        if (Math.abs(dy) < SWIPE_PX || Math.abs(dy) <= Math.abs(dx)) return;
        // a finger moving up scrolls down, from the edge it began at
        const down = dy < 0;
        if (options.raised() ? !down && touch.top : down && touch.bottom) move();
        else spent = true;
    };
    const onTouchEnd = () => {
        touch = null;
    };

    return { onWheel, onTouchStart, onTouchMove, onTouchEnd };
}
