// What cities.ts and the script that builds its file agree on: how the world
// is cut into squares to look through, and how far a city reaches.

/** A square of the grid is this many degrees each way. */
export const CELL = 0.5;
export const COLUMNS = 360 / CELL;
export const ROWS = 180 / CELL;
/** Coordinates are kept as whole numbers, this many to a degree: about 10 m. */
export const SCALE = 1e4;
/** A city reaches this many kilometres for each square root of its people: 2 million reach 8 km. */
export const REACH = 0.006;
export const DEGREE_KM = 111.2;

export const rowOf = (latitude: number) => Math.min(ROWS - 1, Math.floor((latitude + 90) / CELL));
export const columnOf = (longitude: number) => Math.floor((longitude + 180) / CELL) % COLUMNS;
export const cellOf = (latitude: number, longitude: number) => rowOf(latitude) * COLUMNS + columnOf(longitude);

/** The way between two points near each other, in kilometres; the short way round the 180th line. */
export function distanceKm(latitude: number, longitude: number, toLatitude: number, toLongitude: number): number {
    const across = ((((toLongitude - longitude) % 360) + 540) % 360) - 180;
    return Math.hypot(toLatitude - latitude, across * Math.cos((latitude * Math.PI) / 180)) * DEGREE_KM;
}
