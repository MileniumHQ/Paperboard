// A sidebar entry that gathers files from every computer, such as Recents
// or Starred: its bar, what couldn't be read, and the files.
import { createSignal, For, Show, untrack, type JSX } from "solid-js";
import { PaperFlex, PaperQuote, PaperText, type PaperFileViewSort } from "@mileniumhq/paperui";
import FoundView, { type Found, type FoundViewProps } from "./FoundView";
import ViewBar, { type ViewMode } from "./ViewBar";
import styles from "./Browser.module.css";

export interface FoundPageProps extends Pick<FoundViewProps, "downloads" | "clipboard" | "undo" | "stars" | "onShow" | "mode" | "dateLabel"> {
    label: string;
    found: readonly Found[];
    /** what it's sorted by until someone changes it */
    sort: PaperFileViewSort;
    /** the computers it couldn't be read from, and why */
    failed: readonly { why: string }[];
    failedTitle: string;
    empty: JSX.Element;
    onMode: (mode: ViewMode) => void;
}

export default function FoundPage(props: FoundPageProps) {
    // the first sort only: it's the viewer's after that
    const [sort, setSort] = createSignal<PaperFileViewSort>(untrack(() => props.sort));
    return (
        <PaperFlex direction="column" fullWidth fullHeight minHeight={0} class={styles.app}>
            <ViewBar crumbs={[{ path: "", label: props.label }]} onGo={() => {}} mode={props.mode} onMode={props.onMode} sort={sort()} onSort={setSort} dateLabel={props.dateLabel} />
            <Show when={props.failed.length > 0}>
                <PaperFlex padding="half" fullWidth>
                    <PaperQuote variant="warning" icon="cloud_off" title={props.failedTitle}>
                        <For each={props.failed}>{({ why }) => <PaperText preset="body">{why}</PaperText>}</For>
                    </PaperQuote>
                </PaperFlex>
            </Show>
            <PaperFlex direction="column" flex minHeight={0}>
                <FoundView
                    label={props.label}
                    found={props.found}
                    mode={props.mode}
                    sort={sort()}
                    onSort={setSort}
                    dateLabel={props.dateLabel}
                    downloads={props.downloads}
                    clipboard={props.clipboard}
                    undo={props.undo}
                    stars={props.stars}
                    onShow={props.onShow}
                    empty={props.empty}
                />
            </PaperFlex>
        </PaperFlex>
    );
}
