// A Tworpian as flat polygons, built from the numbers of Pxl's 3D Tworpian
// models. Nothing here is redrawn by eye: the body is the n-sided bipyramid
// at the waist radius, the arms are the rig's three-sided tapers at their
// rest splay, the head floats its gap above the tip, and the eyes sit where
// the eye patches do.
//
// Model space is the 3D model's (model.ts); a figure's origin is the ground
// under it. The head is a sphere, which the renderer draws as a shaded disc
// facing the reader, with the eyes on its surface where the model's sit.

import { add, face, mul, norm, ring, type Poly, type Vec } from "./model";

const DEFAULT = {
    radius: 0.95,
    up: 2.6,
    down: 1.25,
    head: 0.92,
    gap: 0.12,
    eyes: { size: 0.14, spacing: 0.36, height: 0.02 },
    arms: { length: 1.65, width: 0.42, depth: 0.16, shoulderAt: 0.75 },
    // hover.height / scale: makeDesign puts the tip 0.6 units off the ground
    hover: 0.6,
};

export interface Design {
    body: string;
    head: string;
    up?: number;
    down?: number;
    sides?: number;
    headRadius?: number;
    eyes?: { size?: number; spacing?: number };
    hat?: "captain";
    bow?: boolean;
}

/** An eye shape, in the 3D model's eye parameters. */
export interface EyeShape {
    open?: number;
    wide?: number;
    size?: number;
    upperLid?: number;
    upperTilt?: number;
    lowerLid?: number;
    lowerTilt?: number;
    gazeX?: number;
    gazeY?: number;
}

export interface Pose {
    eyes: EyeShape;
    /** each arm's raise from rest, radians, outward and up: [left, right] */
    raise: [number, number];
    /** head roll, radians (+ toward the figure's left) */
    roll: number;
    /** height off its rest, model units */
    hop: number;
}

export interface Figure {
    polys: Poly[];
    /** the head's centre and radius, and where its eyes and bow sit */
    head: { y: number; radius: number; color: string; roll: number };
    eyes: { side: -1 | 1; azimuth: number; elevation: number; size: number }[];
    bow?: { at: Vec; size: number };
    /** the tip's height off the ground, for the shadow */
    hover: number;
}

/** Everything a figure draws, for a design in a pose. */
export function buildFigure(design: Design, pose: Pose): Figure {
    const sides = design.sides ?? 5;
    // every Tworpian shares the waist's radius (makeDesign); only heights vary
    const R = DEFAULT.radius;
    const up = design.up ?? DEFAULT.up;
    const down = Math.min(design.down ?? DEFAULT.down, up * 0.9);
    const r = design.headRadius ?? DEFAULT.head;
    const waist = DEFAULT.hover + down + pose.hop;
    const polys: Poly[] = [];

    // the body: a bipyramid, a vertex of its waist toward the face (LatheGeometry starts at +z)
    const waistRing = ring(sides, R, waist);
    const top: Vec = [0, waist + up, 0];
    const bottom: Vec = [0, waist - down, 0];
    const centre: Vec = [0, waist, 0];
    for (let k = 0; k < sides; k++) {
        const a = waistRing[k];
        const b = waistRing[(k + 1) % sides];
        polys.push(face([a, b, top], centre, design.body));
        polys.push(face([a, b, bottom], centre, design.body));
    }

    // the arms: three-sided tapers, an edge to their own side, flattened by the rig's depth scale
    const { length, width, depth, shoulderAt } = DEFAULT.arms;
    const rTop = width * 0.42;
    const depthScale = Math.min(1, depth / (1.5 * rTop));
    const shoulderY = shoulderAt * up;
    const shoulderX = R * (1 - shoulderY / up) + 0.06;
    const splay = Math.atan(R / up) + 0.12;
    for (const [index, side] of [[0, -1], [1, 1]] as const) {
        const turn = side * (splay + pose.raise[index]);
        const place = (p: Vec): Vec => {
            const x = p[0] * Math.cos(turn) - p[1] * Math.sin(turn);
            const y = p[0] * Math.sin(turn) + p[1] * Math.cos(turn);
            return [x + side * shoulderX, y + waist + shoulderY, p[2]];
        };
        const section = [
            place([side * rTop * depthScale, 0, 0]),
            place([-side * 0.5 * rTop * depthScale, 0, -0.866 * rTop]),
            place([-side * 0.5 * rTop * depthScale, 0, 0.866 * rTop]),
        ];
        const tip = place([0, -length, 0]);
        const inside = mul(add(add(add(section[0], section[1]), section[2]), tip), 0.25);
        for (let k = 0; k < 3; k++) polys.push(face([section[k], section[(k + 1) % 3], tip], inside, design.body));
        polys.push(face(section, inside, design.body));
    }

    // the head floats its gap above the tip
    const headY = waist + up + DEFAULT.gap + r;
    const size = design.eyes?.size ?? DEFAULT.eyes.size;
    const spacing = design.eyes?.spacing ?? DEFAULT.eyes.spacing;
    const eyes = ([-1, 1] as const).map((side) => {
        const dir = norm([side * spacing, DEFAULT.eyes.height, 1]);
        return { side, azimuth: Math.atan2(dir[0], dir[2]), elevation: Math.asin(dir[1]), size };
    });

    if (design.hat === "captain") polys.push(...captainHat(r, headY));

    return {
        polys,
        head: { y: headY, radius: r, color: design.head, roll: pose.roll },
        eyes,
        bow: design.bow ? { at: add([0, headY, 0], mul(norm([0.5, 0.8, 0.33]), r * 1.06)), size: 0.56 * r } : undefined,
        hover: waist - down,
    };
}

// Kat's cap, from her 3D model, in units of the head's
// radius: a navy band low on the crown, a white crown flaring over it under a
// shallow top, and a black peak over the brow; a gold badge on the front.
function captainHat(r: number, headY: number): Poly[] {
    const at = (y: number) => headY + y * r;
    const n = 16;
    const polys: Poly[] = [];
    const centre: Vec = [0, headY + 0.8 * r, 0];
    const band = [ring(n, 0.76 * r, at(0.79 - 0.085)), ring(n, 0.76 * r, at(0.79 + 0.085))];
    const crown = [ring(n, 0.75 * r, at(0.97 - 0.1)), ring(n, 0.92 * r, at(0.97 + 0.1))];
    for (let k = 0; k < n; k++) {
        const j = (k + 1) % n;
        polys.push(face([band[0][k], band[0][j], band[1][j], band[1][k]], centre, "#27324d"));
        polys.push(face([crown[0][k], crown[0][j], crown[1][j], crown[1][k]], centre, "#f3f1ea"));
    }
    polys.push(face(ring(n, 0.92 * r, at(1.07)), [0, at(0.9), 0], "#f3f1ea"));
    // the peak: the front half of a shallow cone, from under the band out over the brow
    const m = 8;
    const peak = [ring(m, 0.755 * r, at(0.64 + 0.065), -Math.PI / 2, Math.PI, false), ring(m, 1.02 * r, at(0.64 - 0.065), -Math.PI / 2, Math.PI, false)];
    for (let k = 0; k < m; k++) polys.push(face([peak[0][k], peak[0][k + 1], peak[1][k + 1], peak[1][k]], centre, "#121318"));
    polys.push(face(ring(8, 0.11 * r, 0).map((p) => [p[0], at(0.79) + p[2], 0.775 * r] as Vec), [0, at(0.79), 0], "#e0b04a"));
    return polys;
}
