// The files and folders given a star, on every computer.
import { createMemo, Show } from "solid-js";
import { PaperEmptyState } from "@mileniumhq/paperui";
import type { Found } from "./FoundView";
import FoundPage, { type FoundPageProps } from "./FoundPage";
import { t } from "./lang";
import type { Places } from "./places";

export default function StarredView(props: Pick<FoundPageProps, "downloads" | "clipboard" | "undo" | "stars" | "onShow" | "mode" | "onMode"> & { places: Places }) {
    const found = createMemo(() =>
        props.stars.items().flatMap(({ placeKey: key, entry }): Found[] => {
            const place = props.places.find(key);
            return place ? [{ place, entry: { ...entry } }] : [];
        }),
    );
    return (
        <FoundPage
            {...props}
            label={t("sidebar.starred")}
            found={found()}
            sort={{ key: "name", dir: 1 }}
            failed={props.stars.failed()}
            failedTitle={t("starred.failed")}
            empty={<Show when={!props.stars.loading()}><PaperEmptyState icon="star" title={t("starred.empty")} description={t("starred.emptyNote")} /></Show>}
        />
    );
}
