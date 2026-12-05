import { batch, createMemo, createSignal, onCleanup } from "solid-js";
import { haptic } from "@mileniumhq/paperui/headless";
import type { FaceController } from "../face/controller";
import { EXPRESSIONS, type Expression } from "../face/expressions";

// A line of speech is plain text with stage directions:
//   [happy]        change expression (after a short beat)
//   [bounce]       hop
//   [pause 600]    wait
//   \[  \*  \\      the character itself, not a direction (literal())
//   **word**       bold
//   \n             line break inside the same bubble
// Each line swaps the bubble: the old one fades out before the new one types in. The whole line is laid out from
// its first letter, the part not typed yet invisible (`rest`), so a word never starts on one line and jumps to the
// next as it grows. Both parts come from the line and how much of it is typed, counted in letters (code points, as
// they're typed) and line breaks.
// The last line stays up. With reduced motion asked for, nothing is paced:
// every line is there at once, one paragraph each, the face takes the last
// expression, and waits end at once.

export type Beat =
    | { kind: "text"; text: string; bold: boolean }
    | { kind: "face"; expression: Expression }
    | { kind: "bounce" }
    | { kind: "pause"; ms: number }
    | { kind: "br" };

export interface Segment {
    text: string;
    bold: boolean;
    br?: boolean;
}

const TYPE_MS = 26;
const PUNCT_MS = 230;
const BEFORE_FACE_MS = 380;
/** One faint tap for every few letters typed: the same rhythm the eye reads, without a buzz. */
const HAPTIC_EVERY = 3;
/** Matches the bubble's exit transition (half of --paper-medium-transition). */
const SWAP_MS = 200;

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Text said as it is, such as a name the user typed: its brackets and stars aren't directions. */
export const literal = (text: string) => text.replace(/[\\[\]*]/g, "\\$&");

/** A line's beats; a backslash makes the character after it text (see literal). */
export function parse(line: string): Beat[] {
    const beats: Beat[] = [];
    let bold = false;
    for (const part of line.split(/(\\[\s\S]|\[[^\]]+\]|\*\*|\n)/)) {
        if (!part) continue;
        if (part.length === 2 && part.startsWith("\\")) beats.push({ kind: "text", text: part[1]!, bold });
        else if (part === "**") bold = !bold;
        else if (part === "\n") beats.push({ kind: "br" });
        else if (part.startsWith("[") && part.endsWith("]")) {
            const [word, arg] = part.slice(1, -1).trim().split(/\s+/);
            if (word === "bounce") beats.push({ kind: "bounce" });
            else if (word === "pause") beats.push({ kind: "pause", ms: Number(arg) || 500 });
            else if (word && word in EXPRESSIONS) beats.push({ kind: "face", expression: word as Expression });
            else throw new Error(`unknown stage direction: ${part}`);
        } else beats.push({ kind: "text", text: part, bold });
    }
    return beats;
}

/** How long a finished line stays up before the next one replaces it. */
const holdFor = (line: string) => Math.min(2800, Math.max(1200, line.length * 30));

/** A line's words and breaks, as it reads once it's all typed. */
function lineSegments(line: string): Segment[] {
    const out: Segment[] = [];
    for (const beat of parse(line)) {
        if (beat.kind === "br") out.push({ text: "", bold: false, br: true });
        else if (beat.kind === "text") {
            const last = out[out.length - 1];
            if (last && !last.br && last.bold === beat.bold) last.text += beat.text;
            else out.push({ text: beat.text, bold: beat.bold });
        }
    }
    return out;
}

/** A line cut after its first `typed` letters and breaks: what's shown, and what's laid out unseen. */
function cut(line: Segment[], typed: number): [Segment[], Segment[]] {
    const head: Segment[] = [];
    const tail: Segment[] = [];
    let left = typed;
    for (const seg of line) {
        if (left <= 0) tail.push(seg);
        else if (seg.br) {
            head.push(seg);
            left--;
        } else {
            const letters = Array.from(seg.text);
            if (letters.length <= left) head.push(seg);
            else {
                head.push({ ...seg, text: letters.slice(0, left).join("") });
                tail.push({ ...seg, text: letters.slice(left).join("") });
            }
            left -= letters.length;
        }
    }
    return [head, tail];
}

export function createSpeaker(face: FaceController) {
    // the line in the bubble, and how much of it is typed
    const [line, setLine] = createSignal<Segment[]>([]);
    const [typed, setTyped] = createSignal(0);
    const parts = createMemo(() => cut(line(), typed()));
    const segments = () => parts()[0];
    // what's left of the line being typed: laid out, not shown
    const rest = () => parts()[1];
    const [speaking, setSpeaking] = createSignal(false);
    // whether the bubble is up; text stays in place while it fades out
    const [shown, setShown] = createSignal(false);

    // every say() gets a generation; a newer one (or cleanup) cancels the old,
    // and its pending sleeps answer false at once
    let generation = 0;
    const sleeps = new Map<ReturnType<typeof setTimeout>, (finished: boolean) => void>();
    const sleep = (ms: number, gen: number) =>
        new Promise<boolean>((resolve) => {
            const t = setTimeout(() => {
                sleeps.delete(t);
                resolve(gen === generation);
            }, ms);
            sleeps.set(t, resolve);
        });
    const stop = () => {
        generation++;
        sleeps.forEach((resolve, t) => {
            clearTimeout(t);
            resolve(false);
        });
        sleeps.clear();
        face.talk(false);
        setSpeaking(false);
    };
    onCleanup(stop);

    /** the next letter or line break, typed now */
    const type = () => setTyped((n) => n + 1);

    /** All the lines at once, one paragraph each: what reduced motion reads. */
    const sayAtOnce = (lines: string[]) => {
        const all: Segment[] = [];
        lines.forEach((line, i) => {
            if (i > 0) all.push({ text: "", bold: false, br: true }, { text: "", bold: false, br: true });
            all.push(...lineSegments(line));
        });
        const faces = lines.flatMap((line) => parse(line)).filter((b): b is Extract<Beat, { kind: "face" }> => b.kind === "face");
        if (faces.length) face.express(faces[faces.length - 1]!.expression);
        batch(() => {
            setLine(all);
            setTyped(Infinity);
            setShown(true);
        });
        return true;
    };

    /** Speak the lines in order. Resolves true when finished, false if interrupted. */
    const say = async (lines: string[]): Promise<boolean> => {
        // a line that can't be read throws here, before the speaker changes
        const beats = lines.map(parse);
        stop();
        if (reduced()) return sayAtOnce(lines);
        const gen = generation;
        setSpeaking(true);
        for (let li = 0; li < lines.length; li++) {
            if (segments().length > 0) {
                setShown(false);
                if (!(await sleep(SWAP_MS, gen))) return false;
            }
            batch(() => {
                setLine(lineSegments(lines[li]!));
                setTyped(0);
                setShown(true);
            });
            for (const beat of beats[li]!) {
                if (beat.kind === "face") {
                    face.talk(false);
                    if (!(await sleep(BEFORE_FACE_MS, gen))) return false;
                    face.express(beat.expression);
                } else if (beat.kind === "bounce") face.bounce();
                else if (beat.kind === "pause") {
                    face.talk(false);
                    if (!(await sleep(beat.ms, gen))) return false;
                } else if (beat.kind === "br") type();
                else {
                    face.talk(true);
                    let letters = 0;
                    for (const ch of beat.text) {
                        type();
                        // spaces make no sound; the letters around them do
                        if (/\S/.test(ch) && ++letters % HAPTIC_EVERY === 0) haptic("typing");
                        if (!(await sleep(/[,.!?:]/.test(ch) ? PUNCT_MS : TYPE_MS, gen))) return false;
                    }
                }
            }
            face.talk(false);
            if (li < lines.length - 1 && !(await sleep(holdFor(lines[li]!), gen))) return false;
        }
        setSpeaking(false);
        return true;
    };

    /** Wait without speaking; false if interrupted. With reduced motion there's nothing to wait for. */
    const wait = (ms: number) => (reduced() ? Promise.resolve(true) : sleep(ms, generation));

    const clear = () => {
        batch(() => {
            setShown(false);
            setLine([]);
            setTyped(0);
        });
    };

    return { segments, rest, speaking, shown, say, wait, stop, clear };
}

export type Speaker = ReturnType<typeof createSpeaker>;
