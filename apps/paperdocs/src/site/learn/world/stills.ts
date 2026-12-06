// The worlds as still pictures (public/renders/world-*.png), for pages that
// can't draw them live: without scripts, without WebGL. Each is drawn by the
// live renderer (renderer.ts) through scripts/render-worlds.mjs, framed as
// the live canvas is (World.tsx), at the turn the live world has partway
// through its chapter.

import { Choreography } from "./motion";
import { WorldRenderer, type View } from "./renderer";
import { GROWING, PORTRAIT, SPIN, STAGES, WIDE, type World } from "./worlds";

export interface Still {
    name: string;
    world: World;
    /** the chapter whose stage it shows; everything when unset */
    stage?: number;
    turn: number;
    /** its size in blocks, and where its eye looks, from its centre, in blocks */
    size: [number, number];
    origin: [number, number];
    /** the eye's distance, in blocks */
    distance: number;
    shift?: [number, number];
}

/** A chapters world's canvas: its 12 × 10 block box, with room above for what stands tallest and a block around. */
export const CHAPTERS_FRAME = { size: [14, 15], origin: [0, 1.5] } as const;
/** The wide world's canvas: its 9 block tall box with 4 more above, as wide as 25 blocks of page. */
export const WIDE_FRAME = { size: [25, 13], origin: [0, 2] } as const;

const growing = (stage: number): Still => ({
    name: `world-growing-${stage}`,
    world: GROWING,
    stage,
    turn: GROWING.turn - SPIN + (2 * SPIN * (stage - 0.5)) / STAGES,
    size: [...CHAPTERS_FRAME.size],
    origin: [...CHAPTERS_FRAME.origin],
    distance: 60,
});

export const STILLS: Still[] = [
    ...Array.from({ length: STAGES }, (_, index) => growing(index + 1)),
    { name: "world-wide", world: WIDE, turn: WIDE.turn, size: [...WIDE_FRAME.size], origin: [...WIDE_FRAME.origin], distance: 60 },
    // head and shoulders, a block a little wider than the frame
    { name: "world-ash", world: PORTRAIT, turn: PORTRAIT.turn, size: [1 / 1.2, 1 / 1.2], origin: [0, 0], distance: 8 / 1.2, shift: [0, 4.3 / 1.2] },
];

/** Draws a still `block` pixels to a block into `canvas`, as a PNG data URL. */
export function renderStill(canvas: HTMLCanvasElement, still: Still, block: number): string {
    const renderer = WorldRenderer.create(canvas, still.world, { keep: true });
    if (!renderer) throw new Error("paperdocs: this browser has no WebGL to draw the worlds with");
    const view: View = {
        width: Math.round(still.size[0] * block),
        height: Math.round(still.size[1] * block),
        scale: 1,
        block,
        distance: still.distance * block,
        origin: [still.origin[0] * block, still.origin[1] * block],
        shift: still.shift && [still.shift[0] * block, still.shift[1] * block],
    };
    renderer.setView(view);
    const choreography = new Choreography(renderer.mesh.ownerList);
    choreography.setStage(still.stage ?? STAGES, Number.NEGATIVE_INFINITY);
    const { motions } = choreography.motions(0);
    renderer.draw(still.turn, motions);
    return canvas.toDataURL("image/png");
}
