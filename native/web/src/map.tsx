// Something large from above, which is dragged and zoomed. Its square pictures come from the panel, a few at a time.
import { dismissToast, getVar, PaperButton, PaperFlex, PaperIcon, PaperInput, PaperText, showError } from "@mileniumhq/paperui";
import { batch, createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, untrack, type JSX } from "solid-js";
import { whole } from "./files";
import type { Node } from "./tree";
import type { View } from "./view";
import { say } from "./words";

const [LEAST, MOST, STEP] = [0.05, 3, 1.2];
/** How much of the room it fills when it's shown as a whole. */
const FILLS = 0.8;
/** How many pictures are asked for at once, as more would only wait for each other, and how many are kept once some aren't in view. */
const AT_ONCE = 2;
const KEPT = 256;
/** When one that couldn't be had is tried again. */
const AGAIN = 30_000;
/** How large a marker is: at scale 1, and at least and at most. */
const MARKER = { usual: 22, least: 18, most: 30, outline: 2 };

interface Point {
    x: number;
    y: number;
}
interface Tile {
    column: number;
    row: number;
    version: number;
}
type Marker = Point & { name: string; src: string };

const clamp = (scale: number) => Math.max(LEAST, Math.min(MOST, scale));

/** What's typed as a number, which nothing isn't. */
const numberOf = (typed: string) => {
    const number = Number(typed);
    return typed.trim() !== "" && Number.isFinite(number) ? number : undefined;
};

/** A canvas takes no variables. */
function token(name: string): string {
    const value = getVar(name);
    if (!value) throw new Error(`there's no --paper-${name}`);
    return value;
}

/** The pictures of one map. */
class Tiles {
    /** Those that are `less` were made smaller, so they aren't sharp when they're looked at from nearer. */
    readonly here = new Map<string, Tile & { picture: ImageBitmap; less: boolean }>();
    private readonly going = new Set<string>();
    private wanted: Tile[] = [];
    private seen = new Set<string>();
    /** How wide each is drawn. */
    private wide = 0;
    /** What went wrong, by the picture: which version that was, the toast that says so, and since when. */
    private readonly failed = new Map<string, { version: number; toast: string; at: number }>();
    private readonly gone = new AbortController();

    constructor(
        private readonly view: View,
        private readonly file: string,
        /** Something is different, and how many are on their way. */
        private readonly changed: (going: number) => void,
    ) {}

    /** What's in view now, with what's wanted most first. */
    want(all: Tile[], wide: number) {
        this.wanted = all;
        this.seen = new Set(all.map(({ column, row }) => `${column}.${row}`));
        this.wide = wide;
        this.next();
    }

    private next() {
        while (this.going.size < AT_ONCE && this.wanted.length) this.get(this.wanted.shift()!);
        this.changed(this.going.size);
    }

    private get({ column, row, version }: Tile) {
        const key = `${column}.${row}`;
        const failed = this.failed.get(key);
        const waits = failed?.version === version && performance.now() - failed.at < AGAIN;
        const here = this.here.get(key);
        const isHere = here?.version === version && !(here.less && here.picture.width < this.wide);
        if (this.going.has(key) || isHere || waits) return;
        this.going.add(key);
        whole(this.view.files, `${this.file}/${key}/${version}`, "image/png", this.gone.signal)
            .then((file) => this.read(file))
            .then(
                ({ picture, less }) => {
                    if (this.gone.signal.aborted) return picture.close();
                    this.here.get(key)?.picture.close();
                    this.here.delete(key);
                    this.here.set(key, { column, row, version, picture, less });
                    for (const [old, { picture }] of this.here) {
                        if (this.here.size <= KEPT) break;
                        if (this.seen.has(old)) continue;
                        picture.close();
                        this.here.delete(old);
                    }
                    this.right(key);
                },
                (error) => {
                    if (this.gone.signal.aborted) return;
                    this.failed.set(key, { version, toast: showError(say("paperui", "map.tileFailed"), error), at: performance.now() });
                },
            )
            .finally(() => {
                this.going.delete(key);
                if (!this.gone.signal.aborted) this.next();
            });
    }

    /** No larger than it takes, as a whole world can be in view. */
    private async read(file: Blob) {
        const picture = await createImageBitmap(file);
        const wide = Math.ceil(this.wide * 2);
        if (wide >= picture.width) return { picture, less: false };
        const smaller = await createImageBitmap(picture, { resizeWidth: wide, resizeHeight: wide, resizeQuality: "high" });
        picture.close();
        return { picture: smaller, less: true };
    }

    /** Those that fail alike share a toast, which goes once all of them are here. */
    private right(key: string) {
        const toast = this.failed.get(key)?.toast;
        this.failed.delete(key);
        if (toast && ![...this.failed.values()].some((other) => other.toast === toast)) dismissToast(toast);
    }

    dispose() {
        this.gone.abort();
        for (const { picture } of this.here.values()) picture.close();
        for (const { toast } of this.failed.values()) dismissToast(toast);
        this.here.clear();
    }
}

export function AreaMap(props: { view: View; node: Node; draw: (nodes: Node[]) => JSX.Element }) {
    let root!: HTMLDivElement;
    let canvas!: HTMLCanvasElement;
    /** Where it's looked at from: a place of it times `scale` and moved by `by` is where that is in the canvas. */
    const [scale, setScale] = createSignal(1);
    const [by, setBy] = createSignal<Point>({ x: 0, y: 0 });
    const [room, setRoom] = createSignal({ width: 0, height: 0 }, { equals: (a, b) => a.width === b.width && a.height === b.height });
    /** Where the pointer is in the canvas. */
    const [pointed, setPointed] = createSignal<Point>();
    const [grabbed, setGrabbed] = createSignal(false);
    const [going, setGoing] = createSignal(0);
    const [drawn, setDrawn] = createSignal(0);
    const again = () => setDrawn((count) => count + 1);

    const file = createMemo(() => props.node.file as string);
    const tiles = createMemo(() => {
        const own = new Tiles(props.view, file(), (count) => batch(() => (setGoing(count), again())));
        onCleanup(() => own.dispose());
        return own;
    });
    const versions = createMemo(() => new Map((props.node.tiles as [number, number, number][]).map(([column, row, version]) => [`${column}.${row}`, version])));

    // ---------- where it's looked at from ----------
    const placeAt = ({ x, y }: Point) => ({ x: (x - by().x) / scale(), y: (y - by().y) / scale() });
    const middle = () => placeAt({ x: room().width / 2, y: room().height / 2 });
    const centre = ({ x, y }: Point) => setBy({ x: room().width / 2 - x * scale(), y: room().height / 2 - y * scale() });
    const zoom = (at: Point, to: number) =>
        batch(() => {
            const [before, after] = [scale(), clamp(to)];
            setBy(({ x, y }) => ({ x: at.x - ((at.x - x) / before) * after, y: at.y - ((at.y - y) / before) * after }));
            setScale(after);
        });
    const hasRoom = createMemo(() => room().width > 0 && room().height > 0);
    createEffect(
        on([file, hasRoom], () => {
            if (!file() || !hasRoom()) return;
            const [left, top, right, bottom] = props.node.whole;
            batch(() => {
                setScale(clamp(Math.min(room().width / (right - left), room().height / (bottom - top)) * FILLS));
                centre({ x: (left + right) / 2, y: (top + bottom) / 2 });
            });
        }),
    );
    createEffect(on([() => props.node.goes?.number, hasRoom], () => props.node.goes && hasRoom() && centre(props.node.goes)));

    // ---------- fingers, and the pointer ----------
    const held = new Map<number, Point>();
    const inMap = ({ clientX, clientY }: MouseEvent) => {
        const { left, top } = canvas.getBoundingClientRect();
        return { x: clientX - left, y: clientY - top };
    };
    /** Between two fingers, and how far they're from each other. */
    const pinch = () => {
        const [a, b] = [...held.values()];
        return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, far: Math.hypot(a.x - b.x, a.y - b.y) };
    };
    const down = (event: PointerEvent) => {
        held.set(event.pointerId, inMap(event));
        setGrabbed(true);
        canvas.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent) => {
        const [at, before] = [inMap(event), held.get(event.pointerId)];
        setPointed(at);
        if (!before) return;
        const from = held.size > 1 ? pinch() : { ...before, far: 0 };
        held.set(event.pointerId, at);
        const to = held.size > 1 ? pinch() : { ...at, far: 0 };
        batch(() => {
            setBy(({ x, y }) => ({ x: x + to.x - from.x, y: y + to.y - from.y }));
            if (from.far) zoom(to, (scale() * to.far) / from.far);
        });
    };
    const up = (event: PointerEvent) => {
        held.delete(event.pointerId);
        setGrabbed(held.size > 0);
    };

    // ---------- drawing ----------
    const heads = new Map<string, HTMLImageElement>();
    const headOf = (src: string) => {
        const address = props.view.picture(src);
        if (!address) return;
        let head = heads.get(address);
        if (!head) {
            heads.set(address, (head = new Image()));
            head.onload = again;
            head.src = address;
        }
        return head.complete && head.naturalWidth > 0 ? head : undefined;
    };
    const draw = () => {
        const pen = canvas.getContext("2d")!;
        const [size, { x: left, y: top }] = [props.node.side * scale(), by()];
        pen.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
        pen.clearRect(0, 0, room().width, room().height);
        for (const { column, row, picture } of tiles().here.values()) {
            if (versions().has(`${column}.${row}`)) pen.drawImage(picture, column * size + left, row * size + top, size, size);
        }
        const side = Math.max(MARKER.least, Math.min(MARKER.most, MARKER.usual * scale()));
        const words = parseFloat(token("text-size-1"));
        const [high, space] = [words * 1.5, words / 3];
        pen.font = `${token("weight-semibold")} ${words}px ${token("font-family")}`;
        pen.textBaseline = "middle";
        pen.lineWidth = MARKER.outline;
        for (const marker of props.node.markers as Marker[]) {
            const [x, y, head] = [marker.x * scale() + left, marker.y * scale() + top, headOf(marker.src)];
            pen.strokeStyle = token("on-color");
            pen.beginPath();
            if (head) {
                pen.drawImage(head, x - side / 2, y - side / 2, side, side);
                pen.rect(x - side / 2, y - side / 2, side, side);
            } else {
                pen.arc(x, y, side / 3, 0, Math.PI * 2);
                pen.fillStyle = token("danger");
                pen.fill();
            }
            pen.stroke();
            const label = x + side / 2 + space;
            pen.fillStyle = token("scrim");
            pen.fillRect(label, y - high / 2, pen.measureText(marker.name).width + space * 2, high);
            pen.fillStyle = token("on-color");
            pen.fillText(marker.name, label + space, y);
        }
    };
    onMount(() => {
        const measure = () => {
            const { clientWidth: width, clientHeight: height } = root;
            [canvas.width, canvas.height] = [Math.round(width * devicePixelRatio), Math.round(height * devicePixelRatio)];
            batch(() => (setRoom({ width, height }), again()));
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(root);
        const wheel = (event: WheelEvent) => {
            event.preventDefault();
            zoom(inMap(event), scale() * (event.deltaY < 0 ? STEP : 1 / STEP));
        };
        canvas.addEventListener("wheel", wheel, { passive: false });
        const [tries, setTries] = createSignal(0);
        const timer = setInterval(() => setTries((count) => count + 1), AGAIN);
        onCleanup(() => {
            observer.disconnect();
            clearInterval(timer);
        });
        createEffect(
            on([tiles, versions, scale, by, room, tries], () => {
                const size = props.node.side * scale();
                if (!hasRoom() || !size) return;
                const at = (own: number, moved: number) => Math.floor((own - moved) / size);
                const [left, top, right, bottom] = [at(0, by().x), at(0, by().y), at(room().width, by().x), at(room().height, by().y)];
                const seen: Tile[] = [];
                for (let column = left; column <= right; column++) {
                    for (let row = top; row <= bottom; row++) {
                        const version = versions().get(`${column}.${row}`);
                        if (version !== undefined) seen.push({ column, row, version });
                    }
                }
                const { x, y } = untrack(middle);
                const far = ({ column, row }: Tile) => (column + 0.5 - x / props.node.side) ** 2 + (row + 0.5 - y / props.node.side) ** 2;
                untrack(() => tiles().want(seen.sort((a, b) => far(a) - far(b)), size * devicePixelRatio));
            }),
        );
        createEffect(() => {
            drawn();
            draw();
        });
    });

    // ---------- going somewhere ----------
    const typed = [createSignal(""), createSignal("")] as const;
    const go = () => {
        const [x, y] = typed.map(([own]) => numberOf(own()));
        // Nothing isn't 0
        if (x !== undefined && y !== undefined) centre({ x, y });
    };
    const field = (axis: 0 | 1) => {
        const [own, set] = typed[axis];
        return (
            <PaperFlex flex minWidth={0}>
                <PaperInput
                    placeholder={props.node.axes[axis]}
                    fullWidth
                    value={own()}
                    error={own().trim() !== "" && numberOf(own()) === undefined ? say("paperui", "map.numbersOnly") : undefined}
                    onInput={(event) => set(event.currentTarget.value)}
                    onKeyDown={(event) => event.key === "Enter" && go()}
                />
            </PaperFlex>
        );
    };
    const shown = () => {
        const at = pointed();
        const { x, y } = at ? placeAt(at) : middle();
        // Zero has no sign
        return `${Math.round(x) || 0}, ${Math.round(y) || 0}`;
    };
    return (
        <div ref={root} class="map" data-key={props.node.key || undefined}>
            <canvas
                ref={canvas}
                classList={{ grabbed: grabbed() }}
                data-paper-no-swipe-back
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={up}
                onPointerLeave={() => setPointed()}
            />
            <div class="controls">
                <div>{props.draw(props.node.tools)}</div>
                <div class="coords">
                    <PaperIcon>my_location</PaperIcon>
                    <PaperText size={2} color="text-subtle">
                        {shown()}
                    </PaperText>
                    <Show when={going() > 0}>
                        <PaperIcon>hourglass_top</PaperIcon>
                        <PaperText size={2} color="text-subtle">
                            {going()}
                        </PaperText>
                    </Show>
                    {field(0)}
                    {field(1)}
                    <PaperButton size="tiny" onClick={go}>
                        {say("paperui", "map.go")}
                    </PaperButton>
                </div>
            </div>
            <Show when={props.node.notes.length}>
                <div class="corner-notes">{props.draw(props.node.notes)}</div>
            </Show>
            <Show when={props.node.empty.length}>
                <div class="nothing">{props.draw(props.node.empty)}</div>
            </Show>
        </div>
    );
}
