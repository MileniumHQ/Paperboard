// What a console shows of its file: a line of JSON for each line of text.
import { batch, createSignal, type Accessor } from "solid-js";
import type { PaperConsoleEntry } from "@mileniumhq/paperui";
import type { Files } from "./files";

/** As many as the native window keeps. See `CONSOLE_LINES` in packages/paper/src/component.rs. */
const KEPT = 10_000;

interface Line {
    type: "output" | "command" | "info" | "warn" | "error" | "clear";
    content: string;
}

export class Lines {
    readonly entries: Accessor<PaperConsoleEntry[]>;
    /** Whether anything came of its file yet. Until then it has the lines of the one before. */
    readonly isKnown: Accessor<boolean>;
    private readonly set: (entries: PaperConsoleEntry[]) => void;
    private readonly setKnown: (known: boolean) => void;
    private next = 0;
    private stop = () => {};

    constructor(private readonly files: Files) {
        [this.entries, this.set] = createSignal<PaperConsoleEntry[]>([]);
        [this.isKnown, this.setKnown] = createSignal(false);
    }

    show(file: string) {
        this.stop();
        let [rest, text] = ["", new TextDecoder()];
        this.setKnown(false);
        this.stop = this.files.fetch(file, {
            info: () => {
                [rest, text] = ["", new TextDecoder()];
                this.setKnown(false);
            },
            bytes: (bytes, taken) => {
                const whole = (rest + text.decode(bytes, { stream: true })).split("\n");
                rest = whole.pop()!;
                if (whole.length) this.hear(whole.map((line) => JSON.parse(line)));
                taken();
            },
            end: () => this.hear([]),
            failed: (why) => this.hear([{ type: "error", content: why }]),
        });
    }

    private hear(lines: Line[]) {
        let entries = this.isKnown() ? this.entries().slice() : [];
        for (const { type, content } of lines) {
            if (type === "clear") entries = [];
            else entries.push({ id: this.next++, type, content });
        }
        batch(() => {
            this.setKnown(true);
            this.set(entries.slice(-KEPT));
        });
    }

    dispose() {
        this.stop();
    }
}
