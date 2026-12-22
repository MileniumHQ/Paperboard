// Which of the topics under Utilities a photo belongs to, from the numbers it
// is described by (searchModel.ts). Each topic has a few phrases, and there
// are others for ordinary photos; a photo is in a topic when it's nearer to
// that one's than to any ordinary one, by a lead. The phrases' numbers are
// made ahead of time (scripts/update-topics.ts), so no model is loaded here.
import { TOPICS, type Topic } from "./contract";
import { DIMENSIONS } from "./searchModel";
import { ORDINARY_NUMBERS, TOPIC_NUMBERS } from "./topicNumbers";

/**
 * How much nearer a topic has to be than the ordinary phrases and its rivals,
 * which are the topics it's easily taken for. Measured on 1,192 ordinary
 * photos and about 800 others, half to choose by and half to check: at least
 * nine in ten of what each topic holds belongs there. It would rather miss
 * one than take an ordinary photo.
 */
const RULES: Record<Topic, { lead: number; rivals: readonly Topic[] }> = {
    receipts: { lead: 0.035, rivals: ["documents", "handwriting", "qrCodes"] },
    documents: { lead: 0.0075, rivals: [] },
    handwriting: { lead: 0.0075, rivals: ["documents", "receipts"] },
    illustrations: { lead: 0.005, rivals: ["handwriting"] },
    qrCodes: { lead: 0.015, rivals: ["receipts"] },
    maps: { lead: 0.01, rivals: [] },
};

interface Phrase {
    numbers: Int8Array;
    length: number;
}

const lengthOf = (numbers: Int8Array) => {
    let sum = 0;
    for (let i = 0; i < DIMENSIONS; i++) sum += numbers[i]! * numbers[i]!;
    return Math.sqrt(sum);
};

function phraseOf(text: string): Phrase {
    const bytes = Buffer.from(text, "base64");
    const numbers = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length);
    return { numbers, length: lengthOf(numbers) };
}

const topicPhrases = TOPICS.map((topic) => TOPIC_NUMBERS[topic].map(phraseOf));
const ordinaryPhrases = ORDINARY_NUMBERS.map(phraseOf);

/** How near a photo this long is to a phrase, from -1 to 1 (likeness in recognition.ts, with the lengths already known). */
function nearness(photo: Int8Array, length: number, phrase: Phrase): number {
    const { numbers } = phrase;
    // four at a time, which Node does in half the time
    let both = 0;
    for (let i = 0; i < DIMENSIONS; i += 4) both += photo[i]! * numbers[i]! + photo[i + 1]! * numbers[i + 1]! + photo[i + 2]! * numbers[i + 2]! + photo[i + 3]! * numbers[i + 3]!;
    return both / (length * phrase.length);
}

/** The topics a photo described by these numbers is in; none for only zeros, which is a file that holds no picture. */
export function topicsOf(numbers: Int8Array): Topic[] {
    const length = lengthOf(numbers);
    if (length === 0) return [];
    const near = topicPhrases.map((phrases) => phrases.reduce((most, phrase) => Math.max(most, nearness(numbers, length, phrase)), -1));
    const nearTo = (topic: Topic) => near[TOPICS.indexOf(topic)]!;
    // the most an ordinary phrase may have, for each topic the photo could still be in
    let still = TOPICS.map((topic) => ({ topic, most: nearTo(topic) - RULES[topic].lead })).filter(({ topic, most }) => RULES[topic].rivals.every((rival) => nearTo(rival) <= most));
    // most photos are in none, and that is soon clear
    for (const phrase of ordinaryPhrases) {
        if (still.length === 0) break;
        const ordinary = nearness(numbers, length, phrase);
        still = still.filter(({ most }) => ordinary <= most);
    }
    return still.map(({ topic }) => topic);
}
