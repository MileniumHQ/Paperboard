// Sorting photos into topics, without the model: the phrases' own numbers
// stand in for photos.
import { describe, expect, test } from "bun:test";
import { DIMENSIONS } from "../src/lib/searchModel";
import { ORDINARY_NUMBERS, TOPIC_NUMBERS } from "../src/lib/topicNumbers";
import { TOPICS } from "../src/lib/contract";
import { topicsOf } from "../src/lib/topics";

const numbersOf = (text: string) => new Int8Array(new Uint8Array(Buffer.from(text, "base64")).buffer);

describe("Sorting photos into topics", () => {
    test.each(TOPICS)("a photo that looks just like the phrases of %s is in it", (topic) => {
        for (const phrase of TOPIC_NUMBERS[topic]) {
            expect(numbersOf(phrase)).toHaveLength(DIMENSIONS);
            expect(topicsOf(numbersOf(phrase))).toContain(topic);
        }
    });

    test("an ordinary photo is in none", () => {
        for (const phrase of ORDINARY_NUMBERS) expect(topicsOf(numbersOf(phrase))).toEqual([]);
    });

    test("a file that holds no picture is in none", () => {
        expect(topicsOf(new Int8Array(DIMENSIONS))).toEqual([]);
    });
});
