import { createSignal, onCleanup } from "solid-js";
import { haptic } from "@mileniumhq/paperui/headless";
import type { FaceController } from "../face/controller";
import { EXPRESSIONS, type Expression } from "../face/expressions";

// A line of speech is plain text with stage directions:
//   [happy]        change expression (after a short beat)
//   [bounce]       hop
//   [pause 600]    wait
//   **word**       bold
//   \n             line break inside the same bubble
// Each line swaps the bubble: the old one fades out before the new one types in. The whole line is laid out from
// its first letter, the part not typed yet invisible (`rest`), so a word never starts on one line and jumps to the
// next as it grows.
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

export function parse(line: string): Beat[] {
    const beats: Beat[] = [];
    let bold = false;
    for (const part of line.split(/(\[[^\]]+\]|\*\*|\n)/)) {
        if (!part) continue;
        if (part === "**") bold = !bold;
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

export function createSpeaker(face: FaceController) {
    const [segments, setSegments] = createSignal<Segment[]>([]);
    // what's left of the line being typed: laid out, not shown
    const [rest, setRest] = createSignal<Segment[]>([]);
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

    /** the first letter (or line break) of what's left, typed now */
    const consume = () =>
        setRest((r) => {
            const first = r[0];
            if (!first) return r;
            if (first.br || first.text.length <= 1) return r.slice(1);
            return [{ ...first, text: first.text.slice(1) }, ...r.slice(1)];
        });

    const append = (text: string, bold: boolean) =>
        setSegments((s) => {
            const last = s[s.length - 1];
            if (last && !last.br && last.bold === bold) return [...s.slice(0, -1), { ...last, text: last.text + text }];
            return [...s, { text, bold }];
        });

    /** All the lines at once, one paragraph each: what reduced motion reads. */
    const sayAtOnce = (lines: string[]) => {
        const all: Segment[] = [];
        lines.forEach((line, i) => {
            if (i > 0) all.push({ text: "", bold: false, br: true }, { text: "", bold: false, br: true });
            all.push(...lineSegments(line));
        });
        const faces = lines.flatMap((line) => parse(line)).filter((b): b is Extract<Beat, { kind: "face" }> => b.kind === "face");
        if (faces.length) face.express(faces[faces.length - 1]!.expression);
        setRest([]);
        setSegments(all);
        setShown(true);
        return true;
    };

    /** Speak the lines in order. Resolves true when finished, false if interrupted. */
    const say = async (lines: string[]): Promise<boolean> => {
        stop();
        if (reduced()) return sayAtOnce(lines);
        const gen = generation;
        setSpeaking(true);
        for (let li = 0; li < lines.length; li++) {
            if (segments().length > 0) {
                setShown(false);
                if (!(await sleep(SWAP_MS, gen))) return false;
            }
            setSegments([]);
            setRest(lineSegments(lines[li]!));
            setShown(true);
            for (const beat of parse(lines[li]!)) {
                if (beat.kind === "face") {
                    face.talk(false);
                    if (!(await sleep(BEFORE_FACE_MS, gen))) return false;
                    face.express(beat.expression);
                } else if (beat.kind === "bounce") face.bounce();
                else if (beat.kind === "pause") {
                    face.talk(false);
                    if (!(await sleep(beat.ms, gen))) return false;
                } else if (beat.kind === "br") {
                    setSegments((s) => [...s, { text: "", bold: false, br: true }]);
                    consume();
                } else {
                    face.talk(true);
                    let typed = 0;
                    for (const ch of beat.text) {
                        append(ch, beat.bold);
                        consume();
                        // spaces make no sound; the letters around them do
                        if (/\S/.test(ch) && ++typed % HAPTIC_EVERY === 0) haptic("typing");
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
        setShown(false);
        setSegments([]);
        setRest([]);
    };

    return { segments, rest, speaking, shown, say, wait, stop, clear };
}

export type Speaker = ReturnType<typeof createSpeaker>;
