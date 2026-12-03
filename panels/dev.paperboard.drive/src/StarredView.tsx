// The files and folders given a star, on every computer.
import { createMemo, createSignal, For, Show } from "solid-js";
import { PaperEmptyState, PaperFlex, PaperQuote, PaperText, type PaperFileViewSort } from "@mileniumhq/paperui";
import FoundView, { type Found, type FoundViewProps } from "./FoundView";
import type { Places } from "./places";
import ViewBar, { type ViewMode } from "./ViewBar";
import styles from "./Browser.module.css";

export default function StarredView(props: Pick<FoundViewProps, "downloads" | "clipboard" | "undo" | "onShow" | "mode" | "stars"> & { places: Places; onMode: (mode: ViewMode) => void }) {
    const [sort, setSort] = createSignal<PaperFileViewSort>({ key: "name", dir: 1 });
    const found = createMemo(() =>
        props.stars.items().flatMap(({ placeKey: key, entry }): Found[] => {
            const place = props.places.find(key);
            return place ? [{ place, entry: { ...entry } }] : [];
        }),
    );
    return (
        <PaperFlex direction="column" fullWidth fullHeight minHeight={0} class={styles.app}>
            <ViewBar crumbs={[{ path: "", label: "Starred" }]} onGo={() => {}} mode={props.mode} onMode={props.onMode} sort={sort()} onSort={setSort} />
            <Show when={props.stars.failed().length > 0}>
                <PaperFlex padding="half" fullWidth>
                    <PaperQuote variant="warning" icon="cloud_off" title="Some starred files can't be shown">
                        <For each={props.stars.failed()}>{({ why }) => <PaperText preset="body">{why}</PaperText>}</For>
                    </PaperQuote>
                </PaperFlex>
            </Show>
            <PaperFlex direction="column" flex minHeight={0}>
                <FoundView
                    label="Starred"
                    found={found()}
                    mode={props.mode}
                    sort={sort()}
                    onSort={setSort}
                    downloads={props.downloads}
                    clipboard={props.clipboard}
                    undo={props.undo}
                    stars={props.stars}
                    onShow={props.onShow}
                    empty={<Show when={!props.stars.loading()}><PaperEmptyState icon="star" title="Nothing starred" description="Star files and folders to find them here." /></Show>}
                />
            </PaperFlex>
        </PaperFlex>
    );
}
