// The city a photo was taken in or near, found on this computer alone:
// GeoNames' cities of 1000 people and more (CC BY 4.0, cities.LICENSE), with
// their names and regions in English, Spanish and French. The file they're in
// is built by scripts/update-cities.ts and read the first time it's asked for.
import fs from "node:fs";
import path from "node:path";
import { brotliDecompressSync } from "node:zlib";
import cityFile from "./cities.bin" with { type: "file" };
import { CELL, COLUMNS, cellOf, columnOf, DEGREE_KM, REACH, rowOf, ROWS, SCALE } from "./cityGrid";

export type CityLanguage = "en" | "es" | "fr";

export interface City {
    id: number;
    name: string;
    /** the state, province or the like; empty where there's none */
    region: string;
    /** its two-letter code */
    country: string;
    /** its other spellings worth searching for */
    also: string[];
}

/** A photo farther than this from any city was taken near none. */
const NEAR_KM = 50;

/** Lines of text kept as they came, and made into strings only when asked for. */
class Lines {
    private constructor(
        private readonly data: Buffer,
        private readonly starts: Uint32Array,
    ) {}

    static read(data: Buffer, from: number, count: number): [Lines, number] {
        const starts = new Uint32Array(count + 1);
        let at = from;
        for (let index = 0; index < count; index++) {
            starts[index] = at;
            at = data.indexOf(10, at) + 1;
            if (at === 0) throw new Error("The cities' file is cut short.");
        }
        starts[count] = at;
        return [new Lines(data, starts), at];
    }

    at = (index: number) => this.data.toString("utf8", this.starts[index], this.starts[index + 1]! - 1);
}

/** Names: each thing's own, then what each language calls it where that's another. */
interface Names {
    main: Lines;
    en: Lines;
    es: Lines;
    fr: Lines;
}

function load() {
    const data = brotliDecompressSync(fs.readFileSync(path.resolve(import.meta.dirname, cityFile)));
    const count = data.readUInt32LE(0);
    const regionCount = data.readUInt32LE(4);
    const ids = new Uint32Array(count);
    const latitudes = new Float64Array(count);
    const longitudes = new Float64Array(count);
    /** what a distance to each is multiplied by, so a bigger city counts as nearer */
    const pulls = new Float64Array(count);
    const regionOf = new Uint16Array(count);
    /** where each square of the grid begins: the cities are in the squares' order */
    const squares = new Uint32Array(COLUMNS * ROWS + 1);
    for (let index = 0; index < count; index++) {
        ids[index] = data.readUInt32LE(8 + index * 4);
        const latitude = data.readInt32LE(8 + count * 4 + index * 4) / SCALE;
        const longitude = data.readInt32LE(8 + count * 8 + index * 4) / SCALE;
        latitudes[index] = latitude;
        longitudes[index] = longitude;
        pulls[index] = 1 / (1 + REACH * data.readUInt16LE(8 + count * 12 + index * 2));
        regionOf[index] = data.readUInt16LE(8 + count * 14 + index * 2);
        squares[cellOf(latitude, longitude) + 1]!++;
    }
    for (let cell = 1; cell < squares.length; cell++) squares[cell]! += squares[cell - 1]!;

    let at = 8 + count * 16;
    const lines = (length: number) => {
        const [read, end] = Lines.read(data, at, length);
        at = end;
        return read;
    };
    const names = (length: number): Names => ({ main: lines(length), en: lines(length), es: lines(length), fr: lines(length) });
    const cityNames = names(count);
    const regionNames = names(regionCount);
    const countries = lines(regionCount);
    let byId: Map<number, number> | null = null;
    const indexOf = (id: number) => {
        byId ??= new Map(Array.from(ids, (one, index) => [one, index]));
        return byId.get(id);
    };
    return { ids, latitudes, longitudes, pulls, regionOf, squares, cityNames, regionNames, countries, indexOf };
}

let loaded: ReturnType<typeof load> | null = null;
const cities = () => (loaded ??= load());

/** The id of the city a place is in or near, or null when none is near. A big city counts as nearer than it is. */
export function nearestCity(latitude: number, longitude: number): number | null {
    if (!(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180)) throw new RangeError(`There's no place at ${latitude}, ${longitude}.`);
    const { ids, latitudes, longitudes, pulls, squares } = cities();
    const narrow = Math.cos((latitude * Math.PI) / 180);
    const reachDegrees = NEAR_KM / DEGREE_KM;
    const firstRow = rowOf(Math.max(-90, latitude - reachDegrees));
    const lastRow = rowOf(Math.min(90, latitude + reachDegrees));
    // near a pole the degrees across are so short that it's the whole way round
    const widest = Math.cos((Math.min(90, Math.abs(latitude) + reachDegrees) * Math.PI) / 180);
    const acrossDegrees = reachDegrees / widest;
    const whole = !(acrossDegrees < 180 - CELL);
    const firstColumn = whole ? 0 : columnOf(((longitude - acrossDegrees + 540) % 360) - 180);
    const columns = whole ? COLUMNS : ((columnOf(((longitude + acrossDegrees + 540) % 360) - 180) - firstColumn + COLUMNS) % COLUMNS) + 1;

    const near = (NEAR_KM / DEGREE_KM) ** 2;
    let best = -1;
    let bestScore = Infinity;
    for (let row = firstRow; row <= lastRow; row++) {
        for (let step = 0; step < columns; step++) {
            const cell = row * COLUMNS + ((firstColumn + step) % COLUMNS);
            const end = squares[cell + 1]!;
            for (let index = squares[cell]!; index < end; index++) {
                const up = latitudes[index]! - latitude;
                let across = longitudes[index]! - longitude;
                if (across > 180) across -= 360;
                else if (across < -180) across += 360;
                across *= narrow;
                const distance = up * up + across * across;
                if (distance > near) continue;
                const pull = pulls[index]!;
                const score = distance * pull * pull;
                if (score < bestScore) {
                    bestScore = score;
                    best = index;
                }
            }
        }
    }
    return best < 0 ? null : ids[best]!;
}

/** A name without its accents and the letters a keyboard may not have. */
const plain = (name: string) =>
    name
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .replace(/[ØøŁłĐđßÆæŒœÞþ]/g, (letter) => PLAIN[letter]!)
        .replace(/[’ʼʻ]/g, "'");
const PLAIN: Record<string, string> = { Ø: "O", ø: "o", Ł: "L", ł: "l", Đ: "D", đ: "d", ß: "ss", Æ: "AE", æ: "ae", Œ: "OE", œ: "oe", Þ: "Th", þ: "th" };

/** Each of these cities in a language. An id no city has is an error. */
export function describeCities(ids: number[], language: CityLanguage): City[] {
    const { indexOf, regionOf, cityNames, regionNames, countries } = cities();
    const nameIn = (names: Names, index: number) => names[language].at(index) || names.main.at(index);
    return ids.map((id) => {
        const index = indexOf(id);
        if (index === undefined) throw new Error(`There's no city ${id}.`);
        const name = nameIn(cityNames, index);
        const spellings = [cityNames.main, cityNames.en, cityNames.es, cityNames.fr].map((lines) => lines.at(index)).filter((one) => one);
        const also = new Set([...spellings, ...[name, ...spellings].map(plain)]);
        also.delete(name);
        const region = regionOf[index]!;
        return { id, name, region: nameIn(regionNames, region), country: countries.at(region), also: [...also] };
    });
}
