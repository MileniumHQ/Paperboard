import styles from "./viewers.module.css";
import { Failure } from "./Failure";
import { Match, Show, Switch } from "solid-js";
import { PaperCode } from "../../PaperCode";
import { PaperLoader } from "../../PaperLoader";
import { PaperMarkdown } from "../../PaperMarkdown";
import { PaperText } from "../../PaperText";
import { PAPER_PREVIEW_TEXT_BYTES, previewLanguage } from "../kinds";
import { createTextRead } from "./read";
import { t } from "../../../lang";

/** Markdown on a page, and code and plain text in PaperCode, read up to the preview's cap. */
// the most of a file PaperCode highlights
const HIGHLIGHT_CHARS = 256 * 1024;

export function TextView(props: {
    src: string;
    name: string;
    kind: "markdown" | "code" | "text";
    language?: string;
    onError: (message: string) => void;
}) {
    const read = createTextRead(
        () => props.src,
        (message) => props.onError(t("preview.failed", { name: props.name, reason: message })),
    );
    // highlighting runs on the page's thread: past a few hundred kilobytes
    // (a minified bundle, a dump on one line) it would stall it, so the
    // whole of a big file shows plain
    const language = () =>
        (read.value()?.text.length ?? 0) > HIGHLIGHT_CHARS ? "text" : (props.language ?? (props.kind === "code" ? previewLanguage(props.name) : "text"));

    return (
        <Switch>
            <Match when={read.error()}>
                <Failure title={t("preview.failed", { name: props.name, reason: read.error()! })} />
            </Match>
            <Match when={!read.value()}>
                <PaperLoader class={styles.centered} loaderStatus="indeterminate" delay={150} label={t("preview.loading", { name: props.name })} />
            </Match>
            <Match when={props.kind === "markdown"}>
                <div class={`${styles.sheet} ${styles.document}`}>
                    <PaperMarkdown text={read.value()!.text} />
                    <Cut shown={read.value()!.cut} />
                </div>
            </Match>
            <Match when={true}>
                <div class={styles.code}>
                    <PaperCode block class={styles.codeBlock} language={language()}>
                        {read.value()!.text}
                    </PaperCode>
                    <Cut shown={read.value()!.cut} />
                </div>
            </Match>
        </Switch>
    );
}

export function Cut(props: { shown: boolean; rows?: string }) {
    return (
        <Show when={props.shown}>
            <PaperText size={2} color="text-subtle" class={styles.cut}>
                {props.rows ?? t("preview.text.cut", { size: PAPER_PREVIEW_TEXT_BYTES / 1024 / 1024 })}
            </PaperText>
        </Show>
    );
}
