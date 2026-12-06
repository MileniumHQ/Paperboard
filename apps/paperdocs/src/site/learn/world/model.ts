// The worlds' shapes as flat polygons, for the WebGL renderer (renderer.ts).
// Figures and props are built in a model space: x right, y up, z toward the
// front, in model units. mesh.ts carries each piece onto the platform; every
// face is drawn from both sides.

export type Vec = [number, number, number];

/** One flat polygon, its corners wound so `normal` looks out of the shape. */
export interface Poly {
    points: Vec[];
    normal: Vec;
    color: string;
    /** a rectangle of cubes' sides, this many model units each: each cube's edge is drawn darker */
    cube?: number;
}

export const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const mul = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: Vec): Vec => mul(a, 1 / Math.hypot(...a));

/** A planar polygon, wound to look away from `inside`. */
export function face(points: Vec[], inside: Vec, color: string): Poly {
    const centre = mul(points.reduce(add), 1 / points.length);
    let normal = norm(cross(sub(points[1], points[0]), sub(points[2], points[0])));
    let pts = points;
    if (dot(normal, sub(centre, inside)) < 0) {
        pts = [points[0], ...points.slice(1).reverse()];
        normal = mul(normal, -1);
    }
    return { points: pts, normal, color };
}

export const ring = (n: number, radius: number, y: number, start = 0, span = Math.PI * 2, closed = true): Vec[] =>
    Array.from({ length: closed ? n : n + 1 }, (_, k) => {
        const a = start + (span * k) / n;
        return [radius * Math.sin(a), y, radius * Math.cos(a)];
    });

/** One cube of a voxel model: where it sits on its grid (y up) and its colour. */
export type Voxel = [x: number, y: number, z: number, color: string];

// a cube's sides that can show (its bottom sits on something): which way each
// looks, the two axes it spans, and its corners as offsets from the cube's
const SIDES: { toward: Vec; across: [number, number]; corners: Vec[] }[] = [
    { toward: [0, 1, 0], across: [0, 2], corners: [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]] },
    { toward: [0, 0, 1], across: [0, 1], corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
    { toward: [0, 0, -1], across: [0, 1], corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] },
    { toward: [1, 0, 0], across: [2, 1], corners: [[1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0]] },
    { toward: [-1, 0, 0], across: [2, 1], corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
];

/**
 * A model built of cubes `size` model units across, centred on x and z over
 * its origin. The sides no other cube covers are drawn, and neighbouring ones
 * of a colour in one plane are drawn together as one rectangle.
 */
export function voxels(cubes: Voxel[], size: number): Poly[] {
    const key = (p: Vec) => p.join(",");
    const taken = new Set(cubes.map(([x, y, z]) => key([x, y, z])));
    const xs = cubes.map((cube) => cube[0]);
    const zs = cubes.map((cube) => cube[2]);
    const offset: Vec = [-(Math.min(...xs) + Math.max(...xs) + 1) / 2, 0, -(Math.min(...zs) + Math.max(...zs) + 1) / 2];
    const polys: Poly[] = [];
    for (const { toward, across, corners } of SIDES) {
        const [u, v] = across;
        // the showing sides, by the cube they belong to
        const showing = new Map<string, { cube: Vec; color: string }>();
        for (const [x, y, z, color] of cubes) {
            const cube: Vec = [x, y, z];
            if (!taken.has(key(add(cube, toward)))) showing.set(key(cube), { cube, color });
        }
        const step = (cube: Vec, axis: number, by: number): Vec => cube.map((c, i) => (i === axis ? c + by : c)) as Vec;
        const same = (cube: Vec, color: string) => showing.get(key(cube))?.color === color;
        for (const { cube, color } of showing.values()) {
            if (!showing.has(key(cube))) continue;
            // grow along u while the colour holds, then along v while every row of it does
            let width = 1;
            while (same(step(cube, u, width), color)) width++;
            let height = 1;
            while (Array.from({ length: width }, (_, k) => step(step(cube, u, k), v, height)).every((next) => same(next, color))) height++;
            for (let a = 0; a < width; a++) for (let b = 0; b < height; b++) showing.delete(key(step(step(cube, u, a), v, b)));
            const points = corners.map((corner) => {
                const stretched = corner.map((c, i) => (i === u ? c * width : i === v ? c * height : c)) as Vec;
                return mul(add(add(cube, stretched), offset), size);
            });
            const inside = mul(add(add(cube, [0.5, 0.5, 0.5]), offset), size);
            polys.push({ ...face(points, inside, color), cube: size });
        }
    }
    return polys;
}
