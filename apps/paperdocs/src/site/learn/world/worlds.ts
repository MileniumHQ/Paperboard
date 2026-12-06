// The worlds a learn page draws (mesh.ts packs them, renderer.ts draws them):
// what stands on each, where, and how it is seen.
//
// A world's ground is a stack of blocks, `width` along x and `depth` along y
// (toward its front edge), two blocks deep, and everything stands on its top.
// Each piece is a model (props.ts, tworpian.ts) placed at `at`, in blocks,
// turned a right angle on the grid by `yaw`: 0 faces the front edge (+y), 90
// the left (-x).

import type { Poly } from "./model";
import { house, idolStatue, palmTree, rocket, statue } from "./props";
import type { Design, Pose } from "./tworpian";
import { SMUG, TWORPIANS } from "./tworpians";

export type Yaw = 0 | 90 | 180 | 270;
/** How many chapters a growing world has: one stage each. */
export const STAGES = 4;
/** The chapter (from 2, up to STAGES) whose stage brings a piece in; a world without stages shows everything. */
export type Stage = 2 | 3 | 4;

export interface Player {
    design: Design;
    pose: Pose;
    at: [number, number];
    yaw: Yaw;
}

export interface Prop {
    model: () => Poly[];
    at: [number, number];
    yaw: Yaw;
    stage: Stage;
}

export interface World {
    ground?: {
        width: number;
        depth: number;
        /** drop in block by block as it comes on screen; otherwise only the sides that can be seen are drawn */
        build: boolean;
    };
    players: Player[];
    props: Prop[];
    /** the view: tilted back `tilt` degrees, turned `turn` degrees about the ground's centre (more turns it clockwise) */
    tilt: number;
    turn: number;
}

/** How far a world that turns with the page turns either side of its rest, in degrees. */
export const SPIN = 30;

// The Tworpians (tworpians.ts) each posed as themselves: Lucas half asleep;
// Cam tall and calm, eyes half shut; Pxl mid-hop with an arm up and the bow;
// Ash smug; Kat with both arms up, surprised, in the captain's cap.
const POSES = {
    lucas: { eyes: { upperLid: 0.15, upperTilt: -0.35, gazeY: -0.18 }, raise: [-0.06, -0.06], roll: 0.22, hop: 0 },
    cam: { eyes: { upperLid: 0.75, gazeX: 0.3 }, raise: [0, 0], roll: -0.06, hop: 0 },
    pxl: { eyes: { open: 1.1, size: 1.1, gazeY: 0.1 }, raise: [0.3, 2.3], roll: -0.2, hop: 0.9 },
    ash: { eyes: SMUG, raise: [-0.1, 0.5], roll: 0.12, hop: 0 },
    kat: { eyes: { open: 1.3, size: 1.18 }, raise: [2.2, 2.2], roll: 0, hop: 0 },
} satisfies Record<keyof typeof TWORPIANS, Pose>;

const player = (name: keyof typeof TWORPIANS, at: [number, number], yaw: Yaw = 0): Player => ({
    design: TWORPIANS[name],
    pose: POSES[name],
    at,
    yaw,
});

/**
 * The world an intro page's chapters build, 8 × 8 blocks, seen from above
 * its front-left corner. The first chapter drops the blocks in; the players
 * chapter (2) brings everyone and a house, the backups chapter (3) palms and
 * stone statues, and the plugins chapter (4) a rocket and a tiny idol. It
 * turns `SPIN` either way as the chapters scroll past.
 */
export const GROWING: World = {
    ground: { width: 8, depth: 8, build: true },
    players: [
        player("lucas", [2.7, 3.0]),
        player("cam", [3.1, 4.1], 90),
        player("pxl", [4.4, 4.6], 90),
        player("ash", [6.2, 6.5], 90),
        player("kat", [2.4, 6.0]),
    ],
    props: [
        { model: house, at: [5.0, 1.5], yaw: 0, stage: 2 },
        { model: () => palmTree(1), at: [1.0, 1.1], yaw: 0, stage: 3 },
        { model: () => palmTree(-1), at: [7.1, 4.6], yaw: 90, stage: 3 },
        { model: statue, at: [2.9, 0.6], yaw: 0, stage: 3 },
        { model: statue, at: [0.8, 4.6], yaw: 90, stage: 3 },
        // in the back corner, standing over the house's roof
        { model: rocket, at: [7.1, 0.95], yaw: 0, stage: 4 },
        { model: idolStatue, at: [4.2, 6.6], yaw: 0, stage: 4 },
    ],
    tilt: 56,
    turn: -45,
};

/** The same world grown along its front, 28 blocks wide and seen low from straight ahead: houses at the back, everyone facing the reader. */
export const WIDE: World = {
    ground: { width: 28, depth: 8, build: false },
    players: [
        player("lucas", [7.4, 4.8]),
        player("cam", [11.2, 3.6]),
        player("kat", [9.2, 6.4]),
        player("pxl", [16.2, 4.8]),
        player("ash", [20.4, 5.8]),
    ],
    props: [
        { model: house, at: [5.2, 1.8], yaw: 0, stage: 2 },
        { model: house, at: [21.8, 1.6], yaw: 0, stage: 2 },
        { model: () => palmTree(1), at: [1.6, 1.3], yaw: 0, stage: 3 },
        { model: () => palmTree(-1), at: [9.6, 2.4], yaw: 0, stage: 3 },
        { model: () => palmTree(1), at: [15.2, 1.2], yaw: 0, stage: 3 },
        { model: () => palmTree(-1), at: [26.4, 2.8], yaw: 0, stage: 3 },
        { model: statue, at: [12.4, 1.0], yaw: 0, stage: 3 },
        { model: statue, at: [3.4, 5.6], yaw: 0, stage: 3 },
        { model: statue, at: [24.6, 6.0], yaw: 0, stage: 3 },
        { model: rocket, at: [18.2, 2.2], yaw: 0, stage: 4 },
        { model: idolStatue, at: [13.6, 6.2], yaw: 0, stage: 4 },
    ],
    tilt: 66,
    turn: 0,
};

/** Ash alone, head and shoulders, seen nearly level: the Discord chat's picture. */
export const PORTRAIT: World = {
    players: [{ design: TWORPIANS.ash, pose: { eyes: SMUG, raise: [0, 0], roll: 0.08, hop: 0 }, at: [0, 0], yaw: 0 }],
    props: [],
    tilt: 82,
    turn: 0,
};
