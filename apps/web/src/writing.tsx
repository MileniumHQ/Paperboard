// A text that's written in where it's shown. See packages/paperui-native/src/files/preview/writing.rs.
import { PaperButton, PaperEditor, PaperFlex, PaperIcon, PaperModal, PaperQuote, PaperText, previewKind, previewLanguage } from "@mileniumhq/paperui";
import { batch, createSignal, onCleanup, Show } from "solid-js";
import { whole, type Files } from "./files";
import type { Ref } from "./listing";
import type { View } from "./view";
import { say } from "./words";

/** The largest text that's written in, in bytes. */
const MOST = 2 * 1024 * 1024;
/** A file that something writes to all the time is read no more often than this. */
const AGAIN = 1000;

const words = (key: string, values?: Record<string, string>) => say("paperui", `files.preview.${key}`, values);

/** Whether it could be one. Of a kind that isn't known, that can only be seen in it. */
export function isWritten(name: string, size = Infinity): boolean {
    const kind = previewKind(name);
    return size <= MOST && (kind === null || kind === "text" || kind === "code" || kind === "markdown");
}

export interface Contents {
    bytes: Blob;
    text: string;
    /** It begins with what some programs of Windows put there. */
    marked: boolean;
    /** Its lines end as on Windows. */
    returns: boolean;
}

/** What a file says, if it's text. */
export async function read(bytes: Blob): Promise<Contents | undefined> {
    let text;
    try {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await bytes.arrayBuffer());
    } catch {
        // quiet: it isn't text, and is shown as what it is
        return;
    }
    if (text.includes("\0")) return;
    const marked = text.startsWith("\uFEFF");
    return { bytes, text: text.slice(marked ? 1 : 0).replaceAll("\r\n", "\n"), marked, returns: text.includes("\r\n") };
}

/** What a file is with this text in it, which it was `own` before. */
export function written(own: Contents, text: string): Blob {
    const lines = own.returns ? text.replaceAll("\n", "\r\n") : text;
    return new Blob([own.marked ? `\uFEFF${lines}` : lines]);
}

async function isSame(one: Blob, other: Blob): Promise<boolean> {
    if (one.size !== other.size) return false;
    const [a, b] = await Promise.all([one, other].map(async (blob) => new Uint8Array(await blob.arrayBuffer())));
    return a.every((byte, at) => byte === b[at]);
}

export class Writing {
    private readonly own;
    private readonly now;
    private readonly changes = createSignal(false);
    private readonly saves = createSignal(false);
    private readonly asks = createSignal<() => void>();
    /** Where someone goes once it's saved. */
    private after?: () => void;
    private checking?: ReturnType<typeof setTimeout>;
    private again = false;
    private readonly gone = new AbortController();

    /** Nothing when the file isn't text. */
    static async of(view: View, file: string, ref: Ref, on: unknown, bytes: Blob): Promise<Writing | undefined> {
        const own = await read(bytes);
        return own && new Writing(view, file, ref, on, own);
    }

    private constructor(
        private readonly view: View,
        private readonly file: string,
        private readonly ref: Ref,
        private readonly on: unknown,
        own: Contents,
    ) {
        this.own = createSignal(own);
        this.now = createSignal(own.text);
    }

    private get files(): Files {
        return this.view.files;
    }

    text = () => this.now[0]();
    isDirty = () => this.now[0]() !== this.own[0]().text;
    isSaving = () => this.saves[0]();
    /** Someone else changed it since. */
    isChanged = () => this.changes[0]();
    /** What someone who has changes is asked about: to go there. */
    asked = () => this.asks[0]();

    write(text: string) {
        this.now[1](text);
        this.files.unsaved = this.isDirty();
    }

    async save(after?: () => void) {
        this.after = after ?? this.after;
        if (this.isSaving() || !this.isDirty()) return;
        this.saves[1](true);
        const [own, text] = [this.own[0](), this.text()];
        const bytes = written(own, text);
        const { offered, done } = this.files.change([bytes, own.bytes]);
        this.view.act(this.on, { file: this.ref, offered });
        const saved = (await done) === undefined;
        const go = this.after;
        this.after = undefined;
        batch(() => {
            this.saves[1](false);
            if (!saved) return;
            this.own[1]({ ...own, bytes, text });
            this.changes[1](false);
        });
        this.files.unsaved = this.isDirty() && !this.gone.signal.aborted;
        if (saved && !this.gone.signal.aborted) go?.();
    }

    /** Goes there, unless there are changes: then that's asked first. */
    leave(to: () => void) {
        if (!this.isDirty()) return to();
        if (this.isSaving()) this.after = to;
        else this.asks[1](() => to);
    }

    answer(save: boolean | undefined) {
        const to = this.asked();
        this.asks[1]();
        if (save) void this.save(to);
        else if (save === false) to?.();
    }

    /** The list says something else of the file. */
    renew() {
        if (this.checking) {
            this.again = true;
            return;
        }
        this.checking = setTimeout(() => {
            this.checking = undefined;
            if (!this.again) return;
            this.again = false;
            this.renew();
        }, AGAIN);
        whole(this.files, this.file, "", this.gone.signal).then(
            (bytes) => this.isNow(bytes),
            // quiet: saving it says what's wrong
            () => {},
        );
    }

    private async isNow(bytes: Blob) {
        const was = this.own[0]();
        if (await isSame(was.bytes, bytes)) return;
        const own = await read(bytes);
        // It was saved or left by now
        if (this.isSaving() || this.own[0]() !== was || this.gone.signal.aborted) return;
        const dirty = this.isDirty();
        batch(() => {
            // Something that isn't text anymore can only be replaced
            this.own[1](own ?? { ...was, bytes, text: "" });
            if (!dirty && own) this.now[1](own.text);
            else this.changes[1](this.isDirty() || !own);
        });
        this.files.unsaved = this.isDirty();
    }

    dispose() {
        clearTimeout(this.checking);
        this.gone.abort();
        this.files.unsaved = false;
    }
}

export function SaveButton(props: { writing: Writing }) {
    return (
        <PaperButton size="small" variant="primary" disabled={props.writing.isSaving() || !props.writing.isDirty()} onClick={() => void props.writing.save()}>
            <PaperIcon symbol="save" />
            {words("save")}
        </PaperButton>
    );
}

export function Editor(props: { writing: Writing; name: string; onAgain: () => void }) {
    // Also when something else in the preview has the keyboard
    const onKey = (event: KeyboardEvent) => {
        if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "s" || event.defaultPrevented) return;
        event.preventDefault();
        if (!props.writing.asked()) void props.writing.save();
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
    return (
        <PaperFlex direction="column" gap="half" flex minHeight={0}>
            <Show when={props.writing.isChanged()}>
                <PaperQuote variant="warning" role="status">
                    <PaperFlex direction="column" gap="half" align="start">
                        <PaperText>{words("changed")}</PaperText>
                        <PaperButton size="small" onClick={() => props.onAgain()}>
                            <PaperIcon symbol="refresh" />
                            {words("loadAgain")}
                        </PaperButton>
                    </PaperFlex>
                </PaperQuote>
            </Show>
            <PaperEditor
                aria-label={props.name}
                value={props.writing.text()}
                onChange={(text) => props.writing.write(text)}
                onSave={() => void props.writing.save()}
                language={previewLanguage(props.name)}
                wrap
            />
        </PaperFlex>
    );
}

/** What to do with changes, when someone leaves them. */
export function Unsaved(props: { writing?: Writing; name: string }) {
    return (
        <PaperModal
            open={!!props.writing?.asked()}
            title={words("unsaved")}
            icon={<PaperIcon symbol="save" />}
            size="small"
            onClose={() => props.writing?.answer(undefined)}
            footer={
                <>
                    <PaperButton variant="danger" onClick={() => props.writing?.answer(false)}>
                        {words("dontSave")}
                    </PaperButton>
                    <PaperButton variant="primary" onClick={() => props.writing?.answer(true)}>
                        {words("save")}
                    </PaperButton>
                </>
            }
        >
            <PaperText>{words("willBeLost", { name: props.name })}</PaperText>
        </PaperModal>
    );
}
