// A Minecraft world for the Map scene, made up from noise: oceans, rivers,
// beaches, plains, forests, a snowy north, mountains and a village of logs
// and gravel paths, and a little of the Nether, written as the region files a
// server keeps (Anvil, zlib chunks). Each chunk holds what the map reads: its surface heightmap and
// the one layer of blocks the surface is in. The same seed draws the same
// world every time.
import * as fs from "node:fs";
import * as path from "node:path";
import { deflateSync } from "node:zlib";

const SEED = 0x5eed_b10c;
const LAND = 81;
const DATA_VERSION = 4671;
const REGION_CHUNKS = 32;

// ─── noise ───────────────────────────────────────────────────────────

function hash(x: number, z: number, salt = 0): number {
    let h = (Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(z | 0, 0x165667b1) ^ Math.imul(salt + SEED, 0x9e3779b1)) | 0;
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

function valueNoise(x: number, z: number, salt: number): number {
    const x0 = Math.floor(x);
    const z0 = Math.floor(z);
    const tx = smooth(x - x0);
    const tz = smooth(z - z0);
    const a = hash(x0, z0, salt);
    const b = hash(x0 + 1, z0, salt);
    const c = hash(x0, z0 + 1, salt);
    const d = hash(x0 + 1, z0 + 1, salt);
    return (a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz) * 2 - 1;
}

/** fractal noise in about -1..1 */
function fbm(x: number, z: number, salt: number, octaves = 5): number {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
        sum += valueNoise(x, z, salt + i * 101) * amp;
        norm += amp;
        amp *= 0.5;
        x *= 2;
        z *= 2;
    }
    return sum / norm;
}

// ─── the land ────────────────────────────────────────────────────────

/** a tree canopy over (x, z), on a jittered grid of `cell` blocks, `chance` of a tree per cell */
function underCanopy(x: number, z: number, cell: number, chance: number, salt: number): boolean {
    const cx = Math.floor(x / cell);
    const cz = Math.floor(z / cell);
    for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
            const gx = cx + dx;
            const gz = cz + dz;
            if (hash(gx, gz, salt) >= chance) continue;
            const tx = gx * cell + hash(gx, gz, salt + 1) * cell;
            const tz = gz * cell + hash(gx, gz, salt + 2) * cell;
            const r = 1.6 + hash(gx, gz, salt + 3) * 1.6;
            if ((x - tx) ** 2 + (z - tz) ** 2 <= r * r) return true;
        }
    }
    return false;
}

/** the village by the players' base: houses of logs along gravel paths */
function village(x: number, z: number): string | null {
    const vx = x - 380;
    const vz = z - 200;
    if (vx < -60 || vx > 90 || vz < -50 || vz > 90) return null;
    if (Math.abs(vz - 20) <= 1 && vx > -60 && vx < 90) return "minecraft:gravel";
    if (Math.abs(vx - 15) <= 1 && vz > -50 && vz < 90) return "minecraft:gravel";
    const houses = [[-40, 8], [-20, 8], [30, 8], [55, 8], [-40, 26], [-12, 26], [30, 26], [60, 26], [3, -30], [3, -12], [24, 48], [3, 48], [24, 70]];
    for (const [hx, hz] of houses) {
        const dx = vx - hx!;
        const dz = vz - hz!;
        if (dx >= 0 && dx < 7 && dz >= 0 && dz < 6) return dx === 0 || dx === 6 || dz === 0 || dz === 5 ? "minecraft:oak_log" : "minecraft:spruce_log";
    }
    // the fields behind the houses
    if (vx > 40 && vx < 80 && vz > 40 && vz < 80) return (vz % 6 === 0) ? "minecraft:water" : "minecraft:sugar_cane";
    return null;
}

/** the surface block of the column at (x, z) */
export function surfaceAt(x: number, z: number): string {
    const built = village(x, z);
    if (built) return built;
    const height = fbm(x / 360, z / 360, LAND) + 0.2 - Math.max(0, Math.hypot(x, z) - 480) / 600;
    const temperature = fbm(x / 620, z / 620, 2, 3) + z / 1600;
    const moisture = fbm(x / 420, z / 420, 3, 4);
    const river = Math.abs(fbm(x / 480, z / 480, 4, 4));
    const speck = hash(x, z, 9);

    if (height < -0.02) return "minecraft:water";
    if (height > 0.03 && river < 0.018) return "minecraft:water";
    if (height < 0.025) return temperature < -0.3 ? "minecraft:gravel" : "minecraft:sand";
    if (height > 0.5) {
        if (height > 0.6 || (temperature < -0.1 && height > 0.54)) return speck < 0.08 ? "minecraft:stone" : "minecraft:snow_block";
        return speck < 0.2 ? "minecraft:gravel" : speck < 0.3 ? "minecraft:andesite" : "minecraft:stone";
    }
    if (temperature < -0.32) {
        if (underCanopy(x, z, 7, 0.55, 20)) return "minecraft:spruce_leaves";
        return speck < 0.04 ? "minecraft:spruce_leaves" : "minecraft:snow";
    }
    if (temperature > 0.34 && moisture < -0.12) return speck < 0.004 ? "minecraft:cactus" : speck < 0.05 ? "minecraft:sandstone" : "minecraft:sand";
    const cherry = fbm(x / 120, z / 120, 5, 3);
    if (cherry > 0.42) return underCanopy(x, z, 6, 0.6, 30) ? "minecraft:cherry_leaves" : "minecraft:grass_block";
    if (moisture > 0.22) {
        if (underCanopy(x, z, 5, 0.9, 40)) return speck < 0.5 ? "minecraft:dark_oak_leaves" : "minecraft:oak_leaves";
        return speck < 0.1 ? "minecraft:podzol" : "minecraft:grass_block";
    }
    if (moisture > 0.02) {
        if (underCanopy(x, z, 6, 0.65, 50)) return speck < 0.3 ? "minecraft:birch_leaves" : "minecraft:oak_leaves";
        return "minecraft:grass_block";
    }
    if (underCanopy(x, z, 11, 0.18, 60)) return "minecraft:oak_leaves";
    return speck < 0.01 ? "minecraft:coarse_dirt" : "minecraft:grass_block";
}

/** the Nether's top layer around the portal: netherrack, lava seas, soul sand valleys and the two forests */
function netherAt(x: number, z: number): string {
    const sea = fbm(x / 90, z / 90, 70, 4);
    const biome = fbm(x / 140, z / 140, 71, 3);
    const speck = hash(x, z, 72);
    if (sea < -0.28) return "minecraft:lava";
    if (biome > 0.3) return speck < 0.08 ? "minecraft:crimson_nylium" : "minecraft:netherrack";
    if (biome > 0.18) return "minecraft:crimson_nylium";
    if (biome < -0.3) return "minecraft:warped_nylium";
    if (biome < -0.16) return speck < 0.3 ? "minecraft:basalt" : "minecraft:soul_sand";
    return speck < 0.006 ? "minecraft:glowstone" : "minecraft:netherrack";
}

/** whether the players have been near the overworld's chunk (cx, cz) yet: a ragged patch around spawn */
function explored(cx: number, cz: number): boolean {
    const x = cx * 16 + 8;
    const z = cz * 16 + 8;
    const angle = Math.atan2(z, x);
    const reach = 520 + 150 * fbm(Math.cos(angle) * 2.2 + 9, Math.sin(angle) * 2.2 + 9, 7, 3) + 60 * (hash(cx >> 2, cz >> 2, 8) - 0.5);
    return Math.hypot(x, z) < reach;
}

// ─── NBT ─────────────────────────────────────────────────────────────

class Nbt {
    private parts: Buffer[] = [];
    private push(buffer: Buffer) {
        this.parts.push(buffer);
    }
    private name(name: string) {
        const bytes = Buffer.from(name, "utf8");
        const length = Buffer.alloc(2);
        length.writeUInt16BE(bytes.length);
        this.push(length);
        this.push(bytes);
    }
    tag(type: number, name: string) {
        this.push(Buffer.from([type]));
        this.name(name);
    }
    int(name: string, value: number) {
        this.tag(3, name);
        const b = Buffer.alloc(4);
        b.writeInt32BE(value);
        this.push(b);
    }
    byte(name: string, value: number) {
        this.tag(1, name);
        this.push(Buffer.from([value & 0xff]));
    }
    string(name: string | null, value: string) {
        if (name !== null) this.tag(8, name);
        this.name(value);
    }
    longs(name: string, values: bigint[]) {
        this.tag(12, name);
        const b = Buffer.alloc(4 + values.length * 8);
        b.writeInt32BE(values.length);
        values.forEach((v, i) => b.writeBigUInt64BE(v, 4 + i * 8));
        this.push(b);
    }
    /** a list of compounds, each written by `each` and ended here */
    compounds<T>(name: string, items: T[], each: (item: T) => void) {
        this.tag(9, name);
        const head = Buffer.alloc(5);
        head[0] = 10;
        head.writeInt32BE(items.length, 1);
        this.push(head);
        for (const item of items) {
            each(item);
            this.end();
        }
    }
    end() {
        this.push(Buffer.from([0]));
    }
    bytes(): Buffer {
        return Buffer.concat(this.parts);
    }
}

/** packs `values` of `bits` each, low bits first, never across a long */
function pack(values: number[], bits: number, count: number): bigint[] {
    const perLong = Math.floor(64 / bits);
    const longs = new Array<bigint>(Math.ceil(count / perLong)).fill(0n);
    values.forEach((value, i) => {
        longs[Math.floor(i / perLong)]! |= BigInt(value) << BigInt((i % perLong) * bits);
    });
    return longs;
}

/** a dimension as the map reads it: its top block per column, where that layer is, and which chunks were made */
interface Dimension {
    surfaceAt(x: number, z: number): string;
    surfaceY: number;
    minY: number;
    explored(cx: number, cz: number): boolean;
}

const OVERWORLD: Dimension = { surfaceAt, surfaceY: 64, minY: -64, explored };
const NETHER: Dimension = {
    surfaceAt: netherAt,
    surfaceY: 64,
    minY: 0,
    explored: (cx, cz) => Math.hypot(cx * 16 + 8 - 48, cz * 16 + 8 - 24) < 150 + 40 * fbm(cx / 3, cz / 3, 73, 2),
};

function chunkNbt(dimension: Dimension, cx: number, cz: number): Buffer {
    const palette = ["minecraft:air"];
    const indices: number[] = [];
    for (let z = 0; z < 16; z++) {
        for (let x = 0; x < 16; x++) {
            const block = dimension.surfaceAt(cx * 16 + x, cz * 16 + z);
            let index = palette.indexOf(block);
            if (index < 0) index = palette.push(block) - 1;
            indices.push(index);
        }
    }
    const bits = Math.max(4, Math.ceil(Math.log2(palette.length)));
    const heightBits = 9;
    const nbt = new Nbt();
    nbt.tag(10, "");
    nbt.int("DataVersion", DATA_VERSION);
    nbt.int("xPos", cx);
    nbt.int("zPos", cz);
    nbt.int("yPos", -4);
    nbt.string("Status", "minecraft:full");
    nbt.compounds("sections", [dimension.surfaceY >> 4], (y) => {
        nbt.byte("Y", y);
        nbt.tag(10, "block_states");
        nbt.compounds("palette", palette, (name) => nbt.string("Name", name));
        nbt.longs("data", pack(indices, bits, 4096));
        nbt.end();
    });
    nbt.tag(10, "Heightmaps");
    nbt.longs("WORLD_SURFACE", pack(new Array(256).fill(dimension.surfaceY - dimension.minY + 1), heightBits, 256));
    nbt.end();
    nbt.end();
    return nbt.bytes();
}

/** writes the overworld's and the Nether's region files into the world folder `worldDir`; `savedAt` is when their chunks were last saved, in seconds */
export function writeWorld(worldDir: string, savedAt: number): void {
    writeRegions(OVERWORLD, path.join(worldDir, "dimensions", "minecraft", "overworld", "region"), savedAt);
    writeRegions(NETHER, path.join(worldDir, "dimensions", "minecraft", "the_nether", "region"), savedAt);
}

function writeRegions(dimension: Dimension, regionDir: string, savedAt: number): void {
    fs.mkdirSync(regionDir, { recursive: true });
    for (let rz = -2; rz < 2; rz++) {
        for (let rx = -2; rx < 2; rx++) {
            const header = Buffer.alloc(8192);
            const sectors: Buffer[] = [];
            let next = 2;
            for (let lz = 0; lz < REGION_CHUNKS; lz++) {
                for (let lx = 0; lx < REGION_CHUNKS; lx++) {
                    const cx = rx * REGION_CHUNKS + lx;
                    const cz = rz * REGION_CHUNKS + lz;
                    if (!dimension.explored(cx, cz)) continue;
                    const data = deflateSync(chunkNbt(dimension, cx, cz));
                    const count = Math.ceil((data.length + 5) / 4096);
                    const sector = Buffer.alloc(count * 4096);
                    sector.writeUInt32BE(data.length + 1);
                    sector[4] = 2;
                    data.copy(sector, 5);
                    const slot = (lx + lz * REGION_CHUNKS) * 4;
                    header.writeUIntBE(next, slot, 3);
                    header[slot + 3] = count;
                    header.writeUInt32BE(savedAt, 4096 + slot);
                    sectors.push(sector);
                    next += count;
                }
            }
            if (sectors.length === 0) continue;
            fs.writeFileSync(path.join(regionDir, `r.${rx}.${rz}.mca`), Buffer.concat([header, ...sectors]));
        }
    }
}
