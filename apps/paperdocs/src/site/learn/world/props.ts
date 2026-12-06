// The worlds' scenery, built of cubes (model.ts voxels) a quarter of a
// platform block across, centred over the piece's origin and facing +z at no
// yaw: palm trees, stone statues, a small house, a rocket and a little
// teal-haired idol.

import { voxels, type Poly, type Voxel } from "./model";

// one green for every frond, so their sides draw together; the light shades them
const LEAF = "#4fb236";
// a quarter of a platform block (mesh.ts: a model unit, UNIT, is 0.34 of a block)
const CUBE = 1 / 0.34 / 4;

/** Cubes by position, a later one replacing an earlier one in its place. */
function model(...groups: Voxel[][]): Voxel[] {
    const cubes = new Map<string, Voxel>();
    for (const cube of groups.flat()) cubes.set(`${cube[0]},${cube[1]},${cube[2]}`, cube);
    return [...cubes.values()];
}

/** Every cube of a box, inclusive of both corners. */
function fill(x: [number, number], y: [number, number], z: [number, number], color: (x: number, y: number, z: number) => string): Voxel[] {
    const cubes: Voxel[] = [];
    for (let i = x[0]; i <= x[1]; i++) for (let j = y[0]; j <= y[1]; j++) for (let k = z[0]; k <= z[1]; k++) cubes.push([i, j, k, color(i, j, k)]);
    return cubes;
}

/** A palm: a banded trunk that steps over as it rises (`lean` one way or the other), under drooping fronds. */
export function palmTree(lean: 1 | -1 = 1): Poly[] {
    const shift = (y: number) => (y < 4 ? 0 : y < 7 ? lean : 2 * lean);
    const trunk = Array.from({ length: 9 }, (_, y): Voxel => [shift(y), y, 0, y % 2 ? "#b9773b" : "#94592a"]);
    const top = 2 * lean;
    const fronds: Voxel[] = [[top, 9, 0, LEAF], [top, 10, 0, LEAF]];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        fronds.push(
            [top + dx, 9, dz, LEAF],
            [top + 2 * dx, 9, 2 * dz, LEAF],
            [top + 3 * dx, 8, 3 * dz, LEAF],
            [top + 4 * dx, 7, 4 * dz, LEAF],
        );
    }
    for (const [dx, dz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        fronds.push([top + dx, 9, dz, LEAF], [top + 2 * dx, 8, 2 * dz, LEAF]);
    }
    const coconuts: Voxel[] = [[top + 1, 8, 0, "#6b4423"], [top, 8, 1, "#6b4423"]];
    return voxels(model(trunk, coconuts, fronds), CUBE);
}

/** A stone guardian on a plinth: a broad head with dark eyes and a nose, over a squat body with moss at its foot. */
export function statue(): Poly[] {
    return voxels(
        model(
            fill([-1, 1], [0, 0], [-1, 1], () => "#8f969c"),
            fill([-1, 1], [1, 2], [0, 0], (_, y) => (y === 1 ? "#7fa860" : "#b3b8bd")),
            fill([-1, 1], [3, 5], [-1, 1], (_, y) => (y === 5 ? "#a7adb3" : "#c4c9ce")),
            [
                [-1, 4, 1, "#3a3f45"],
                [1, 4, 1, "#3a3f45"],
                [0, 3, 2, "#a7adb3"],
            ],
        ),
        CUBE,
    );
}

/** A small house: cream walls on a wooden sill, a door and windows, a stepped red roof and a chimney. */
export function house(): Poly[] {
    const roof = (y: number, z: [number, number]) => fill([-1, 8], [y, y], z, () => "#cf4b3f");
    return voxels(
        model(
            fill([0, 7], [0, 4], [0, 5], (_, y) => (y === 0 ? "#a8743f" : "#f1e3c4")),
            // the door, and windows on the front and both ends
            fill([3, 4], [0, 2], [5, 5], () => "#7a4a26"),
            fill([1, 1], [2, 3], [5, 5], () => "#9fd4ef"),
            fill([6, 6], [2, 3], [5, 5], () => "#9fd4ef"),
            fill([0, 0], [2, 3], [2, 3], () => "#9fd4ef"),
            fill([7, 7], [2, 3], [2, 3], () => "#9fd4ef"),
            roof(5, [-1, 6]),
            roof(6, [0, 5]),
            roof(7, [1, 4]),
            roof(8, [2, 3]),
            fill([6, 6], [8, 9], [1, 1], () => "#a65a3d"),
        ),
        CUBE,
    );
}

/** A rocket on its fins: a white body with a red band and a porthole, under a red nose. */
export function rocket(): Poly[] {
    const body = (x: number, z: number) => Math.abs(x) + Math.abs(z) < 3;
    return voxels(
        model(
            fill([-1, 1], [0, 0], [-1, 1], () => "#4b4f57"),
            fill([-2, 2], [1, 9], [-2, 2], () => "#f2f2f2").filter(([x, , z]) => body(x, z)),
            fill([-2, 2], [5, 5], [-2, 2], () => "#d8433a").filter(([x, , z]) => body(x, z)),
            fill([-1, 1], [10, 11], [-1, 1], () => "#d8433a").filter(([x, y, z]) => y === 10 || Math.abs(x) + Math.abs(z) < 2),
            [[0, 12, 0, "#d8433a"]],
            // the porthole, on the front
            [[0, 7, 2, "#7cc7ef"]],
            // four fins out from its foot to the ground
            [[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([dx, dz]): Voxel[] => [
                [2 * dx, 0, 2 * dz, "#d8433a"],
                [3 * dx, 0, 3 * dz, "#d8433a"],
                [3 * dx, 1, 3 * dz, "#d8433a"],
                [3 * dx, 2, 3 * dz, "#d8433a"],
            ]),
        ),
        CUBE,
    );
}

/** A tiny idol on a plinth, in cubes half the scenery's: long teal twin tails, a grey top and a teal tie. */
export function idolStatue(): Poly[] {
    const HAIR = "#39c5bb";
    return voxels(
        model(
            fill([-2, 2], [0, 0], [-1, 1], () => "#8f969c"),
            [[-1, 1, 0, "#26282c"], [1, 1, 0, "#26282c"]],
            fill([-1, 1], [2, 3], [0, 0], () => "#cfd6d9"),
            [[0, 3, 1, HAIR]],
            fill([-1, 1], [4, 6], [-1, 1], () => "#f6dcc8"),
            fill([-1, 1], [4, 6], [-1, -1], () => HAIR),
            fill([-1, 1], [7, 7], [-1, 1], () => HAIR),
            fill([-1, 1], [6, 6], [1, 1], () => HAIR),
            [[-1, 5, 1, "#1f6f6a"], [1, 5, 1, "#1f6f6a"]],
            // the twin tails, from the sides of the head down to the plinth
            fill([-2, -2], [1, 7], [-1, -1], () => HAIR),
            fill([2, 2], [1, 7], [-1, -1], () => HAIR),
        ),
        CUBE / 2,
    );
}
