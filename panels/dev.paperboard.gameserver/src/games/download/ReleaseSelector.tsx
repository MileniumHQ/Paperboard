import { For } from "solid-js";
import { PaperSelector, PaperSelectorItem } from "@mileniumhq/paperui";
import type { DownloadSoftware } from "./types";
import { t } from "../../lang";

/** A software's releases to pick one from, newest first, as setup and Versions list them. */
export default function ReleaseSelector(props: { software: DownloadSoftware; value: string; onChange(version: string): void }) {
    return (
        <PaperSelector name="downloadRelease" value={props.value} onValueChange={(value) => props.onChange(String(value))}>
            <For each={props.software.releases}>
                {(release, index) => (
                    <PaperSelectorItem
                        value={release.version}
                        description={index() === 0 ? <><strong>{t("games.download.release.latest")}</strong> {release.description}</> : release.description}
                    >
                        {props.software.label} {release.version}
                    </PaperSelectorItem>
                )}
            </For>
        </PaperSelector>
    );
}
