// The canvas: the open page drawn with its real components, edited in place.
// A press picks a node; a drag moves it, or places a component dragged in
// from the library. While something is dragged the page is drawn as it would
// be after the drop (the page makes room), and the nearest few other places
// it could land are outlined. The places come from lib/document.ts; which is
// nearest is measured against where the nodes were when the drag started
// (zones.ts), so the room the page makes never moves the target under the
// pointer.
import { batch, createEffect, createMemo, createSignal, Index, Match, on, onCleanup, onMount, Show, Switch, untrack, type JSX } from "solid-js";
import { cx, PaperError, PaperFlex, PaperLiveRegion, PaperLoader } from "@mileniumhq/paperui";
import { PAGE, type PageDocument, type PageNode } from "../lib/contract";
import { createNode, labelOf, insertNode, moveNode, pathTo, type DropTarget } from "../lib/document";
import { specOf } from "../lib/components";
import { useEditor } from "../editor";
import { deleteSelected, selectParent } from "../editor/selection";
import { deviceWidth } from "../shell/view";
import { DeviceFrame } from "../preview/DeviceFrame";
import { PageLook } from "./look";
import { PageView, type ItemProps, type PageSource } from "./render";
import { nearestZones, type Rect, type Zone } from "./zones";
import { t } from "../lang";
import styles from "./canvas.module.css";

/** How far a mouse press moves before it is a drag, in CSS pixels: the same as the library's. */
const DRAG_AFTER = 6;
/** How long a finger rests on a node before it is picked up, in milliseconds. */
const HOLD = 350;
/** How near the top or bottom of the canvas a drag scrolls it, in CSS pixels, and how fast at the very edge. */
const SCROLL_EDGE = 48;
const SCROLL_SPEED = 16;

const sameTarget = (a: DropTarget | undefined, b: DropTarget | undefined) => a?.kind === b?.kind && a?.of === b?.of;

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

    // ─── Dragging: the page as it would be after the drop ───────────────────

    /** a component from the library gets its node once, so the drop keeps the row the page made for it */
    const ghost = createMemo(on(editor.drag, (drag) => (drag?.kind === "new" ? createNode(drag.type) : undefined)));
    const dragged = () => {
        const drag = editor.drag();
        return drag?.kind === "move" ? drag.id : ghost()?.id;
    };
    // equal when they offer the same places, so a move that changes only distances redraws nothing
    const [zones, setZones] = createSignal<Zone[]>([], {
        equals: (a, b) => a.length === b.length && a.every((zone, index) => sameTarget(zone.target, b[index].target)),
    });
    const target = createMemo(() => zones()[0]?.target, undefined, { equals: sameTarget });
    /** the page the drag's places were measured on: they only fit that page */
    const [measuredOn, setMeasuredOn] = createSignal<PageDocument>();

    /** what the canvas draws: the saved page, or, while a drag is over a place, the page after the drop */
    const shown = createMemo((): PageDocument => {
        const doc = saved();
        const drag = editor.drag();
        const to = target();
        // the page changed under the drag (another window, a save that failed): it's drawn as it is until the drag ends
        if (!drag || !to || doc !== measuredOn()) return doc;
        if (drag.kind === "move") return moveNode(doc, drag.id, to);
        return insertNode(doc, ghost()!, to);
    });
    const byId = createMemo(() => {
        const nodes = new Map<string, PageNode>();
        const visit = (node: PageNode) => {
            nodes.set(node.id, node);
            node.children?.forEach(visit);
        };
        visit(shown().root);
        return nodes;
    });
    const levels = createMemo(() => {
        const depth = new Map<string, number>();
        const visit = (node: PageNode, level: number) => {
            depth.set(node.id, level);
            node.children?.forEach((child) => visit(child, level + 1));
        };
        visit(shown().root, 1);
        return depth;
    });

    /** where each node was drawn when the drag started, from the stage's corner, and the page it was measured on */
    let snapshot: { doc: PageDocument; rects: Map<string, Rect> } | undefined;
    let pointer: { x: number; y: number } | undefined;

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

    /** the zones near the pointer now; none while it is off the canvas */
    const findZones = () => {
        const drag = untrack(editor.drag);
        if (!drag || !snapshot || !pointer) return setZones([]);
        const view = scroller.getBoundingClientRect();
        const over = pointer.x >= view.left && pointer.x <= view.right && pointer.y >= view.top && pointer.y <= view.bottom;
        if (!over) return setZones([]);
        const origin = stage.getBoundingClientRect();
        const point = { x: pointer.x - origin.left, y: pointer.y - origin.top };
        setZones(nearestZones(snapshot.doc, snapshot.rects, point, drag.kind === "move" ? drag.id : undefined));
    };

    const drop = () => {
        const drag = untrack(editor.drag);
        const to = untrack(target);
        if (!drag) return;
        batch(() => {
            if (to) {
                if (drag.kind === "move") {
                    editor.apply((doc) => moveNode(doc, drag.id, to));
                    editor.select(drag.id);
                } else {
                    const node = untrack(ghost)!;
                    editor.apply((doc) => insertNode(doc, node, to));
                    editor.select(node.id);
                }
            }
            endDrag();
        });
    };
    const endDrag = () => {
        batch(() => {
            editor.endDrag();
            setZones([]);
        });
    };

    // the saved page changed under a drag (another window, or a save that failed): the places measured are gone
    createEffect(on(saved, () => untrack(editor.drag) && endDrag(), { defer: true }));

    // follows a drag from its start, wherever it began (the library or the page)
    createEffect(
        on(editor.drag, (drag) => {
            if (!drag) return;
            snapshot = { doc: untrack(saved), rects: measureAll() };
            setMeasuredOn(snapshot.doc);
            pointer = undefined;
            const move = (e: PointerEvent) => {
                pointer = { x: e.clientX, y: e.clientY };
                findZones();
            };
            const up = () => drop();
            const cancel = () => endDrag();
            const key = (e: KeyboardEvent) => {
                if (e.key !== "Escape") return;
                e.preventDefault();
                e.stopPropagation();
                endDrag();
            };
            // capture: the drop lands before the library's own release lets go of the drag
            window.addEventListener("pointermove", move, true);
            window.addEventListener("pointerup", up, true);
            window.addEventListener("pointercancel", cancel, true);
            window.addEventListener("keydown", key, true);
            scroller.addEventListener("scroll", findZones);
            const scrolling = autoscroll();
            onCleanup(() => {
                window.removeEventListener("pointermove", move, true);
                window.removeEventListener("pointerup", up, true);
                window.removeEventListener("pointercancel", cancel, true);
                window.removeEventListener("keydown", key, true);
                scroller.removeEventListener("scroll", findZones);
                scrolling();
                setMeasuredOn(undefined);
                snapshot = undefined;
                pointer = undefined;
            });
        }),
    );

    /** scrolls the canvas while a drag rests near its top or bottom; returns how to stop */
    const autoscroll = () => {
        let frameId = requestAnimationFrame(function step() {
            if (pointer) {
                const view = scroller.getBoundingClientRect();
                const inside = pointer.x >= view.left && pointer.x <= view.right;
                const up = pointer.y - view.top;
                const down = view.bottom - pointer.y;
                if (inside && up >= 0 && up < SCROLL_EDGE) scroller.scrollTop -= SCROLL_SPEED * (1 - up / SCROLL_EDGE);
                else if (inside && down >= 0 && down < SCROLL_EDGE) scroller.scrollTop += SCROLL_SPEED * (1 - down / SCROLL_EDGE);
            }
            frameId = requestAnimationFrame(step);
        });
        return () => cancelAnimationFrame(frameId);
    };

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
        const id = nodeAt(down.target);
        if (id === undefined || id === untrack(rootId)) return;
        const start = () => {
            pressDragged = true;
            // the stage holds the pointer: the node's own box may be redrawn elsewhere while it moves
            stage.setPointerCapture(down.pointerId);
            editor.startDrag({ kind: "move", id });
            stop();
        };
        const touch = down.pointerType === "touch";
        const timer = touch ? setTimeout(start, HOLD) : undefined;
        // a touch's events stay with the element it began on, and the page
        // making room redraws that element elsewhere, out of the stage: it
        // stops the scroll itself until the finger lifts
        const pressed = down.target instanceof Element ? down.target : undefined;
        if (touch) pressed?.addEventListener("touchmove", holdScroll as EventListener, { passive: false });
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
            pressed?.removeEventListener("touchmove", holdScroll as EventListener);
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

    // ─── The overlay: picked, hovered and focused boxes, and the places to drop ──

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
        const drag = editor.drag();
        if (drag) {
            // the first is where it lands, drawn as the node itself; the rest are outlined
            for (const zone of zones().slice(1)) {
                const el = elementOf(zone.target.of);
                if (!el) continue;
                const box = rectOf(el);
                const kind = zone.target.kind;
                if (kind === "inside") next.push({ ...box, class: cx(styles.zone, styles.zoneInside) });
                else if (kind === "before" || kind === "after") next.push({ ...box, y: kind === "before" ? box.y : box.y + box.height, height: 0, class: cx(styles.zone, styles.zoneAcross) });
                else next.push({ ...box, x: kind === "left" ? box.x : box.x + box.width, width: 0, class: cx(styles.zone, styles.zoneAlong) });
            }
        } else {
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
    createEffect(on([shown, () => editor.selected(), hovered, focused, zones, () => editor.drag(), deviceWidth], remeasure));
    onMount(() => {
        const observer = new ResizeObserver(remeasure);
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
                class={cx(props.class, props.id === dragged() && styles.ghost)}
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
                        class={cx(styles.frame, rootId() === dragged() && styles.ghost)}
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
                    </div>
                </div>
            </div>
            <PaperLiveRegion>{said()}</PaperLiveRegion>
        </PaperFlex>
    );
}
