// The files opened or brought in lately, on every computer.
import { createMemo, Show } from "solid-js";
import { PaperEmptyState } from "@mileniumhq/paperui";
import { driveOn } from "./client";
import type { Found } from "./FoundView";
import FoundPage, { type FoundPageProps } from "./FoundPage";
import type { Places } from "./places";
import { placeKey } from "./places";
import { createReadEverywhere } from "./trash";

export default function RecentsView(props: Pick<FoundPageProps, "downloads" | "clipboard" | "undo" | "stars" | "onShow" | "mode" | "onMode"> & { places: Places }) {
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
        <FoundPage
            {...props}
            label="Recents"
            found={found()}
            sort={{ key: "modified", dir: -1 }}
            dateLabel="Last opened"
            failed={recents.failed()}
            failedTitle="Some recent files can't be shown"
            empty={<Show when={!recents.loading()}><PaperEmptyState icon="schedule" title="No recent files" description="Files you open or add show here." /></Show>}
        />
    );
}
