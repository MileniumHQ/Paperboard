// The 0.4 seconds of the Congregation video (youtu.be/jpjl0PGjMF8) around its
// drop at 1:38, measured off the video frame by frame. Times are the video's,
// in seconds; places are in its 1280x720 frame, with the camera where it is at
// HANDOFF. The player in it is drawn by the logo.

/** the logo lands, the camera takes the video's path */
export const HANDOFF = 98.4;
/** the player jumps */
export const JUMP = 98.71;
/** the level's colors turn */
export const FLASH = 98.75;
/** the screen goes blank */
export const END = 98.8;

/** the video's frame height: one unit here is H / FRAME_HEIGHT pixels */
export const FRAME_HEIGHT = 720;
/** where the player sits across the frame */
export const PLAYER_X = 471;
/** the player's middle while it runs on the platform */
export const GROUND_Y = 677;
export const PLAYER_SIZE = 70;
/** how fast the camera is going down as the logo lands, in units a second */
export const HANDOFF_SPEED = 1190;
/** the camera runs right with the player */
const CAMERA_SPEED_X = 884;
/** the maze behind runs a little slower than the level */
export const MAZE_PARALLAX = 0.076;

// the camera's fall, every 1/60 s from HANDOFF, smoothed of the recording's
// frame pacing; it settles at the end
const CAMERA_Y = [
    0, 19.8, 39.4, 59.2, 77.1, 93.5, 108.3, 120.9, 131.9, 141.9, 150.9, 158.9, 165.8, 171.5, 176.9, 182.5, 187.8, 192.2, 195.5, 197.5, 198.2, 198.4, 198.4, 198.4, 198.4,
];

export function camera(t: number): { x: number; y: number } {
    const at = Math.max(0, (t - HANDOFF) * 60);
    const i = Math.min(Math.floor(at), CAMERA_Y.length - 2);
    const f = Math.min(at - i, 1);
    return { x: CAMERA_SPEED_X * (t - HANDOFF), y: CAMERA_Y[i] + (CAMERA_Y[i + 1] - CAMERA_Y[i]) * f };
}

/** how far the player is off the platform: none until it jumps */
export function jumpHeight(t: number): number {
    const since = t - JUMP;
    return since <= 0 ? 0 : 1600 * since - 2500 * since * since;
}

type Keys = readonly (readonly [time: number, value: number])[];

/** a value between keys, held at either end */
export function track(keys: Keys, t: number): number {
    if (t <= keys[0][0]) return keys[0][1];
    for (let i = 1; i < keys.length; i++) {
        const [t1, v1] = keys[i];
        if (t <= t1) {
            const [t0, v0] = keys[i - 1];
            return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
        }
    }
    return keys[keys.length - 1][1];
}

// the groups the level moves on the beat: how far each is below where it is
// drawn, and how much of it shows
export const MOVES = {
    // the block up right rises into place, then sinks
    upper: {
        y: [[98.4, 15], [98.417, 6], [98.433, -15], [98.45, -41], [98.467, -47], [98.483, -43], [98.5, -41], [98.55, -30], [98.6, -20], [98.65, -11], [98.7, 0], [98.75, 8], [98.8, 13]],
        shown: [[98.39, 0], [98.433, 1]],
    },
    // the slope comes up from below
    slope: {
        y: [[98.44, 160], [98.45, 153], [98.467, 140], [98.483, 103], [98.5, 78], [98.517, 66], [98.533, 51], [98.55, 37], [98.567, 26], [98.6, 10], [98.65, 0], [98.7, 0], [98.75, 10], [98.8, 15]],
        shown: [[98.44, 0], [98.5, 1]],
    },
    // the small block under it
    step: {
        y: [[98.54, 10], [98.567, 2], [98.6, 0], [98.7, 0], [98.75, 9], [98.8, 15]],
        shown: [[98.535, 0], [98.56, 1]],
    },
    // the block down right comes up last
    lower: {
        y: [[98.57, 120], [98.6, 70], [98.633, 42], [98.667, 30], [98.683, 19], [98.7, 0], [98.717, -17], [98.733, -25], [98.75, -28], [98.8, -30]],
        shown: [[98.57, 0], [98.6, 1]],
    },
    // the light in the block the player lands on drops out of it
    chip: {
        y: [[98.633, 0], [98.65, 20], [98.667, 41], [98.683, 63], [98.7, 80]],
        shown: [[98.683, 1], [98.72, 0]],
    },
} satisfies Record<string, { y: Keys; shown: Keys }>;

export type Point = readonly [x: number, y: number];

export interface Block {
    x: number;
    y: number;
    size: number;
}

// the platform the player lands on, and the block above it
export const PLATFORM: readonly Block[] = [
    { x: 333, y: 712, size: 135 },
    { x: 468, y: 712, size: 67 },
    { x: 535, y: 712, size: 67 },
    { x: 602, y: 712, size: 135 },
    { x: 550, y: 757, size: 135 },
    { x: 503, y: 744, size: 67 },
    { x: 660, y: 808, size: 67 },
    { x: 558, y: 837, size: 67 },
    { x: 535, y: 442, size: 135 },
];

// the glow behind the big blocks
export const PLATFORM_PLATES: readonly Block[] = [
    { x: 288, y: 667, size: 225 },
    { x: 557, y: 667, size: 225 },
    { x: 490, y: 397, size: 225 },
];

/** four short lines on a block */
export interface Lines {
    x: number;
    y: number;
    width: number;
}

export const PLATFORM_LINES: readonly Lines[] = [
    { x: 422, y: 722, width: 35 },
    { x: 692, y: 722, width: 35 },
    { x: 625, y: 537, width: 34 },
];

export const PLATFORM_CROSS: Point = [628, 736];
export const PLATFORM_CHIPS: readonly Point[] = [[548, 528]];
/** the chip that drops out (MOVES.chip) */
export const FALLING_CHIP: Point = [347, 726];

// wires: yellow ones out of the block above the platform, red ones under it
export const PLATFORM_WIRES: readonly (readonly Point[])[] = [
    [[594, 442], [594, 359], [660, 359], [660, 110]],
    [[602, 442], [602, 370], [669, 370], [669, 110]],
    [[611, 442], [611, 379], [677, 379], [677, 110]],
    [[594, 577], [594, 712]],
    [[602, 577], [602, 712]],
    [[611, 577], [611, 712]],
];
export const PLATFORM_RED_WIRES: readonly (readonly Point[])[] = [
    [[393, 847], [393, 1000]],
    [[402, 847], [402, 1000]],
    [[411, 847], [411, 1000]],
    [[656, 892], [656, 1000]],
    [[664, 892], [664, 1000]],
    [[673, 892], [673, 1000]],
];

export const UPPER = {
    plate: { x: 1096, y: 269, size: 225 },
    block: { x: 1141, y: 314, size: 135 },
    lines: { x: 1232, y: 409, width: 33 },
    chip: [1155, 399] as Point,
    wires: [
        [[1136, 191], [1136, 248], [1201, 248], [1201, 314]],
        [[1145.5, 191], [1145.5, 239], [1210, 239], [1210, 314]],
        [[1154.5, 191], [1154.5, 231], [1219.5, 231], [1219.5, 314]],
        [[1201, 449], [1201, 618]],
        [[1210, 449], [1210, 618]],
        [[1219.5, 449], [1219.5, 618]],
    ] as readonly (readonly Point[])[],
};

export const SLOPE = {
    corners: [[1141, 650], [1416, 516], [1416, 650]] as readonly Point[],
    lines: { x: 1366, y: 566, width: 34 },
};

export const STEP = {
    block: { x: 1254, y: 629, size: 67 },
    lines: { x: 1263, y: 656, width: 33 },
};

export const LOWER = {
    plate: { x: 1259, y: 569, size: 225 },
    blocks: [
        { x: 1304, y: 614, size: 135 },
        { x: 1289, y: 709, size: 67 },
    ] as readonly Block[],
    cross: [1342, 635] as Point,
    chip: [1390, 659] as Point,
    wires: [
        [[1316, 776], [1316, 841], [1252, 841], [1252, 907], [1052, 907]],
        [[1325, 776], [1325, 852], [1261, 852], [1261, 1000]],
        [[1334, 776], [1334, 861], [1270, 861], [1270, 1000]],
    ] as readonly (readonly Point[])[],
};

/** arrows pointing on, each with the two dots that lead into it */
export const ARROWS: readonly { tip: Point; dots: readonly (readonly [x: number, y: number, size: number])[] }[] = [
    { tip: [940, 570], dots: [[917, 537, 9], [929, 558, 7]] },
    { tip: [1500, 445], dots: [[1517, 399, 9], [1514, 423, 7]] },
];

/** the speed portal's two chevrons, by their left edge */
export const CHEVRONS: readonly number[] = [380, 421];
export const CHEVRON_TOP = 549;

// the green specks floating about
export const SPECKS: readonly Point[] = [
    [387, 540], [411, 547], [498, 671], [1215, 218], [1462, 234], [1084, 355], [1333, 338], [1203, 476], [1397, 498],
    [1404, 569], [1153, 606], [1008, 712], [1478, 744], [1426, 779], [1424, 816], [1517, 843], [1177, 855], [1209, 899],
    [1255, 10], [1270, 170], [1475, 214], [1409, 286], [1181, 358], [1298, 322], [1228, 330],
];

// the maze behind, which parallaxes (MAZE_PARALLAX)
export const MAZE: readonly (readonly Point[])[] = [
    [[737, 660], [737, 582], [828, 582], [828, 500], [868, 500], [868, 460], [846, 460], [846, 364], [760, 364], [760, 237], [853, 237], [853, 204], [760, 204], [760, 72], [845, 72], [845, -13], [972, -13], [972, 92], [1057, 92], [1057, 168], [1170, 168], [1170, 235]],
    [[886, 116], [931, 116], [931, 156], [886, 156], [886, 116]],
    [[888, 284], [980, 284], [980, 220], [1042, 220], [1042, 262], [1018, 262], [1018, 360], [976, 360], [976, 330], [888, 330], [888, 284]],
    [[1080, 390], [1055, 390], [1055, 490], [996, 490], [996, 524], [1050, 524], [1050, 588], [1075, 588], [1075, 498], [1170, 498]],
    [[865, 630], [917, 630], [917, 652], [976, 652], [976, 695], [926, 695], [926, 803], [886, 803], [886, 758], [780, 758], [780, 712], [865, 712], [865, 630]],
    [[1195, 628], [1103, 628], [1103, 668]],
    [[1105, 703], [1105, 712], [1053, 712], [1053, 736], [1162, 736], [1162, 840], [1245, 840]],
    [[1540, 243], [1499, 243], [1499, 330], [1393, 330], [1393, 460], [1480, 460], [1480, 547], [1540, 547]],
    [[1540, 373], [1522, 373], [1522, 420], [1540, 420]],
    [[1540, 768], [1504, 768], [1504, 895], [1540, 895]],
    [[768, 885], [860, 885], [860, 910]],
];

/** the bits the player kicks up as it runs, by the frame they come off */
export function dust(frame: number): { x: number; y: number; size: number; rise: number } {
    // the same scatter every run
    const r = (n: number) => {
        const v = Math.sin(frame * 12.9898 + n * 78.233) * 43758.5453;
        return v - Math.floor(v);
    };
    return { x: -30 - r(1) * 14, y: 22 + r(2) * 12, size: 6 + r(3) * 5, rise: 60 + r(4) * 140 };
}
