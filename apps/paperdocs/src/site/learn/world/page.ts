// A learn page's worlds (World.tsx), drawn live with WebGL: dist/js/learn-world.js.
// Without it, or where WebGL is missing, each shows its still pictures.
//
// It draws only when something changes. The chapters' world builds as it
// comes on screen, takes the stage of the chapter at the reading line near
// the top of the screen, and turns as the chapters scroll past. Under
// reduced motion it stands finished and still.

import { Choreography } from "./motion";
import { WorldRenderer } from "./renderer";
import { GROWING, SPIN, STAGES, WIDE, type World } from "./worlds";

const WORLDS: Record<string, { world: World; blocks: (box: DOMRect) => number }> = {
    // a 12 × 10 block box
    growing: { world: GROWING, blocks: (box) => box.width / 12 },
    // as wide as the page, 9 blocks tall
    wide: { world: WIDE, blocks: (box) => box.height / 9 },
};

const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

for (const box of document.querySelectorAll<HTMLElement>("[data-world]")) start(box);

function start(box: HTMLElement) {
    const kind = WORLDS[box.dataset.world ?? ""];
    const canvas = box.querySelector("canvas");
    if (!kind || !canvas) throw new Error(`paperdocs: no world named ${box.dataset.world}, or no canvas for it`);
    const renderer = WorldRenderer.create(canvas, kind.world);
    // quiet: without WebGL the page keeps the stills it was built with
    if (!renderer) return;
    const { world } = kind;
    // the box shows its canvas, and chapters take the layout of their one world
    const chapters = box.closest<HTMLElement>("[data-chapters]");
    const live = chapters ? [box, chapters] : [box];
    for (const element of live) element.dataset.live = "";

    const choreography = new Choreography(renderer.mesh.ownerList);
    const building = Boolean(world.ground?.build) && !still;
    if (!building) choreography.setStage(STAGES, Number.NEGATIVE_INFINITY);

    let visible = false;
    let frame = 0;
    let turn = world.turn;
    let lost = false;
    const draw = (now: number) => {
        frame = 0;
        if (!visible || lost) return;
        const { motions, moving } = choreography.motions(now);
        renderer.draw(turn, motions);
        if (moving) request();
    };
    const request = () => {
        if (!frame) frame = requestAnimationFrame(draw);
    };

    const resize = () => {
        const area = canvas.getBoundingClientRect();
        const frameBox = box.getBoundingClientRect();
        const block = kind.blocks(frameBox);
        renderer.setView({
            width: area.width,
            height: area.height,
            scale: Math.min(devicePixelRatio || 1, 2),
            block,
            distance: block * 60,
            origin: [
                frameBox.left + frameBox.width / 2 - (area.left + area.width / 2),
                frameBox.top + frameBox.height / 2 - (area.top + area.height / 2),
            ],
        });
        request();
    };
    new ResizeObserver(resize).observe(box);
    // the browser may take the context back (a GPU reset, too many pages): the stills stand in
    canvas.addEventListener("webglcontextlost", () => {
        lost = true;
        for (const element of live) delete element.dataset.live;
    });

    new IntersectionObserver((entries) => {
        // a batch can hold several changes for the canvas: the last is the current one
        visible = entries[entries.length - 1].isIntersecting;
        if (visible) request();
    }).observe(canvas);

    if (!building || !chapters) return;

    // the build: held while it is off screen, played as it comes on, and
    // already standing if it is on screen when the page opens
    const opened = box.getBoundingClientRect();
    if (opened.bottom < 0 || opened.top > innerHeight) {
        choreography.hold();
        const arrive = new IntersectionObserver(
            (entries) => {
                if (!entries.some((entry) => entry.isIntersecting)) return;
                arrive.disconnect();
                choreography.build(performance.now());
                request();
            },
            // as its top clears the bottom fifth of the screen, below a phone's copy, where it is seen whole
            { rootMargin: "0px 0px -20% 0px" },
        );
        arrive.observe(box);
    }

    // the stage of the chapter at the reading line; the first holds until the next arrives
    const steps = new IntersectionObserver(
        (entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                choreography.setStage(Number(entry.target.getAttribute("data-chapter")), performance.now());
                request();
            }
        },
        { rootMargin: "-15% 0px -85% 0px" },
    );
    for (const chapter of chapters.querySelectorAll("[data-chapter]")) steps.observe(chapter);

    // the turn, over the chapters' whole run past the screen
    const scroll = () => {
        const run = chapters.getBoundingClientRect();
        const progress = Math.min(1, Math.max(0, -run.top / Math.max(1, run.height - innerHeight)));
        const next = world.turn - SPIN + 2 * SPIN * progress;
        if (Math.abs(next - turn) < 0.01) return;
        turn = next;
        request();
    };
    addEventListener("scroll", scroll, { passive: true });
    scroll();
}
