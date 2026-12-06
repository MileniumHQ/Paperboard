// A world (worlds.ts) as the triangles renderer.ts draws, in the ground's
// space: x along its width and y toward its front edge, in blocks, z up from
// its foot. Everything is built once; what moves (the build, the pops, the
// turn) the renderer applies per frame.

import { add, dot, mul, norm, sub, type Poly, type Vec } from "./model";
import { buildFigure, type EyeShape } from "./tworpian";
import type { Stage, World } from "./worlds";

/** Floats per vertex, in this order: */
export const STRIDE = 15;
// position (3), the point it scales about (3), a turn-free offset in the
// view's plane, x right and y up (2), colour (3), uv (2), material (1), and
// a material's extra number (1)

/** How a vertex is painted (shaders.ts). */
export const MATERIAL = {
    flat: 0,
    /** a rectangle of cubes' sides, each cube's edge darker; uv counts cubes, aux is a cube's size in blocks */
    cubes: 1,
    grassTop: 2,
    dirtSide: 3,
    grassSide: 4,
    shadow: 5,
    /** a head's disc: the atlas's round cell, shaded with the colour */
    head: 6,
    /** an atlas picture (eyes, the bow) */
    picture: 7,
} as const;

/** A model unit, in blocks. */
export const UNIT = 0.34;
/** The ground is two blocks deep; pieces stand on its top. */
export const TOP = 2;
const LIGHT = norm([-0.35, 0.55, 1]);
const SHADOW: Vec = [20 / 255, 40 / 255, 10 / 255];

/** Something that pops in on its stage, or a block of the build. Owner 0 never moves. */
export type Owner = { kind: "still" } | { kind: "block"; delay: number } | { kind: "pop"; stage: Stage; delay: number };

/** An atlas cell's picture (renderer.ts paints them). */
export type Picture = { kind: "disc" } | { kind: "bow" } | { kind: "eye"; shape: EyeShape; side: -1 | 1 };
/** The atlas is a 4 × 4 grid of cells this many pixels across, each picture this far inside its cell. */
export const ATLAS_CELLS = 4;
export const CELL_PX = 128;
export const CELL_PAD = 6;

/** A cell's picture in the atlas's uv: its corner and size. */
export function cellRect(cell: number): [u: number, v: number, size: number] {
    const atlas = CELL_PX * ATLAS_CELLS;
    return [((cell % ATLAS_CELLS) * CELL_PX + CELL_PAD) / atlas, (Math.floor(cell / ATLAS_CELLS) * CELL_PX + CELL_PAD) / atlas, (CELL_PX - 2 * CELL_PAD) / atlas];
}

export interface Mesh {
    vertices: Float32Array;
    /** which owner moves each vertex */
    owners: Uint16Array;
    ownerList: Owner[];
    /** opaque triangles, then the players' shadows */
    solid: { first: number; count: number };
    shadow: { first: number; count: number };
    /** each player's head, eyes and bow, drawn back to front around `head` */
    figures: { first: number; count: number; head: Vec }[];
    pictures: Picture[];
}

const hex = (color: string): Vec => {
    const value = Number.parseInt(color.slice(1), 16);
    return [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
};
const mix = (a: Vec, b: Vec, k: number): Vec => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

/** A face's colour under the light, by its normal in the ground's space. */
function shade(color: string, normal: Vec): Vec {
    const dark = Math.round((1 - dot(normal, LIGHT)) * 26);
    return dark > 0 ? mix(hex(color), [0, 0, 0], dark / 100) : mix(hex(color), [1, 1, 1], Math.round(-dark * 0.6) / 100);
}

class Builder {
    data: number[] = [];
    owners: number[] = [];
    ownerList: Owner[] = [{ kind: "still" }];
    owner = 0;
    origin: Vec = [0, 0, 0];

    get count() {
        return this.data.length / STRIDE;
    }

    vertex(at: Vec, color: Vec, uv: [number, number], material: number, aux = 0, offset: [number, number] = [0, 0]) {
        this.data.push(...at, ...this.origin, ...offset, ...color, ...uv, material, aux);
        this.owners.push(this.owner);
    }

    /** A convex polygon as a fan of triangles. */
    polygon(points: Vec[], color: Vec, uvs: [number, number][], material: number, aux = 0) {
        for (let k = 1; k + 1 < points.length; k++) {
            for (const i of [0, k, k + 1]) this.vertex(points[i], color, uvs[i] ?? [0, 0], material, aux);
        }
    }

    /** A quad facing the view, centred on `at`, `size` blocks across, over an atlas cell. */
    billboard(at: Vec, size: [number, number], color: Vec, cell: number, material: number) {
        const [w, h] = [size[0] / 2, size[1] / 2];
        const [u, v, s] = cellRect(cell);
        // corners: offset (x right, y up) and uv (v down)
        const corners: [[number, number], [number, number]][] = [
            [[-w, h], [u, v]],
            [[-w, -h], [u, v + s]],
            [[w, -h], [u + s, v + s]],
            [[w, h], [u + s, v]],
        ];
        for (const i of [0, 1, 2, 0, 2, 3]) this.vertex(at, color, corners[i][1], material, 0, corners[i][0]);
    }
}

/** Builds a world's triangles. */
export function buildMesh(world: World): Mesh {
    const b = new Builder();
    const pictures: Picture[] = [{ kind: "disc" }];
    const cell = (picture: Picture) => {
        const key = JSON.stringify(picture);
        let index = pictures.findIndex((known) => JSON.stringify(known) === key);
        if (index < 0) index = pictures.push(picture) - 1;
        if (index >= ATLAS_CELLS * ATLAS_CELLS) throw new Error("paperdocs: a world needs more pictures than its atlas holds");
        return index;
    };

    if (world.ground) blocks(b, world.ground);

    // where a piece's model point lands on the ground
    const place = (at: [number, number], yaw: number) => {
        const [c, s] = [Math.cos((yaw * Math.PI) / 180), Math.sin((yaw * Math.PI) / 180)];
        return {
            point: (p: Vec): Vec => [at[0] + (p[0] * c - p[2] * s) * UNIT, at[1] + (p[0] * s + p[2] * c) * UNIT, TOP + p[1] * UNIT],
            normal: (n: Vec): Vec => [n[0] * c - n[2] * s, n[0] * s + n[2] * c, n[1]],
        };
    };
    const polys = (list: Poly[], to: ReturnType<typeof place>) => {
        for (const poly of list) {
            const points = poly.points.map(to.point);
            const color = shade(poly.color, to.normal(poly.normal));
            if (poly.cube === undefined) {
                b.polygon(points, color, [], MATERIAL.flat);
                continue;
            }
            // a rectangle: uv in cubes from its first corner
            const across = Math.hypot(...sub(poly.points[1], poly.points[0])) / poly.cube;
            const down = Math.hypot(...sub(poly.points[3], poly.points[0])) / poly.cube;
            b.polygon(points, color, [[0, 0], [across, 0], [across, down], [0, down]], MATERIAL.cubes, poly.cube * UNIT);
        }
    };
    const pop = (stage: Stage, delay: number) => {
        b.owner = b.ownerList.push(world.ground?.build ? { kind: "pop", stage, delay } : { kind: "still" }) - 1;
    };

    // the props, each a moment after the last of its stage; the players' stage brings them first
    const order = new Map<Stage, number>([[2, world.players.length]]);
    for (const prop of world.props) {
        const index = order.get(prop.stage) ?? 0;
        order.set(prop.stage, index + 1);
        pop(prop.stage, index * 140);
        b.origin = [prop.at[0], prop.at[1], TOP];
        polys(prop.model(), place(prop.at, prop.yaw));
    }

    const figures: Mesh["figures"] = [];
    const shadows: { at: [number, number]; owner: number }[] = [];
    const heads: { owner: number; build: () => Vec }[] = [];
    world.players.forEach((player, index) => {
        pop(2, index * 140);
        b.origin = [player.at[0], player.at[1], TOP];
        shadows.push({ at: player.at, owner: b.owner });
        const figure = buildFigure(player.design, player.pose);
        const to = place(player.at, player.yaw);
        polys(figure.polys, to);
        heads.push({
            owner: b.owner,
            build: () => {
                // the head's roll turns its eyes and bow about its centre
                const { y, radius, roll, color } = figure.head;
                const rolled = (p: Vec): Vec => {
                    const q = sub(p, [0, y, 0]);
                    return add([q[0] * Math.cos(roll) + q[1] * Math.sin(roll), -q[0] * Math.sin(roll) + q[1] * Math.cos(roll), q[2]], [0, y, 0]);
                };
                const centre = to.point([0, y, 0]);
                b.billboard(centre, [2 * radius * UNIT, 2 * radius * UNIT], hex(color), 0, MATERIAL.head);
                for (const eye of figure.eyes) {
                    const { azimuth: az, elevation: el } = eye;
                    const out: Vec = [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
                    const right: Vec = [Math.cos(az), 0, -Math.sin(az)];
                    const up: Vec = [-Math.sin(el) * Math.sin(az), Math.cos(el), -Math.sin(el) * Math.cos(az)];
                    const half = EYE_EXTENT * eye.size;
                    const at = add([0, y, 0], mul(out, radius + 0.006));
                    const corner = (x: number, z: number) => to.point(rolled(add(at, add(mul(right, x * half), mul(up, z * half)))));
                    const c = cell({ kind: "eye", shape: player.pose.eyes, side: eye.side });
                    const [u, v, s] = cellRect(c);
                    // every eye wound alike, so the renderer culls those on the head's far side
                    b.polygon(
                        [corner(-1, 1), corner(-1, -1), corner(1, -1), corner(1, 1)],
                        [0, 0, 0],
                        [[u, v], [u, v + s], [u + s, v + s], [u + s, v]],
                        MATERIAL.picture,
                    );
                }
                if (figure.bow) {
                    // the bow's cell is square, the bow across its middle
                    const size = 2 * figure.bow.size * UNIT;
                    b.billboard(to.point(rolled(figure.bow.at)), [size, size], [0, 0, 0], cell({ kind: "bow" }), MATERIAL.picture);
                }
                return centre;
            },
        });
    });
    const solid = { first: 0, count: b.count };

    // the shadows, a block across under each player
    const shadowFirst = b.count;
    for (const { at, owner } of shadows) {
        b.owner = owner;
        b.origin = [at[0], at[1], TOP];
        const z = TOP + 0.01;
        const corners: Vec[] = [[at[0] - 0.5, at[1] - 0.5, z], [at[0] + 0.5, at[1] - 0.5, z], [at[0] + 0.5, at[1] + 0.5, z], [at[0] - 0.5, at[1] + 0.5, z]];
        b.polygon(corners, SHADOW, [[-1, -1], [1, -1], [1, 1], [-1, 1]], MATERIAL.shadow);
    }
    const shadow = { first: shadowFirst, count: b.count - shadowFirst };

    for (const head of heads) {
        b.owner = head.owner;
        const first = b.count;
        const centre = head.build();
        figures.push({ first, count: b.count - first, head: centre });
    }

    return {
        vertices: new Float32Array(b.data),
        owners: new Uint16Array(b.owners),
        ownerList: b.ownerList,
        solid,
        shadow,
        figures,
        pictures,
    };
}

/** An eye's patch reaches this many eye sizes from its centre, as the 3D model's. */
export const EYE_EXTENT = 2.6;

// Each block draws the three sides a reader can see: its top, its front
// (toward +y) and its left side (toward -x). A building world draws all of
// them, since the build shows each block on its own; a still one only those
// that show: the grass on top, and its front edge.
function blocks(b: Builder, ground: NonNullable<World["ground"]>) {
    const { width, depth, build } = ground;
    // back (x width-1, y 0) to front (x 0, y depth-1), one diagonal at a time
    const columns = Array.from({ length: width * depth }, (_, index) => ({ x: index % width, y: Math.floor(index / width) })).sort(
        (a, c) => a.y - a.x - (c.y - c.x) || c.x - a.x,
    );
    columns.forEach(({ x, y }, order) => {
        for (let z = 0; z < TOP; z++) {
            const grass = z === TOP - 1;
            const top = build || grass;
            const front = build || y === depth - 1;
            const side = build;
            if (!top && !front && !side) continue;
            if (build) b.owner = b.ownerList.push({ kind: "block", delay: order * 11 + z * 220 }) - 1;
            else b.owner = 0;
            b.origin = [x + 0.5, y + 0.5, z + 0.5];
            // colour carries the face's darkening and the build's grey
            if (top) {
                b.polygon(
                    [[x, y, z + 1], [x + 1, y, z + 1], [x + 1, y + 1, z + 1], [x, y + 1, z + 1]],
                    [0, 0xe4 / 255, 0],
                    [[0, 0], [1, 0], [1, 1], [0, 1]],
                    grass ? MATERIAL.grassTop : MATERIAL.dirtSide,
                );
            }
            const sideMaterial = grass ? MATERIAL.grassSide : MATERIAL.dirtSide;
            if (front) {
                b.polygon(
                    [[x, y + 1, z + 1], [x, y + 1, z], [x + 1, y + 1, z], [x + 1, y + 1, z + 1]],
                    [0.14, 0xcd / 255, 0],
                    [[0, 0], [0, 1], [1, 1], [1, 0]],
                    sideMaterial,
                );
            }
            if (side) {
                b.polygon(
                    [[x, y, z + 1], [x, y, z], [x, y + 1, z], [x, y + 1, z + 1]],
                    [0.28, 0xb4 / 255, 0],
                    [[0, 0], [0, 1], [1, 1], [1, 0]],
                    sideMaterial,
                );
            }
        }
    });
    b.owner = 0;
}
