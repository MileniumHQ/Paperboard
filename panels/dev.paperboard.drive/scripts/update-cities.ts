/**
 * Operator script: builds src/lib/cities.bin, the cities photos are placed in,
 * from GeoNames' dumps (https://download.geonames.org/export/dump/, CC BY 4.0).
 * Needs `unzip` on PATH and network access; it downloads about 220 MB into a
 * temp folder that's removed. The same dumps give the same file.
 *
 *   bun scripts/update-cities.ts
 *
 * The file is brotli of what src/lib/cities.ts reads.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { brotliCompressSync, constants } from "node:zlib";
import { CELL, cellOf, COLUMNS, distanceKm, REACH, SCALE } from "../src/lib/cityGrid";

const DUMPS = "https://download.geonames.org/export/dump/";
const FILES = ["cities1000.zip", "admin1CodesASCII.txt", "alternateNamesV2.zip"] as const;
const LANGUAGES = ["en", "es", "fr"] as const;
type Language = (typeof LANGUAGES)[number];

/** Parts of a city, and places that are gone. */
const LEFT_OUT = new Set(["PPLX", "PPLH", "PPLQ", "PPLW", "PPLCH"]);
/** A place this far into a city (as a share of its reach), and this many times smaller, is part of it: a borough, a ward, an enclave. */
const PART_OF = { reach: 0.75, smaller: 3 };

interface City {
    id: number;
    name: string;
    latitude: number;
    longitude: number;
    population: number;
    country: string;
    admin1: string;
}

async function download(dir: string, name: string) {
    const response = await fetch(DUMPS + name);
    if (!response.ok) throw new Error(`${name}: ${response.status} ${response.statusText}`);
    await Bun.write(join(dir, name), response);
}

/** A dump's lines, split at their tabs; a zip's is read as it's unpacked. */
async function* rows(file: string, inside?: string): AsyncGenerator<string[]> {
    const unzip = inside ? Bun.spawn(["unzip", "-p", file, inside], { stdout: "pipe", stderr: "inherit" }) : null;
    const input = unzip ? Readable.fromWeb(unzip.stdout as never) : Readable.from([await Bun.file(file).text()]);
    for await (const line of createInterface({ input, crlfDelay: Infinity })) if (line) yield line.split("\t");
    if (unzip && (await unzip.exited) !== 0) throw new Error(`unzip couldn't read ${inside} from ${file}.`);
}

/** Leaves out the places that are part of a much bigger city, the biggest looked at first. */
function withoutParts(cities: City[]): City[] {
    const bySize = [...cities].sort((a, b) => b.population - a.population || a.id - b.id);
    const kept = new Map<number, City[]>();
    const out: City[] = [];
    // no city's reach is as long as half a degree of latitude
    const around = Math.ceil(0.5 / CELL);
    for (const city of bySize) {
        const cell = cellOf(city.latitude, city.longitude);
        const columns = Math.min(COLUMNS >> 1, Math.ceil(around / Math.max(0.05, Math.cos((city.latitude * Math.PI) / 180))));
        let part = false;
        for (let row = -around; row <= around && !part; row++) {
            for (let column = -columns; column <= columns && !part; column++) {
                const near = cell + row * COLUMNS + ((((cell % COLUMNS) + column + COLUMNS) % COLUMNS) - (cell % COLUMNS));
                part = (kept.get(near) ?? []).some(
                    (big) =>
                        big.country === city.country &&
                        (big.admin1 === "" || big.admin1 === city.admin1) &&
                        big.population >= PART_OF.smaller * city.population &&
                        distanceKm(city.latitude, city.longitude, big.latitude, big.longitude) <= PART_OF.reach * REACH * Math.sqrt(big.population),
                );
            }
        }
        if (part) continue;
        out.push(city);
        const list = kept.get(cell);
        if (list) list.push(city);
        else kept.set(cell, [city]);
    }
    return out;
}

/** The name each language uses for each of these, where GeoNames has one: the preferred one, else one that isn't short for it. */
async function names(dir: string, wanted: Set<number>): Promise<Record<Language, Map<number, string>>> {
    const best = { en: new Map<number, [number, number, string]>(), es: new Map<number, [number, number, string]>(), fr: new Map<number, [number, number, string]>() };
    for await (const [alternate, id, language, name, preferred, short, colloquial, historic] of rows(join(dir, "alternateNamesV2.zip"), "alternateNamesV2.txt")) {
        if (language !== "en" && language !== "es" && language !== "fr") continue;
        const of = Number(id);
        if (!wanted.has(of) || !name || colloquial === "1" || historic === "1") continue;
        // English is GeoNames' own main name unless another is marked as the one to use
        if (language === "en" && preferred !== "1") continue;
        const rank = preferred === "1" ? (short === "1" ? 1 : 0) : short === "1" ? 3 : 2;
        const before = best[language].get(of);
        const number = Number(alternate);
        if (!before || rank < before[0] || (rank === before[0] && number < before[1])) best[language].set(of, [rank, number, name]);
    }
    const only = (found: Map<number, [number, number, string]>) => new Map([...found].map(([id, [, , name]]) => [id, name]));
    return { en: only(best.en), es: only(best.es), fr: only(best.fr) };
}

async function build(dir: string): Promise<Buffer> {
    const all: City[] = [];
    for await (const row of rows(join(dir, "cities1000.zip"), "cities1000.txt")) {
        if (LEFT_OUT.has(row[7]!)) continue;
        all.push({ id: Number(row[0]), name: row[1]!, latitude: Number(row[4]), longitude: Number(row[5]), country: row[8]!, admin1: row[10]!, population: Number(row[14]) });
    }
    const admin1 = new Map<string, { id: number; name: string }>();
    for await (const [code, name, , id] of rows(join(dir, "admin1CodesASCII.txt"))) admin1.set(code!, { id: Number(id), name: name! });

    const cities = withoutParts(all).sort((a, b) => cellOf(a.latitude, a.longitude) - cellOf(b.latitude, b.longitude) || a.id - b.id);
    // a region is a country and its part of it; where GeoNames names no part, only the country
    const regionOf = (city: City) => (admin1.has(`${city.country}.${city.admin1}`) ? `${city.country}.${city.admin1}` : city.country);
    const regions = [...new Set(cities.map(regionOf))].sort();
    const regionIndex = new Map(regions.map((code, index) => [code, index]));
    if (regions.length > 0xffff) throw new Error("There are more regions than a region's number holds.");

    const wanted = new Set([...cities.map((city) => city.id), ...[...admin1.values()].map((region) => region.id)]);
    const local = await names(dir, wanted);
    // a region's own name here is already the plain English one, where the marked one is often long ("State of Berlin")
    for (const region of admin1.values()) local.en.delete(region.id);

    /** A list's main names, then each language's, a line each; a language's line is empty where it says the same. */
    const columns = (list: { id: number; name: string }[]) => [
        list.map((one) => one.name),
        ...LANGUAGES.map((language) => list.map(({ id, name }) => (local[language].get(id) === name ? "" : (local[language].get(id) ?? "")))),
    ];
    const text = [...columns(cities), ...columns(regions.map((code) => admin1.get(code) ?? { id: 0, name: "" })), regions.map((code) => code.slice(0, 2))];

    const count = cities.length;
    const numbers = Buffer.alloc(8 + count * 16);
    numbers.writeUInt32LE(count, 0);
    numbers.writeUInt32LE(regions.length, 4);
    cities.forEach((city, index) => {
        numbers.writeUInt32LE(city.id, 8 + index * 4);
        numbers.writeInt32LE(Math.round(city.latitude * SCALE), 8 + count * 4 + index * 4);
        numbers.writeInt32LE(Math.round(city.longitude * SCALE), 8 + count * 8 + index * 4);
        numbers.writeUInt16LE(Math.min(0xffff, Math.round(Math.sqrt(city.population))), 8 + count * 12 + index * 2);
        numbers.writeUInt16LE(regionIndex.get(regionOf(city))!, 8 + count * 14 + index * 2);
    });
    const data = Buffer.concat([numbers, Buffer.from(text.map((lines) => lines.map((line) => `${line}\n`).join("")).join(""))]);
    console.log(`${count} cities (${all.length - count} parts of bigger ones left out), ${regions.length} regions, ${data.length} bytes`);
    return brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } });
}

if (import.meta.main) {
    const dir = await mkdtemp(join(tmpdir(), "drive-cities-"));
    try {
        for (const name of FILES) await download(dir, name);
        const asset = await build(dir);
        await writeFile(join(import.meta.dir, "../src/lib/cities.bin"), asset);
        console.log(`src/lib/cities.bin: ${asset.length} bytes`);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}
