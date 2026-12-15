// The canvas: the open page drawn with its real components, edited in place.
// A press picks a node; a drag moves it (inside the node picked, that
// node), or places a component dragged in from the library.
//
// While something is dragged the page holds still: a small copy of what is
// carried rides beside the pointer, off the place aimed at (a node moved
// leaves a faint copy where it was), and one marker shows where it lands.
// The places come from lib/document.ts; the nearest is measured against
// where the nodes were when the drag started (zones.ts). Let go over a
// place, the page changes once: what moved glides to where it is now, and
// what was carried appears in its place. Let go anywhere else, or press
// Esc, and nothing changes.
import { batch, createEffect, createMemo, createSignal, Index, Match, on, onCleanup, onMount, Show, Switch, untrack, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { cx, flyFrom, glideLayout, motionTiming, PaperError, PaperFlex, PaperLiveRegion, PaperLoader } from "@mileniumhq/paperui";
import { PAGE, type PageDocument, type PageNode } from "../lib/contract";
import { axisOf, createNode, labelOf, insertNode, moveNode, pathTo } from "../lib/document";
import { specOf } from "../lib/components";
import { useEditor } from "../editor";
import type { Drag } from "../editor/store";
import { deleteSelected, selectParent } from "../editor/selection";
import { deviceWidth } from "../shell/view";
import { DeviceFrame } from "../preview/DeviceFrame";
import { PageLook } from "./look";
import { NodeView, pageGround, PageView, type ItemProps, type PageSource } from "./render";
import { landingAt, sameLanding, type Landing, type Marker, type Point, type Rect } from "./zones";
import { t } from "../lang";
import styles from "./canvas.module.css";

/** How far a mouse press moves before it is a drag, in CSS pixels: the same as the library's. */
const DRAG_AFTER = 6;
/** How long a finger rests on a node before it is picked up, in milliseconds. */
const HOLD = 350;
/** How near the top or bottom of the canvas a drag scrolls it, in CSS pixels, and how fast at the edge and past it, per 60th of a second. */
const SCROLL_EDGE = 48;
const SCROLL_SPEED = 16;
/** The most of the canvas's height what is carried covers: a taller one is carried smaller. (Its width is the CSS's --paper-size-split-side.) */
const CARRIED_HEIGHT = 0.3;
/** How far from the pointer what is carried rides, down and across, in CSS pixels: past the cursor, off the place aimed at. */
const CARRIED_OFFSET = 16;
/** How a drop lands: what it moved glides, and what was carried appears, together. */
const LAND = { speed: "mid", ease: "standard" } as const;

/** Ends the motion Builder started under `el` (not CSS's own), so what is measured next is where things are. */
const settle = (el: Element) => {
    for (const motion of el.getAnimations({ subtree: true })) if (!(motion instanceof CSSAnimation || motion instanceof CSSTransition)) motion.finish();
};

/** What the canvas carries beside the pointer, from the drag's start until it has landed or faded. */
interface Carried {
    drag: Drag;
    /** the node drawn: the one moved, or the library's new one */
    id: string;
    source: PageSource;
    /** how wide it is laid out (as wide as on the page, up to the copy's own most); undefined keeps its own size */
    width?: number;
    /** a row keeps its shape, drawn smaller: laid out as narrow as the copy, it would stack */
    keepsShape: boolean;
}

export function Canvas(): JSX.Element {
    const editor = useEditor();
    return (
        <Switch>
            <Match when={editor.loadError()}>
                {(error) => <PaperError fill title={t("canvas.loadFailed")} error={error()} action={{ label: t("common.tryAgain"), onClick: () => editor.reload() }} />}
            </Match>
            <Match when={editor.document() && editor.page()} keyed>
                {/* keyed on the page's id: another page is another canvas */}
                {(_page) => <Editing />}
            </Match>
            <Match when={editor.page()}>
                <PaperLoader loaderStatus="loading" centered delay={300} />
            </Match>
        </Switch>
    );
}

function Editing(): JSX.Element {
    const editor = useEditor();
    let scroller!: HTMLDivElement;
    let stage!: HTMLDivElement;
    let frame!: HTMLDivElement;

    const saved = () => editor.document()!;
    const rootId = createMemo(() => saved().root.id);
    const byId = createMemo(() => {
        const nodes = new Map<string, PageNode>();
        const visit = (node: PageNode) => {
            nodes.set(node.id, node);
            node.children?.forEach(visit);
        };
        visit(saved().root);
        return nodes;
    });
    const levels = createMemo(() => {
        const depth = new Map<string, number>();
        const visit = (node: PageNode, level: number) => {
            depth.set(node.id, level);
            node.children?.forEach((child) => visit(child, level + 1));
        };
        visit(saved().root, 1);
        return depth;
    });

    // ─── Dragging: carried beside the pointer, landing on the nearest place ─

    /** the node a drag moves, faint where it was until it lands or the copy has faded */
    const lifted = () => {
        const drag = editor.drag() ?? (landing() ? undefined : carried()?.drag);
        return drag?.kind === "move" ? drag.id : undefined;
    };
    /** where a drop now lands, and how that is shown */
    const [lands, setLands] = createSignal<Landing | undefined>(undefined, { equals: sameLanding });
    const [carried, setCarried] = createSignal<Carried>();
    /** what was carried is settling into its place: the page is still moving, so nothing is outlined yet */
    const [landing, setLanding] = createSignal(false);

    /** where each node was drawn when the drag started (or the page last changed size), from the stage's corner, and the page it was measured on */
    let snapshot: { doc: PageDocument; rects: Map<string, Rect> } | undefined;
    const takeSnapshot = () => {
        snapshot = { doc: untrack(saved), rects: measureAll() };
    };
    let pointer: Point | undefined;
    /** the carried box's parts: `flight` is what lifts and fades, `place` puts it beside the pointer */
    let carry: { flight: HTMLElement; place(): void } | undefined;

    const rectOf = (el: Element): Rect => {
        const box = el.getBoundingClientRect();
        const origin = stage.getBoundingClientRect();
        return { x: box.left - origin.left, y: box.top - origin.top, width: box.width, height: box.height };
    };
    const elementOf = (id: string) => stage.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`);

    const measureAll = () => {
        // the frame is the page's own box
        const rects = new Map<string, Rect>([[untrack(rootId), rectOf(frame)]]);
        for (const el of frame.querySelectorAll<HTMLElement>("[data-node]")) rects.set(el.dataset.node!, rectOf(el));
        return rects;
    };

    /** the place nearest the pointer now; none while it is off the page, or out of the canvas's view */
    const findTarget = () => {
        const drag = untrack(editor.drag);
        if (!drag || !snapshot || !pointer) return setLands(undefined);
        const view = scroller.getBoundingClientRect();
        const page = frame.getBoundingClientRect();
        const over = (box: DOMRect) => pointer!.x >= box.left && pointer!.x <= box.right && pointer!.y >= box.top && pointer!.y <= box.bottom;
        if (!over(view) || !over(page)) return setLands(undefined);
        const origin = stage.getBoundingClientRect();
        setLands(landingAt(snapshot.doc, snapshot.rects, { x: pointer.x - origin.left, y: pointer.y - origin.top }, drag.kind === "move" ? drag.id : undefined, untrack(lands)?.target));
    };

    /** Lets go of what is carried: onto the place it is over, or, over none, calls the drag off. */
    const drop = () => {
        const drag = untrack(editor.drag);
        const to = untrack(lands)?.target;
        const now = untrack(carried);
        if (!drag || !now) return;
        if (!to) return putBack();
        const id = now.id;
        endDrag();
        setLanding(true);
        // the copy is let go of at once: the node itself appears where it lands, so nothing is drawn twice
        carry?.flight.style.setProperty("visibility", "hidden");
        // the page changes once, and everything it moved glides there; what was carried appears on its own
        let glide: Promise<void>;
        try {
            glide = glideLayout(
                frame,
                "data-node",
                () => {
                    batch(() => {
                        if (drag.kind === "move") editor.apply((doc) => moveNode(doc, drag.id, to));
                        else editor.apply((doc) => insertNode(doc, now.source.node(id)!, to));
                        editor.select(id);
                    });
                },
                LAND,
            );
        } catch (err) {
            // the page refused it: nothing landed, so nothing is left carried
            batch(() => {
                setCarried(undefined);
                setLanding(false);
            });
            throw err;
        }
        const landed = elementOf(id);
        const arrive = landed ? appear(landed) : Promise.resolve();
        void Promise.all([glide, arrive]).then(() => {
            if (untrack(carried) !== now) return;
            batch(() => {
                setCarried(undefined);
                setLanding(false);
            });
        });
    };

    /** Shows what was carried appearing in its place, as the page around it glides. */
    const appear = (landed: HTMLElement): Promise<unknown> => {
        const timing = motionTiming(landed, LAND);
        if (timing.duration === 0) return Promise.resolve();
        // quiet: cancelled because the node left the page; there is nothing left to show
        return landed.animate([{ opacity: 0, transform: "scale(0.96)" }, { opacity: 1, transform: "none" }], timing).finished.catch(() => undefined);
    };

    /** Calls the drag off: the copy fades where it is, and a node moved shows where it always was. */
    const putBack = () => {
        const now = untrack(carried);
        endDrag();
        if (!now) return;
        const flight = carry?.flight;
        const gone = () => untrack(carried) === now && setCarried(undefined);
        const timing = flight && motionTiming(flight, { speed: "short", ease: "standard" });
        if (!flight || !timing?.duration) return gone();
        flight
            .animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, fill: "forwards" })
            // quiet: cancelled because the copy left the page; it is gone either way
            .finished.catch(() => undefined)
            .then(gone);
    };

    const endDrag = () => {
        batch(() => {
            editor.endDrag();
            setLands(undefined);
        });
    };

    // the saved page changed under a drag (another window, or a save that failed): the places measured are gone
    createEffect(on(saved, () => untrack(editor.drag) && putBack(), { defer: true }));

    // follows a drag from its start, wherever it began (the library or the page)
    createEffect(
        on(editor.drag, (drag) => {
            if (!drag) return;
            // a drop still settling lands at once, so the page is measured where it now is
            settle(frame);
            if (carry) settle(carry.flight);
            takeSnapshot();
            pointer = drag.at;
            setLanding(false);
            setCarried(carriedFor(drag));
            findTarget();
            const move = (e: PointerEvent) => {
                if (e.pointerId !== drag.pointer) return;
                pointer = { x: e.clientX, y: e.clientY };
                carry?.place();
                findTarget();
            };
            const up = (e: PointerEvent) => {
                if (e.pointerId !== drag.pointer) return;
                // where it is let go, though no move came before it
                pointer = { x: e.clientX, y: e.clientY };
                findTarget();
                drop();
            };
            const cancel = (e: PointerEvent) => e.pointerId === drag.pointer && putBack();
            const key = (e: KeyboardEvent) => {
                if (e.key !== "Escape") return;
                e.preventDefault();
                e.stopPropagation();
                putBack();
            };
            // capture: the drop lands before the library's own release lets go of the drag
            window.addEventListener("pointermove", move, true);
            window.addEventListener("pointerup", up, true);
            window.addEventListener("pointercancel", cancel, true);
            window.addEventListener("keydown", key, true);
            scroller.addEventListener("scroll", findTarget);
            const scrolling = autoscroll();
            onCleanup(() => {
                window.removeEventListener("pointermove", move, true);
                window.removeEventListener("pointerup", up, true);
                window.removeEventListener("pointercancel", cancel, true);
                window.removeEventListener("keydown", key, true);
                scroller.removeEventListener("scroll", findTarget);
                scrolling();
                snapshot = undefined;
                pointer = undefined;
            });
        }),
    );

    /** What a drag carries: the node moved, laid out as wide as it is now, or the library's new one, as wide as it will be. */
    const carriedFor = (drag: Drag): Carried => {
        const keepsShape = (node: PageNode | undefined) => node?.children !== undefined && axisOf(node) === "row";
        if (drag.kind === "move") {
            const source: PageSource = { node: (id) => byId().get(id), values: editor.values, editing: true };
            return { drag, id: drag.id, source, width: drag.from.getBoundingClientRect().width, keepsShape: keepsShape(byId().get(drag.id)) };
        }
        const node = createNode(drag.type);
        const size = specOf(drag.type).size;
        const content = frame.querySelector("[data-page-content]")?.getBoundingClientRect().width ?? frame.getBoundingClientRect().width;
        // a block takes the page's width, and a tile's box sizes it within that; what keeps its own size keeps it
        const width = size === "own" ? undefined : content;
        return { drag, id: node.id, source: { node: (id) => (id === node.id ? node : undefined), values: editor.values, editing: true }, width, keepsShape: keepsShape(node) };
    };

    /** scrolls the canvas while a drag rests near its top or bottom, or past them; returns how to stop */
    const autoscroll = () => {
        let last: number | undefined;
        /** the part of a pixel not scrolled yet: a page scrolls by whole pixels, and a slow pull is less than one a frame */
        let owed = 0;
        let frameId = requestAnimationFrame(function step(time) {
            // as fast on any screen: the speed is per 60th of a second, whatever the frame rate
            const frames = last === undefined ? 1 : Math.min(4, (time - last) / (1000 / 60));
            last = time;
            if (pointer) {
                const view = scroller.getBoundingClientRect();
                const inside = pointer.x >= view.left && pointer.x <= view.right;
                const up = pointer.y - view.top;
                const down = view.bottom - pointer.y;
                // slow at first, so a drop aimed near the edge isn't carried off, and fastest at the edge and beyond it
                const pull = (near: number) => SCROLL_SPEED * frames * Math.min(1, 1 - near / SCROLL_EDGE) ** 2;
                owed = inside && up < SCROLL_EDGE ? owed - pull(up) : inside && down < SCROLL_EDGE ? owed + pull(down) : 0;
                const whole = Math.trunc(owed);
                if (whole !== 0) scroller.scrollTop += whole;
                owed -= whole;
            }
            frameId = requestAnimationFrame(step);
        });
        return () => cancelAnimationFrame(frameId);
    };

    /**
     * What is carried, drawn over everything with the page's own look: a
     * small copy riding below and beside the pointer, so the place aimed at
     * stays in sight. A tall one, or a wide row, is drawn smaller. It lifts
     * out of where it was picked up from.
     */
    function Carry(props: { carried: Carried }): JSX.Element {
        let layer!: HTMLDivElement;
        let flight!: HTMLDivElement;
        let scaler!: HTMLDivElement;
        /** the size it is drawn at */
        let fit = { width: 0, height: 0 };
        // sized by hand, not by a binding, so the lift measures the box it lifts
        const size = () => {
            const width = scaler.offsetWidth;
            const height = scaler.offsetHeight;
            const most = parseFloat(getComputedStyle(scaler).getPropertyValue("--paper-size-split-side"));
            if (Number.isNaN(most)) throw new Error("--paper-size-split-side is not set: import @mileniumhq/paperui/style.css");
            const across = props.carried.keepsShape && width ? most / width : 1;
            const scale = height ? Math.min(1, across, (scroller.clientHeight * CARRIED_HEIGHT) / height) : 1;
            fit = { width: width * scale, height: height * scale };
            scaler.style.transform = `scale(${scale})`;
            flight.style.width = `${fit.width}px`;
            flight.style.height = `${fit.height}px`;
        };
        // below and to the right of the pointer, or on its other side where the window ends
        const place = () => {
            if (!pointer) return;
            const x = pointer.x + CARRIED_OFFSET + fit.width > window.innerWidth ? pointer.x - CARRIED_OFFSET - fit.width : pointer.x + CARRIED_OFFSET;
            const y = pointer.y + CARRIED_OFFSET + fit.height > window.innerHeight ? pointer.y - CARRIED_OFFSET - fit.height : pointer.y + CARRIED_OFFSET;
            layer.style.transform = `translate(${x}px, ${y}px)`;
        };
        onMount(() => {
            size();
            place();
            const handle = { flight, place };
            carry = handle;
            const observer = new ResizeObserver(() => {
                size();
                place();
            });
            observer.observe(scaler);
            // it lifts out of the card or the box it was picked up from
            void flyFrom(flight, props.carried.drag.from.getBoundingClientRect(), { speed: "short" });
            onCleanup(() => {
                observer.disconnect();
                if (carry === handle) carry = undefined;
            });
        });
        return (
            <Portal>
                {/* inert: a copy, so nothing in it is reached by Tab or acts */}
                <div ref={layer} class={styles.carried} inert aria-hidden="true">
                    <div ref={flight} class={styles.flight}>
                        <div ref={scaler} class={styles.scaler}>
                            <PageLook style={editor.document()?.style}>
                                <div
                                    class={cx(styles.lift, !props.carried.keepsShape && styles.narrow)}
                                    style={{
                                        background: pageGround(byId().get(rootId())?.props.background),
                                        width: props.carried.width === undefined ? undefined : `${props.carried.width}px`,
                                    }}
                                >
                                    <NodeView source={props.carried.source} id={props.carried.id} />
                                </div>
                            </PageLook>
                        </div>
                    </div>
                </div>
            </Portal>
        );
    }

    // ─── Pressing a node: pick it, or drag it ───────────────────────────────

    const nodeAt = (target: EventTarget | null): string | undefined => {
        const el = target instanceof Element ? target.closest<HTMLElement>("[data-node]") : null;
        return el && frame.contains(el) ? el.dataset.node : undefined;
    };

    /** a press that turned into a drag: the click after it is not a pick */
    let pressDragged = false;
    /** lets go of the press being followed, if one is: its listeners and its hold timer */
    let letGo: (() => void) | undefined;
    onCleanup(() => letGo?.());

    const onPointerDown = (down: PointerEvent) => {
        letGo?.();
        pressDragged = false;
        if (down.button !== 0) return;
        // a press inside what is picked drags all of it, so a container is moved by anything in it; anywhere else, the node pressed
        const picked = untrack(editor.selected);
        const pickedEl = picked === undefined || picked === untrack(rootId) ? null : elementOf(picked);
        const id = pickedEl && down.target instanceof Node && pickedEl.contains(down.target) ? picked : nodeAt(down.target);
        if (id === undefined || id === untrack(rootId)) return;
        const start = () => {
            pressDragged = true;
            // the stage holds the pointer, so the drag goes on wherever it is carried
            stage.setPointerCapture(down.pointerId);
            editor.startDrag({ kind: "move", id, from: elementOf(id)!, at: { x: down.clientX, y: down.clientY }, pointer: down.pointerId });
            stop();
        };
        const touch = down.pointerType === "touch";
        const timer = touch ? setTimeout(start, HOLD) : undefined;
        const move = (e: PointerEvent) => {
            if (e.pointerId !== down.pointerId) return;
            const far = Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) >= DRAG_AFTER;
            if (!far) return;
            // a finger that moves before the hold scrolls instead
            if (touch) stop();
            else start();
        };
        const end = (e: PointerEvent) => {
            if (e.pointerId === down.pointerId) release();
        };
        const release = () => {
            stop();
            window.removeEventListener("pointerup", end, true);
            window.removeEventListener("pointercancel", end, true);
            letGo = undefined;
        };
        // until it starts a drag (or doesn't); the press itself is followed to its end
        const stop = () => {
            clearTimeout(timer);
            window.removeEventListener("pointermove", move);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", end, true);
        window.addEventListener("pointercancel", end, true);
        letGo = release;
    };

    // A finger that picked a node up moves it instead of scrolling. The
    // browser asks at touchstart whether anything may stop a touch from
    // scrolling, so the stage listens all along rather than from the pick-up.
    const holdScroll = (e: TouchEvent) => untrack(editor.drag) && e.cancelable && e.preventDefault();
    onMount(() => {
        stage.addEventListener("touchmove", holdScroll, { passive: false });
        onCleanup(() => stage.removeEventListener("touchmove", holdScroll));
    });

    // a long press would open the context menu on touch
    const onContextMenu = (e: MouseEvent) => {
        if (nodeAt(e.target) !== undefined) e.preventDefault();
    };

    const onClick = (e: MouseEvent) => {
        if (pressDragged) return;
        editor.select(nodeAt(e.target) ?? undefined);
        if (frame.contains(e.target as Node)) (elementOf(editor.selected() ?? "") ?? frame).focus({ preventScroll: true });
    };

    // nothing on the page acts while it is edited: no link opens, no button fires, no player plays
    onMount(() => {
        const block = (e: Event) => e.preventDefault();
        frame.addEventListener("click", block, true);
        onCleanup(() => frame.removeEventListener("click", block, true));
    });

    const [hovered, setHovered] = createSignal<string>();
    const onPointerOver = (e: PointerEvent) => {
        if (e.pointerType === "mouse") setHovered(nodeAt(e.target));
    };

    // ─── Keyboard: the page as a tree ───────────────────────────────────────

    const [focused, setFocused] = createSignal<string>();
    /** the node Tab stops on: the picked one, or the page */
    const tabStop = () => editor.selected() ?? rootId();

    /** every node in reading order */
    const order = createMemo(() => {
        const ids: string[] = [];
        const visit = (node: PageNode) => {
            ids.push(node.id);
            node.children?.forEach(visit);
        };
        visit(saved().root);
        return ids;
    });

    const focusNode = (id: string) => elementOf(id)?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
        if (untrack(editor.drag)) return;
        const id = nodeAt(e.target);
        if (id === undefined) return;
        const ids = order();
        const at = ids.indexOf(id);
        const path = pathTo(saved(), id) ?? [];
        const node = path.at(-1);
        let next: string | undefined;
        switch (e.key) {
            case "ArrowDown":
                next = ids[at + 1];
                break;
            case "ArrowUp":
                next = ids[at - 1];
                break;
            case "ArrowRight":
                next = node?.children?.[0]?.id;
                break;
            case "ArrowLeft":
                next = path.at(-2)?.id;
                break;
            case "Home":
                next = ids[0];
                break;
            case "End":
                next = ids.at(-1);
                break;
            case "Enter":
            case " ":
                e.preventDefault();
                editor.select(id);
                return;
            default:
                return;
        }
        e.preventDefault();
        if (next !== undefined) focusNode(next);
    };

    // Esc picks the parent and Delete removes the pick, wherever the focus is but in a text field or a dialog
    const onWindowKey = (e: KeyboardEvent) => {
        if (e.defaultPrevented || untrack(editor.drag)) return;
        if (e.key !== "Escape" && e.key !== "Delete" && e.key !== "Backspace") return;
        // each delete picks the parent: a held key would go on deleting up the page
        if (e.repeat && e.key !== "Escape") return;
        const at = e.target instanceof Element ? e.target : null;
        if (at?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='dialog'], [role='menu'], [role='menubar'], [role='listbox']")) return;
        const onPage = frame.contains(document.activeElement);
        const parent = e.key === "Escape" ? selectParent(editor) : deleteSelected(editor);
        if (parent === undefined) return;
        e.preventDefault();
        // focus leaves with a removed node: it goes to the parent, if it was on the page
        if (onPage) focusNode(parent);
    };
    onMount(() => window.addEventListener("keydown", onWindowKey));
    onCleanup(() => window.removeEventListener("keydown", onWindowKey));

    // the page's own controls leave the Tab order: only the nodes are stops
    onMount(() => {
        const quiet = () => {
            for (const el of frame.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, video, audio, [tabindex]")) {
                if (el.dataset.node === undefined && el.tabIndex !== -1) el.tabIndex = -1;
            }
        };
        quiet();
        const observer = new MutationObserver(quiet);
        observer.observe(frame, { childList: true, subtree: true });
        onCleanup(() => observer.disconnect());
    });

    // the pick is said out loud
    const [said, setSaid] = createSignal("");
    createEffect(
        on(
            () => editor.selected(),
            (id) => {
                const node = id === undefined ? undefined : byId().get(id);
                setSaid(node ? t("canvas.selected", { name: labelOf(node) }) : "");
            },
            { defer: true },
        ),
    );

    // ─── The overlay: picked, hovered and focused boxes, and where a drag lands ──

    interface Box extends Rect {
        class: string;
        tag?: string;
    }
    const [boxes, setBoxes] = createSignal<Box[]>([]);

    const measure = () => {
        const next: Box[] = [];
        const add = (id: string | undefined, cls: string, tag?: string) => {
            const el = id === undefined ? null : elementOf(id);
            if (el) next.push({ ...rectOf(el), class: cls, tag });
        };
        // a drag shows only where it lands; what is still landing or fading shows nothing until the page holds still
        if (!editor.drag() && !carried()) {
            const picked = editor.selected();
            const hover = hovered();
            const focus = focused();
            // the page itself isn't outlined under the pointer: it would be, all the time
            if (hover !== undefined && hover !== picked && hover !== rootId()) add(hover, styles.hover);
            if (focus !== undefined && focus !== picked) add(focus, styles.focus);
            const node = picked === undefined ? undefined : byId().get(picked);
            if (node) add(picked, styles.selection, labelOf(node));
        }
        setBoxes(next);
    };

    // measured once the page has been drawn, and again whenever anything moves it
    let pending = 0;
    const remeasure = () => {
        cancelAnimationFrame(pending);
        pending = requestAnimationFrame(measure);
    };
    createEffect(on([saved, () => editor.selected(), hovered, focused, () => editor.drag(), landing, deviceWidth], remeasure));
    onMount(() => {
        const observer = new ResizeObserver(() => {
            remeasure();
            // a value that came in, or an image that loaded, laid the page out anew under a drag: its places moved
            if (untrack(editor.drag) && snapshot) {
                takeSnapshot();
                findTarget();
            }
        });
        observer.observe(frame);
        observer.observe(scroller);
        onCleanup(() => {
            observer.disconnect();
            cancelAnimationFrame(pending);
        });
    });

    // ─── The page ───────────────────────────────────────────────────────────

    function EditItem(props: ItemProps): JSX.Element {
        // read once per change of the node itself, not on every change of the page
        const node = createMemo(() => byId().get(props.id));
        const level = createMemo(() => levels().get(props.id));
        return (
            <div
                class={cx(props.class, props.id === lifted() && styles.lifted)}
                data-node={props.id}
                role="treeitem"
                aria-level={level()}
                aria-selected={editor.selected() === props.id}
                aria-label={node() ? labelOf(node()!) : undefined}
                tabIndex={tabStop() === props.id ? 0 : -1}
            >
                {props.children}
            </div>
        );
    }

    const source: PageSource = {
        node: (id) => byId().get(id),
        values: editor.values,
        editing: true,
        Item: EditItem,
    };

    return (
        <PaperFlex direction="column" fullWidth fullHeight minHeight={0}>
            <div ref={scroller} class={styles.scroller}>
                <div
                    ref={stage}
                    class={cx(styles.stage, editor.drag() && styles.dragging)}
                    role="tree"
                    aria-label={t("canvas.layout")}
                    onPointerDown={onPointerDown}
                    onPointerOver={onPointerOver}
                    onPointerLeave={() => setHovered(undefined)}
                    onClick={onClick}
                    onContextMenu={onContextMenu}
                    onKeyDown={onKeyDown}
                    onFocusIn={(e) => setFocused(nodeAt(e.target))}
                    onFocusOut={() => setFocused(undefined)}
                >
                    <DeviceFrame
                        ref={frame}
                        class={styles.frame}
                        data-node={rootId()}
                        role="treeitem"
                        aria-level={1}
                        aria-selected={editor.selected() === rootId()}
                        aria-label={specOf(PAGE).label()}
                        tabIndex={tabStop() === rootId() ? 0 : -1}
                    >
                        <PageLook style={editor.document()?.style}>
                            <PageView source={source} root={rootId()} />
                        </PageLook>
                    </DeviceFrame>
                    <div class={styles.overlay} aria-hidden="true">
                        <Index each={boxes()}>
                            {(box) => (
                                <div
                                    class={cx(styles.box, box().class)}
                                    style={{
                                        left: `${box().x}px`,
                                        top: `${box().y}px`,
                                        width: `${box().width}px`,
                                        height: `${box().height}px`,
                                    }}
                                >
                                    <Show when={box().tag}>
                                        <span class={styles.tag}>{box().tag}</span>
                                    </Show>
                                </div>
                            )}
                        </Index>
                        <Show when={lands()?.marker}>{(shown) => <LandingMarker marker={shown()} />}</Show>
                    </div>
                </div>
            </div>
            <Show when={carried()} keyed>
                {(now) => <Carry carried={now} />}
            </Show>
            <PaperLiveRegion>{said()}</PaperLiveRegion>
        </PaperFlex>
    );
}

/**
 * Where a drag lands: a bar in the slot it goes into, or the empty container
 * it fills; beside a node it pairs up with, that node is outlined too. One
 * marker, so moving between places of one shape slides it there; a new
 * shape (a bar turned vertical, or an empty box) fades in where it is.
 */
function LandingMarker(props: { marker: Marker }): JSX.Element {
    const box = (): Rect => {
        const marker = props.marker;
        if (marker.kind === "inside") return marker.box;
        return marker.kind === "across" ? { x: marker.x, y: marker.y, width: marker.length, height: 0 } : { x: marker.x, y: marker.y, width: 0, height: marker.length };
    };
    const partner = () => (props.marker.kind === "inside" ? undefined : props.marker.partner);
    const at = (rect: Rect): JSX.CSSProperties => ({ left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    return (
        <>
            <Show when={partner()}>{(rect) => <div class={cx(styles.box, styles.partner)} style={at(rect())} />}</Show>
            {/* a new shape is drawn anew, rather than morphing from a bar to a box through a ring */}
            <Show when={props.marker.kind} keyed>
                {(kind) => <div class={cx(styles.box, styles.marker, styles[kind])} style={at(box())} />}
            </Show>
        </>
    );
}
