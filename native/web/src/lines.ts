// What a console shows of its stream: a line of JSON for each line of text.
import { createSignal } from "solid-js";
import type { PaperConsoleEntry } from "@mileniumhq/paperui";
import type { Wire } from "./screen";

/** As many as the native window keeps. See `CONSOLE_LINES` in native/paper/src/component.rs. */
const KEPT = 1000;

interface Line {
    type: "output" | "command" | "info" | "warn" | "error" | "clear";
    content: string;
}

export class Lines {
    readonly entries: () => PaperConsoleEntry[];
    private readonly set: (entries: PaperConsoleEntry[]) => void;
    private readonly text = new TextDecoder();
    /** The start of a line whose end hasn't come yet. */
    private rest = "";
    private next = 0;
    private undrawn = 0;

    constructor(
        private readonly stream: number,
        private readonly wire: Wire,
    ) {
        [this.entries, this.set] = createSignal<PaperConsoleEntry[]>([]);
        this.watch();
    }

    /** Asks for all there are. */
    watch() {
        this.rest = "";
        this.wire.message({ is: "watch", stream: this.stream });
    }

    print(bytes: Uint8Array) {
        if (!this.undrawn) {
            setTimeout(() => {
                this.wire.message({ is: "drawn", stream: this.stream, bytes: this.undrawn });
                this.undrawn = 0;
            }, 8);
        }
        this.undrawn += bytes.length;
        const whole = (this.rest + this.text.decode(bytes, { stream: true })).split("\n");
        this.rest = whole.pop()!;
        if (!whole.length) return;
        let entries = this.entries().slice();
        for (const { type, content } of whole.map((line) => JSON.parse(line) as Line)) {
            if (type === "clear") entries = [];
            else entries.push({ id: this.next++, type, content });
        }
        this.set(entries.slice(-KEPT));
    }

    dispose() {
        this.wire.message({ is: "unwatch", stream: this.stream });
    }
}
