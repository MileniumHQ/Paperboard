// Makes src/lib/topicNumbers.ts: the numbers of the phrases that photos are
// sorted into topics by (src/lib/topics.ts), from the model that reads words,
// so nothing has to load it to sort them. Run it after changing a phrase or
// the model: bun scripts/update-topics.ts <folder of the model's files>.
// Then measure the rule in topics.ts again.
import fs from "node:fs";
import path from "node:path";
import type { Topic } from "../src/lib/contract";
import type { RecognizeFiles, RecognizeJob } from "../src/lib/recognizeModels";
import { DIMENSIONS } from "../src/lib/searchModel";
import type { Seen } from "../src/recognizeWorker";
import { Thread } from "../src/lib/thread";

/** `together` topics are one point, the middle of their phrases, which told them apart best; the others match any one phrase. */
const TOPIC_PHRASES: Record<Topic, { together: boolean; phrases: string[] }> = {
    receipts: {
        together: true,
        phrases: ["a receipt", "a photo of a receipt", "a store receipt", "a paper receipt with prices and a total", "a restaurant bill", "a cash register receipt"],
    },
    documents: {
        together: true,
        phrases: ["a document", "a scanned document", "a page of printed text", "a printed letter", "a form to fill in", "a photo of a paper document", "a page from a book", "a typed letter", "an official certificate"],
    },
    handwriting: {
        together: true,
        phrases: ["handwriting", "a handwritten letter", "a handwritten note", "handwritten text on paper", "a page of handwriting", "cursive writing on paper", "an old manuscript written by hand"],
    },
    illustrations: {
        together: false,
        phrases: ["a drawing", "a cartoon", "an illustration", "digital art", "a cartoon drawing", "a comic strip", "clip art", "a line drawing", "an anime drawing", "a children's book illustration", "a sketch"],
    },
    qrCodes: {
        together: false,
        phrases: ["a QR code", "a photo of a QR code", "a sign with a QR code", "a square QR code to scan"],
    },
    maps: {
        together: true,
        phrases: ["a map", "a street map", "a map of a city", "a road map", "a tourist map on a sign", "an old map", "a map of a subway system", "a screenshot of a map"],
    },
};

/** What a photo in none of the topics shows, those that most often fit one first: sorting it stops sooner that way. */
const ORDINARY_PHRASES = [
    "a photo", "an animal", "people playing sports", "a photo of a person", "a room indoors", "a selfie", "food on a plate", "a television",
    "a computer screen", "a street sign", "a group of people", "a clock", "a toy", "a city street", "a computer keyboard", "a vehicle",
    "a cake with writing", "a landscape", "a shop sign", "a building", "a road sign", "flowers and plants", "a phone screen", "a newspaper",
    "a license plate", "a magazine", "a billboard", "a bottle with a label", "an aerial photo taken from above", "graffiti on a wall",
    "an album cover", "product packaging", "a whiteboard", "a painting", "a poster", "a book cover", "a globe", "a pattern of squares",
    "a chess board or a grid pattern", "a t-shirt with a print",
];

const folder = process.argv[2];
if (!folder) throw new Error("Give the folder of the model's files.");
// describing words opens no other model, so the rest of the files aren't asked for
const files = {
    words: path.join(folder, "text_model_q4f16.onnx"),
    pieces: path.join(folder, "tokenizer.model"),
} as RecognizeFiles;
const thread = new Thread<RecognizeJob, Seen | Float32Array>(new URL("../src/recognizeWorker.ts", import.meta.url));

const unit = (numbers: ArrayLike<number>) => {
    const length = Math.hypot(...Array.from(numbers));
    return Array.from(numbers, (one) => one / length);
};
/** as compact as a photo's numbers are */
const compact = (numbers: number[]) => {
    const most = Math.max(...numbers.map(Math.abs));
    return Buffer.from(Int8Array.from(numbers, (one) => Math.round((one / most) * 127)).buffer).toString("base64");
};
async function describe(phrases: string[]): Promise<number[][]> {
    const described: number[][] = [];
    for (const words of phrases) {
        const numbers = await thread.ask({ files, words });
        if (!(numbers instanceof Float32Array) || numbers.length !== DIMENSIONS) throw new Error(`"${words}" wasn't described.`);
        described.push(unit(numbers));
    }
    return described;
}
const middle = (all: number[][]) => Array.from({ length: DIMENSIONS }, (_, i) => all.reduce((sum, one) => sum + one[i]!, 0) / all.length);

const lines = (all: string[], indent: string) => all.map((one) => `${indent}"${one}",\n`).join("");
let topics = "";
for (const [topic, { together, phrases }] of Object.entries(TOPIC_PHRASES)) {
    const described = await describe(phrases);
    topics += `    ${topic}: [\n${lines((together ? [middle(described)] : described).map(compact), "        ")}    ],\n`;
}
const ordinary = lines((await describe(ORDINARY_PHRASES)).map(compact), "    ");
await thread.close();

const out = path.join(import.meta.dirname, "../src/lib/topicNumbers.ts");
fs.writeFileSync(
    out,
    `// Made by scripts/update-topics.ts, which has the phrases. Don't edit.\n` +
        `export const TOPIC_NUMBERS = {\n${topics}};\n\nexport const ORDINARY_NUMBERS = [\n${ordinary}];\n`,
);
