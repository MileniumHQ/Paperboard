import { createSignal, For, Index, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { haptic, motionTiming, PaperText, showError } from "@mileniumhq/paperui";
import logo from "../../../assets/logo/paperboard-dark.svg?raw";
import dropSound from "../../../assets/congregation-drop.mp3";
import { planFall } from "./fall";
import {
    ARROWS, camera, CHEVRON_TOP, CHEVRONS, END, FALLING_CHIP, FLASH, FRAME_HEIGHT, GROUND_Y, HANDOFF, JUMP, jumpHeight, LOWER, MAZE, MAZE_PARALLAX,
    MOVES, PLATFORM, PLATFORM_CHIPS, PLATFORM_CROSS, PLATFORM_LINES, PLATFORM_PLATES, PLATFORM_RED_WIRES, PLATFORM_WIRES, PLAYER_SIZE, PLAYER_X,
    SLOPE, SPECKS, STEP, track, UPPER, dust, type Block, type Lines, type Point,
} from "./scene";
import styles from "./LogoDrop.module.css";

export interface LogoDropProps {
    /** the logo's icon in the launcher, where it falls from */
    from: DOMRect;
    /** what the camera leaves behind: the launcher, moved up as the camera goes down */
    stage: HTMLElement;
    /** how far down the screen the stage reaches, Home and all, in pixels */
    floor: number;
    /** made in the click that set this off, so it is allowed to play */
    audio: AudioContext;
    /** the screen is about to come back */
    onReturn: () => void;
    onDone: () => void;
}

/** how long the screen stays blank after the drop, in ms */
const BLANK = 1000;
/** how long the bits the player kicks up last, in seconds */
const DUST_LIFE = 0.3;
/** the frame's width in the video's units */
const FRAME_WIDTH = 1280;

const points = (line: readonly Point[]) => line.map(([x, y]) => `${x},${y}`).join(" ");

// the logo's icon, without its wordmark
function logoIcon(): SVGSVGElement {
    const holder = document.createElement("div");
    holder.innerHTML = logo;
    const svg = holder.querySelector("svg");
    const wordmark = svg?.querySelector("#wordmark");
    if (!svg || !wordmark) throw new Error("The Paperboard logo has no icon and wordmark to split.");
    wordmark.remove();
    svg.querySelector("title")?.remove();
    // the icon is the drawing's first 875 units
    svg.setAttribute("viewBox", "0 0 875 875");
    svg.removeAttribute("width");
    svg.removeAttribute("height");
    // the launcher's logo has these ids
    svg.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
    return svg;
}

function Fills(props: { blocks: readonly Block[] }) {
    return (
        <For each={props.blocks}>
            {(b) => (
                <>
                    <rect class={styles.fill} x={b.x} y={b.y} width={b.size} height={b.size} />
                    <polygon class={styles.facet} points={`${b.x},${b.y} ${b.x + b.size},${b.y} ${b.x},${b.y + b.size}`} />
                </>
            )}
        </For>
    );
}

// the outline's outer edge is the block's
function Outlines(props: { blocks: readonly Block[] }) {
    return <For each={props.blocks}>{(b) => <rect class={styles.outline} x={b.x + 3} y={b.y + 3} width={b.size - 6} height={b.size - 6} />}</For>;
}

function Plates(props: { plates: readonly Block[] }) {
    return <For each={props.plates}>{(p) => <rect class={styles.plate} x={p.x} y={p.y} width={p.size} height={p.size} />}</For>;
}

function LineMarks(props: { lines: readonly Lines[] }) {
    return (
        <For each={props.lines}>
            {(l) => <For each={[0, 1, 2, 3]}>{(i) => <rect class={styles.mark} x={l.x} y={l.y + i * 9.2} width={l.width} height={3} />}</For>}
        </For>
    );
}

function Cross(props: { at: Point }) {
    const [x, y] = props.at;
    return <path class={styles.cross} d={`M${x - 8} ${y - 8}L${x + 8} ${y + 8}M${x + 8} ${y - 8}L${x - 8} ${y + 8}`} />;
}

function Chip(props: { at: Point }) {
    return <rect class={styles.chip} x={props.at[0]} y={props.at[1]} width={33} height={33} />;
}

function Wires(props: { wires: readonly (readonly Point[])[]; red?: boolean }) {
    return <For each={props.wires}>{(w) => <polyline class={props.red ? styles.redWire : styles.wire} points={points(w)} />}</For>;
}

// Clicking the launcher's logo 67 times drops it: it spins down to the middle
// of the screen, the camera follows it down a little slower, and it lands in
// a recreation of the drop in the Congregation video, in Paperboard's colors.
// Then the screen goes blank, and after a second everything is back.
export default function LogoDrop(props: LogoDropProps) {
    let world: SVGGElement | undefined;
    let maze: SVGGElement | undefined;
    let specks: SVGGElement | undefined;
    let ground: SVGRectElement | undefined;
    let player: HTMLDivElement | undefined;
    let overlay: HTMLDivElement | undefined;
    const groups: Partial<Record<keyof typeof MOVES, SVGGElement>> = {};
    const dustBits: SVGRectElement[] = [];

    const width = window.innerWidth;
    const height = window.innerHeight;
    const scale = height / FRAME_HEIGHT;
    // the video's frame across the window; on a narrow one, the player stays a third of the way in
    const left = Math.max((width - FRAME_WIDTH * scale) / 2, width * 0.37 - PLAYER_X * scale);
    const fromX = props.from.left + props.from.width / 2;
    const fromY = props.from.top + props.from.height / 2;
    const fromSize = props.from.width;
    const fall = planFall(fromY, height);
    const landedAt = fall.cameraY(fall.landing);
    // whole turns, so it lands upright
    const turns = Math.max(1, Math.round(fall.landing * 2.2));

    const [flash, setFlash] = createSignal(false);
    const [blank, setBlank] = createSignal(false);
    const [leaving, setLeaving] = createSignal(false);

    let source: AudioBufferSourceNode | undefined;
    let frameId = 0;
    const timers: ReturnType<typeof setTimeout>[] = [];
    let landed = false;

    const draw = (t: number) => {
        // the video's time, once the logo has landed
        const video = HANDOFF + Math.max(0, t - fall.landing);
        const view = t < fall.landing ? { x: 0, y: (fall.cameraY(t) - landedAt) / scale } : camera(video);
        const shift = t < fall.landing ? fall.cameraY(t) : landedAt + view.y * scale;
        props.stage.style.translate = `0 ${-shift}px`;
        ground!.setAttribute("y", `${Math.max(0, props.floor - shift)}`);
        world!.setAttribute("transform", `translate(${left - view.x * scale} ${-view.y * scale}) scale(${scale})`);
        maze!.setAttribute("transform", `translate(${MAZE_PARALLAX * view.x} 0)`);
        specks!.setAttribute("transform", `translate(0 ${-25 * (video - HANDOFF)})`);
        for (const name of Object.keys(MOVES) as (keyof typeof MOVES)[]) {
            const move = MOVES[name];
            const group = groups[name]!;
            group.setAttribute("transform", `translate(0 ${track(move.y, video)})`);
            group.setAttribute("opacity", `${track(move.shown, video)}`);
        }

        // the dust the player kicks up while it runs, where it came off
        const now = Math.floor((Math.min(video, JUMP) - HANDOFF) * 60);
        dustBits.forEach((bit, i) => {
            const frame = now - i;
            const born = HANDOFF + frame / 60;
            const age = video - born;
            if (t < fall.landing || frame < 0 || age > DUST_LIFE) {
                bit.setAttribute("opacity", "0");
                return;
            }
            const d = dust(frame);
            bit.setAttribute("x", `${PLAYER_X + camera(born).x + d.x}`);
            bit.setAttribute("y", `${GROUND_Y + d.y - d.rise * age}`);
            bit.setAttribute("width", `${d.size}`);
            bit.setAttribute("height", `${d.size}`);
            bit.setAttribute("opacity", `${1 - age / DUST_LIFE}`);
        });

        // the logo: falling and spinning down to where the player is, then the player
        // a logo that starts where it lands has nowhere to go
        const going = fall.landing > 0 ? Math.min(t / fall.landing, 1) : 1;
        const ease = going * going * (3 - 2 * going);
        const toX = left + PLAYER_X * scale;
        const x = t < fall.landing ? fromX + (toX - fromX) * ease : toX;
        const y = t < fall.landing ? fall.logoY(t) : (GROUND_Y - jumpHeight(video) - view.y) * scale;
        const size = fromSize + (PLAYER_SIZE * scale - fromSize) * ease;
        const angle = t < fall.landing ? 360 * turns * going : Math.max(0, video - JUMP) * 430;
        player!.style.width = `${size}px`;
        player!.style.height = `${size}px`;
        player!.style.transform = `translate(${x - size / 2}px, ${y - size / 2}px) rotate(${angle}deg)`;

        if (t >= fall.landing && !landed) {
            landed = true;
            haptic("land");
        }
        if (video >= FLASH && !flash()) {
            setFlash(true);
            haptic("thud");
        }
    };

    const finish = () => {
        setBlank(true);
        // cut dead with the picture, mid-note
        source?.stop();
        props.stage.style.translate = "";
        timers.push(setTimeout(() => {
            props.onReturn();
            setLeaving(true);
            timers.push(setTimeout(props.onDone, motionTiming(overlay!, { speed: "long" }).duration));
        }, BLANK));
    };

    onMount(() => {
        const start = performance.now();
        const tick = (now: number) => {
            const t = (now - start) / 1000;
            if (HANDOFF + t - fall.landing >= END) {
                finish();
                return;
            }
            draw(t);
            frameId = requestAnimationFrame(tick);
        };
        draw(0);
        frameId = requestAnimationFrame(tick);

        // the slice of the song from the same 0.4 seconds, started as the logo lands; it runs
        // a little long, so it's the screen going blank that cuts it (finish)
        void fetch(dropSound)
            .then((response) => {
                if (!response.ok) throw new Error(`The drop's sound didn't load (${response.status}).`);
                return response.arrayBuffer();
            })
            .then((data) => props.audio.decodeAudioData(data))
            .then((buffer) => {
                // too late to play: the drop is over
                if (blank()) return;
                const node = props.audio.createBufferSource();
                node.buffer = buffer;
                node.connect(props.audio.destination);
                // sound leaves the speakers a little after it is played
                const late = props.audio.outputLatency || props.audio.baseLatency || 0;
                const startsIn = fall.landing - (performance.now() - start) / 1000 - late;
                if (startsIn >= 0) node.start(props.audio.currentTime + startsIn);
                else node.start(0, -startsIn);
                source = node;
            })
            .catch((err: unknown) => showError("Couldn't play the drop", err));
    });

    onCleanup(() => {
        cancelAnimationFrame(frameId);
        timers.forEach(clearTimeout);
        props.stage.style.translate = "";
        // kept only once started, so it can be stopped
        source?.stop();
        void props.audio.close();
    });

    const group = (name: keyof typeof MOVES) => (el: SVGGElement) => {
        groups[name] = el;
    };

    return (
        <Portal>
            <div ref={overlay} class={styles.overlay} classList={{ [styles.leaving]: leaving() }} aria-hidden="true">
                <svg class={styles.stage} classList={{ [styles.flash]: flash() }} width={width} height={height}>
                    <rect ref={ground} class={styles.ground} x={0} y={props.floor} width={width} height={height} />
                    <g ref={world}>
                        <g ref={maze}>
                            <For each={MAZE}>{(line) => <polyline class={styles.maze} points={points(line)} />}</For>
                        </g>
                        <Plates plates={PLATFORM_PLATES} />
                        <Wires wires={PLATFORM_WIRES} />
                        <Wires wires={PLATFORM_RED_WIRES} red />
                        <Fills blocks={PLATFORM} />
                        <Outlines blocks={PLATFORM} />
                        <LineMarks lines={PLATFORM_LINES} />
                        <Cross at={PLATFORM_CROSS} />
                        <For each={PLATFORM_CHIPS}>{(at) => <Chip at={at} />}</For>
                        <g ref={group("chip")}>
                            <Chip at={FALLING_CHIP} />
                        </g>

                        <g ref={group("upper")}>
                            <Plates plates={[UPPER.plate]} />
                            <Wires wires={UPPER.wires} red />
                            <Fills blocks={[UPPER.block]} />
                            <Outlines blocks={[UPPER.block]} />
                            <LineMarks lines={[UPPER.lines]} />
                            <Chip at={UPPER.chip} />
                        </g>
                        <g ref={group("lower")}>
                            <Plates plates={[LOWER.plate]} />
                            <Wires wires={LOWER.wires} red />
                            <Fills blocks={LOWER.blocks} />
                            <Outlines blocks={LOWER.blocks} />
                            <Cross at={LOWER.cross} />
                            <Chip at={LOWER.chip} />
                        </g>
                        <g ref={group("slope")}>
                            <polygon class={styles.fill} points={points(SLOPE.corners)} />
                            <polyline class={styles.outline} points={points([SLOPE.corners[2], SLOPE.corners[0], SLOPE.corners[1]])} />
                            <LineMarks lines={[SLOPE.lines]} />
                        </g>
                        <g ref={group("step")}>
                            <Fills blocks={[STEP.block]} />
                            <Outlines blocks={[STEP.block]} />
                            <LineMarks lines={[STEP.lines]} />
                        </g>

                        <For each={ARROWS}>
                            {(arrow) => (
                                <>
                                    <polygon class={styles.arrow} points={points([arrow.tip, [arrow.tip[0] + 30, arrow.tip[1] + 29.5], [arrow.tip[0], arrow.tip[1] + 59]])} />
                                    <For each={arrow.dots}>{([x, y, size]) => <rect class={styles.arrow} x={x} y={y} width={size} height={size} transform={`rotate(20 ${x} ${y})`} />}</For>
                                </>
                            )}
                        </For>
                        <For each={CHEVRONS}>
                            {(x) => <polygon class={styles.chevron} points={points([[x, CHEVRON_TOP], [x + 30, CHEVRON_TOP], [x + 66, CHEVRON_TOP + 62.5], [x + 30, CHEVRON_TOP + 125], [x, CHEVRON_TOP + 125], [x + 36, CHEVRON_TOP + 62.5]])} />}
                        </For>
                        <g ref={specks}>
                            <For each={SPECKS}>{([x, y]) => <rect class={styles.speck} x={x} y={y} width={8} height={8} />}</For>
                        </g>
                        <Index each={Array.from({ length: Math.ceil(DUST_LIFE * 60) })}>{() => <rect ref={(el) => dustBits.push(el)} class={styles.dust} opacity={0} />}</Index>
                    </g>
                </svg>
                <div ref={player} class={styles.player}>
                    {logoIcon()}
                </div>
                {/* once the launcher is on its way up, so it doesn't land on the launcher's own text */}
                <PaperText class={styles.warning} style={{ "animation-delay": `${fall.following * 1000}ms` }} as="p" rounded weight={800} size={5}>
                    (volume warning)
                </PaperText>
                <Show when={blank()}>
                    <div class={styles.blank} />
                </Show>
            </div>
        </Portal>
    );
}
