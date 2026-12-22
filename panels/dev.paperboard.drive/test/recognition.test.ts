// Recognizing what's in photos: it does nothing until it's turned on, looks at
// each photo once, and leaves nothing once it's off. The model itself is too big
// for here, so a small one of the same kind stands in for the parts Drive
// takes from its files.
import { describe, expect, onTestFinished, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import * as ort from "onnxruntime-web/wasm";
import type { Photo, Recognition as RecognitionState } from "../src/lib/contract";
import { versionKey } from "../src/lib/pictures";
import { field, numberField } from "../src/lib/protobuf";
import { Recognition, type RecognitionOptions } from "../src/lib/recognition";
import { NO_PICTURE, PACKAGES, UNREAD, type RecognizeJob } from "../src/lib/recognizeModels";
import { Records } from "../src/lib/records";
import { relevant } from "../src/lib/relevant";
import { DIMENSIONS } from "../src/lib/searchModel";
import { TABLE, TextModel } from "../src/lib/textModel";
import { JobError, type Thread } from "../src/lib/thread";
import type { Seen } from "../src/recognizeWorker";
import { WordPieces } from "../src/lib/wordPieces";
import { waitFor } from "testkit/wait";
import { openDrive } from "./helpers/drive";

const text = (value: string) => new TextEncoder().encode(value);

describe("What Drive takes from the model's files", () => {
    test("words are cut into the best pieces, and a letter that is none into its bytes", () => {
        const piece = (name: string, score: number, kind = 1) => {
            const number = Buffer.alloc(5);
            number[0] = 2 * 8 + 5;
            number.writeFloatLE(score, 1);
            return field(1, Buffer.concat([field(1, text(name)), number, numberField(3, kind)]));
        };
        const bytes = Array.from({ length: 256 }, (_, i) => piece(`<0x${i.toString(16).toUpperCase().padStart(2, "0")}>`, 0, 6));
        const letters = ["▁", "a", "b", "c"].map((one) => piece(one, -100));
        // 256 bytes, 4 letters, then: ab 260, bc 261, ▁ab 262
        const pieces = new WordPieces(Buffer.concat([...bytes, ...letters, piece("ab", -2), piece("bc", -1), piece("▁ab", -3)]));
        expect(pieces.encode("ab", 64)).toEqual([260, 1]);
        expect(pieces.encode("abc", 64)).toEqual([257, 261, 1]);
        expect(pieces.encode("  AB \n ab ", 64)).toEqual([260, 262, 1]);
        expect(pieces.encode("aé", 64)).toEqual([257, 0xc3, 0xa9, 1]);
        expect(pieces.encode("a a a a", 4)).toEqual([257, 256, 257, 1]);
    });

    test("the text model answers the same without its table in memory", async () => {
        const { put } = await openDrive();
        // one row of 4 numbers for each of 1,000 pieces, which the model looks up
        const table = new Float16Array(1000 * 4).map((_, i) => i / 8);
        const named = (name: string, type: number, ...dims: (number | string)[]) =>
            Buffer.concat([field(1, text(name)), field(2, field(1, numberField(1, type), field(2, ...dims.map((dim) => field(1, typeof dim === "number" ? numberField(1, dim) : field(2, text(dim)))))))]);
        const graph = field(
            7,
            field(1, field(1, text(TABLE)), field(1, text("input_ids")), field(2, text("rows")), field(4, text("Gather"))),
            field(1, field(1, text("rows")), field(2, text("out")), field(4, text("Cast")), field(5, field(1, text("to")), numberField(3, 1), numberField(20, 2))),
            field(2, text("small")),
            field(5, numberField(1, 1000), numberField(1, 4), numberField(2, 10), field(8, text(TABLE)), field(9, new Uint8Array(table.buffer))),
            field(11, named("input_ids", 7, 1, "pieces")),
            field(12, named("out", 1, 1, "pieces", 4)),
        );
        const whole = Buffer.concat([numberField(1, 8), graph, field(8, numberField(2, 17))]);
        const model = await TextModel.open(put("text.onnx", whole));
        expect(model.model.length).toBeLessThan(500);

        const ids = [999, 0, 42];
        const run = async (bytes: Uint8Array, pieces: number[], more: Record<string, ort.Tensor> = {}) => {
            const session = await ort.InferenceSession.create(bytes);
            const { out } = await session.run({ input_ids: new ort.Tensor("int64", BigInt64Array.from(pieces, BigInt), [1, pieces.length]), ...more });
            return [...(out!.data as Float32Array)];
        };
        const { data, width } = await model.rows(ids);
        const answer = await run(model.model, [0, 1, 2], { [TABLE]: new ort.Tensor("float16", data, [3, width]) });
        expect(answer).toEqual(await run(whole, ids));
        expect(answer.slice(0, 4)).toEqual([499.5, 499.625, 499.75, 499.875].map((one) => new Float16Array([one])[0]!));
        await expect(TextModel.open(put("other.onnx", whole.subarray(0, 40)))).rejects.toThrow();
    });
});

test("only what fits the words is found, the best first", () => {
    const names = (...scores: number[]) => relevant(scores.map((score) => ({ score }))).map(({ score }) => score);
    expect(names(0.07, 0.12, 0.09, 0.08)).toEqual([0.12, 0.09, 0.08]);
    expect(names(0.08, 0.15)).toEqual([0.15]);
    expect(names(0.05, 0.06)).toEqual([]);
});

/** Numbers that point one way: two photos of one way are alike. */
const way = (of: number) => Int8Array.from({ length: DIMENSIONS }, (_, i) => (i === of ? 127 : 0));
const photoOf = (name: string, taken: number, place = "drive"): Photo => ({ place, path: name, size: 10, modified: 1, taken, width: 800, height: 600, added: 1, at: null, camera: null, kinds: [] });

async function setup(photos: Photo[], saved?: { on: boolean; changed: number; leftover: boolean }) {
    const { outside } = await openDrive();
    const file = path.join(outside, "recognition.json");
    if (saved) fs.writeFileSync(file, JSON.stringify(saved));
    const dir = path.join(outside, "described");
    const here = { photos };
    const asked: string[] = [];
    /** the photos whose faces were kept */
    const looked: string[] = [];
    const states: RecognitionState[] = [];
    const installed = new Set<string>();
    const packages: string[] = [];
    let hold: Promise<void> | null = null;
    /** a photo's way is the number in its name */
    const answers = async (job: RecognizeJob) => {
        const about = "photo" in job ? job.photo : job.words;
        asked.push(about);
        await hold;
        if (about.includes("unread")) throw new JobError("It's locked.", UNREAD);
        if (about.includes("broken")) throw new JobError("It holds no picture.", NO_PICTURE);
        if (about.includes("crash")) throw new Error("Out of memory.");
        const numbers = way(Number(/\d+/.exec(about)![0]));
        return "photo" in job ? { numbers, faces: [] } : Float32Array.from(numbers);
    };
    const options: RecognitionOptions = {
        file,
        descriptions: new Records(dir, DIMENSIONS),
        people: { add: async (_, photo) => void looked.push(photo.path), keep: async () => {}, clear: async () => void looked.splice(0) },
        thread: { ask: answers, close: async () => {} } as unknown as Thread<RecognizeJob, Seen | Float32Array>,
        packages: {
            isInstalled: async (name) => (packages.push(`ask ${name}`), installed.has(name)),
            download: async (name) => (packages.push(`download ${name}`), installed.add(name), name),
            getPath: async (name) => name,
            release: async (name) => void (packages.push(`release ${name}`), installed.delete(name)),
        },
        photos: async () => here.photos,
        open: async ({ path: full }) => ({ full, orientation: 1 }),
        onChange: (state) => states.push(state),
        onFound: () => {},
        onLeftover: () => {},
    };
    const start = async () => {
        const made = new Recognition(options);
        onTestFinished(() => made.close());
        await made.open();
        return made;
    };
    const until = async (step: RecognitionState["step"], done: number) => {
        await waitFor(`${done} photos, ${step}`, () => states.at(-1)?.step === step && states.at(-1)!.done === done);
    };
    const holding = () => {
        const { promise, resolve } = Promise.withResolvers<void>();
        hold = promise;
        return () => ((hold = null), resolve());
    };
    return { start, until, asked, looked, states, packages, installed, here, dir, file, holding };
}
const names = Object.values(PACKAGES).map(({ name }) => name);

describe("Recognizing photos", () => {
    test("does nothing while it's off: no download, no look at a photo, no answer", async () => {
        const { start, asked, packages, dir } = await setup([photoOf("1.jpg", 1)]);
        const search = await start();
        search.update();
        expect(await search.find("1")).toEqual([]);
        expect({ asked, packages, there: fs.existsSync(dir) }).toEqual({ asked: [], packages: [], there: false });
    });

    test("turned on, it looks at the last photos taken first, each once, and finds them", async () => {
        const { start, until, asked, here, packages } = await setup([photoOf("1.jpg", 1), photoOf("2.jpg", 3), photoOf("2 too.jpg", 2, "disk")]);
        const search = await start();
        await search.set(true, 1);
        await until("ready", 3);
        expect(asked).toEqual(["2.jpg", "2 too.jpg", "1.jpg"]);
        expect(packages.filter((one) => one.startsWith("download"))).toEqual(names.map((name) => `download ${name}`));
        expect((await search.find("2")).map(({ place, path, score }) => [place, path, score])).toEqual([["drive", "2.jpg", 1], ["disk", "2 too.jpg", 1]]);
        // a new photo, after a restart: only that one is looked at
        here.photos = [...here.photos, photoOf("3.jpg", 9)];
        asked.length = 0;
        const again = await start();
        await until("ready", 4);
        expect(asked).toEqual(["3.jpg"]);
        expect((await again.find("3")).map(({ path }) => path)).toEqual(["3.jpg"]);
        // one that went isn't kept
        await again.keep("drive", [photoOf("3.jpg", 9)]);
        expect((await again.find("1"))).toEqual([]);
    });

    test("a computer without photos downloads nothing", async () => {
        const { start, until, packages } = await setup([]);
        await (await start()).set(true, 1);
        await until("ready", 0);
        expect(packages).toEqual([]);
    });

    test("one that holds no picture is asked about once, one that can't be read again the next time", async () => {
        const { start, until, asked } = await setup([photoOf("broken.jpg", 3), photoOf("unread.jpg", 2), photoOf("1.jpg", 1)]);
        const search = await start();
        await search.set(true, 1);
        await until("ready", 3);
        asked.length = 0;
        search.update();
        await waitFor("a photo to be looked at", () => asked.length > 0);
        expect(asked).toEqual(["unread.jpg"]);
        expect((await search.find("1")).map(({ path }) => path)).toEqual(["1.jpg"]);
    });

    test("a model that fails is said, and tried again", async () => {
        const { start, until, states, here } = await setup([photoOf("crash.jpg", 1)]);
        const search = await start();
        await search.set(true, 1);
        await waitFor("the failure", () => states.at(-1)?.step === "failed");
        expect(states.at(-1)!.error).toBe("Out of memory.");
        here.photos = [photoOf("1.jpg", 1)];
        search.update();
        await until("ready", 1);
        expect(states.at(-1)!.error).toBeNull();
    });

    test("turned off part-way, it stops and leaves nothing; the last change wins", async () => {
        const { start, asked, looked, states, installed, dir, file, holding, until } = await setup([photoOf("2.jpg", 2), photoOf("1.jpg", 1)]);
        const search = await start();
        const release = holding();
        await search.set(true, 5);
        await waitFor("a photo to be looked at", () => asked.length > 0);
        await search.set(false, 6);
        release();
        await waitFor("what was made to go", () => !JSON.parse(fs.readFileSync(file, "utf8")).leftover);
        expect(asked).toEqual(["2.jpg"]);
        expect({ installed: [...installed], looked, there: fs.existsSync(dir), on: states.at(-1)!.on }).toEqual({ installed: [], looked: [], there: false, on: false });
        // a page that was away says what was true before
        await search.set(true, 5);
        expect(states.at(-1)!.on).toBe(false);
        await search.set(true, 7);
        await until("ready", 2);
    });
});

test("a description cut short by a stop is written over, and the ones before it stay", async () => {
    const { outside } = await openDrive();
    const records = new Records(outside, DIMENSIONS);
    const [one, two] = [photoOf("1.jpg", 1), photoOf("2.jpg", 2)].map(versionKey) as [string, string];
    const bytes = (of: number) => new Uint8Array(way(of).buffer);
    await records.add("drive", one, [bytes(1)]);
    const [file] = fs.readdirSync(outside).map((name) => path.join(outside, name)).filter((name) => fs.statSync(name).isFile());
    fs.appendFileSync(file!, "half of one");
    await records.add("drive", two, [bytes(2)]);
    const all = await records.all("drive");
    expect([...all.keys()]).toEqual([one, two]);
    expect(Buffer.from(bytes(2)).equals(all.get(two)![0]!)).toBe(true);
});
