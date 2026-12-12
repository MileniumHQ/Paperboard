// The files opened or brought in lately, on every computer.
import { createMemo, Show } from "solid-js";
import { PaperEmptyState } from "@mileniumhq/paperui";
import { driveOn } from "./client";
import type { Found } from "./FoundView";
import FoundPage, { type FoundPageProps } from "./FoundPage";
import type { Places } from "./places";
import { t } from "./lang";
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
            label={t("sidebar.recents")}
            found={found()}
            sort={{ key: "modified", dir: -1 }}
            dateLabel={t("recents.date")}
            failed={recents.failed()}
            failedTitle={t("recents.failed")}
            empty={<Show when={!recents.loading()}><PaperEmptyState icon="schedule" title={t("recents.empty")} description={t("recents.emptyNote")} /></Show>}
        />
    );
}
