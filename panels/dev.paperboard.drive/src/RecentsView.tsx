// The files opened or brought in lately, on every computer.
import { createMemo, createSignal, For, Show } from "solid-js";
import { PaperEmptyState, PaperFlex, PaperQuote, PaperText, type PaperFileViewSort } from "@mileniumhq/paperui";
import { driveOn } from "./client";
import FoundView, { type Found, type FoundViewProps } from "./FoundView";
import type { Places } from "./places";
import { placeKey } from "./places";
import { createReadEverywhere } from "./trash";
import ViewBar, { type ViewMode } from "./ViewBar";
import styles from "./Browser.module.css";

export default function RecentsView(props: Pick<FoundViewProps, "downloads" | "clipboard" | "undo" | "stars" | "onShow" | "mode"> & { places: Places; onMode: (mode: ViewMode) => void }) {
    const [sort, setSort] = createSignal<PaperFileViewSort>({ key: "modified", dir: -1 });
    const recents = createReadEverywhere(
        props.places,
        async (computer) => (await driveOn(computer).calls.recents()).map((recent) => ({ ...recent, placeKey: placeKey(computer, recent.place), key: `${placeKey(computer, recent.place)}//${recent.entry.path}` })),
        (computer, changed) => {
            const { events, onChanged } = driveOn(computer);
            const off = [events.recentsChanged(changed), events.changed(changed), onChanged(changed)];
            return () => off.forEach((stop) => stop());
        },
    );
    const found = createMemo(() =>
        recents.items().flatMap(({ placeKey: key, entry, at }): Found[] => {
            const place = props.places.find(key);
            return place ? [{ place, entry: { ...entry }, at }] : [];
        }),
    );
    return (
        <PaperFlex direction="column" fullWidth fullHeight minHeight={0} class={styles.app}>
            <ViewBar crumbs={[{ path: "", label: "Recents" }]} onGo={() => {}} mode={props.mode} onMode={props.onMode} sort={sort()} onSort={setSort} dateLabel="Last opened" />
            <Show when={recents.failed().length > 0}>
                <PaperFlex padding="half" fullWidth>
                    <PaperQuote variant="warning" icon="cloud_off" title="Some recent files can't be shown">
                        <For each={recents.failed()}>{({ why }) => <PaperText preset="body">{why}</PaperText>}</For>
                    </PaperQuote>
                </PaperFlex>
            </Show>
            <PaperFlex direction="column" flex minHeight={0}>
                <FoundView
                    label="Recents"
                    found={found()}
                    mode={props.mode}
                    sort={sort()}
                    onSort={setSort}
                    dateLabel="Last opened"
                    downloads={props.downloads}
                    clipboard={props.clipboard}
                    undo={props.undo}
                    stars={props.stars}
                    onShow={props.onShow}
                    empty={<Show when={!recents.loading()}><PaperEmptyState icon="schedule" title="No recent files" description="Files you open or add show here." /></Show>}
                />
            </PaperFlex>
        </PaperFlex>
    );
}
