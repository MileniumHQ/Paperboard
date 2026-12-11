// Every folder that is backed up, on any computer, and how that is going.
// One that was deleted, or whose disk isn't here, is listed too: here it can
// still be stopped.
import { For } from "solid-js";
import { PaperFlex, PaperList, PaperListItem } from "@mileniumhq/paperui";
import { parentOf } from "./lib/contract";
import { t } from "./lang";
import type { PlacedProtected, Places } from "./places";
import { protectedName, protectedNote, type ToProtect } from "./ProtectWindow";
import styles from "./Browser.module.css";

export default function ProtectedView(props: { places: Places; onOpen: (of: ToProtect) => void }) {
    /** where it is, when its name doesn't say */
    const where = (one: PlacedProtected) => {
        const place = props.places.find(one.placeKey);
        const at = one.path === "" ? [] : [place?.title ?? one.disk?.name ?? "", ...parentOf(one.path).split("/")].filter(Boolean);
        const computer = props.places.several() && (place?.kind ?? "") !== "own" ? props.places.computers().find(({ id }) => id === one.computer)?.name : undefined;
        return [computer, at.join(" › ")].filter(Boolean).join(" · ");
    };
    const open = (id: string) => {
        const one = props.places.protections().find((other) => other.id === id);
        if (one) props.onOpen({ computer: one.computer, place: one.place, placeKey: one.placeKey, path: one.path, name: protectedName(props.places, one) });
    };
    return (
        <PaperFlex direction="column" fullWidth fullHeight minHeight={0} class={styles.app}>
            <PaperList name="protected" fullWidth borderless buttons scrollable="y" aria-label={t("protected.label")} onValueChange={(id) => open(String(id))}>
                <For each={props.places.protections()}>
                    {(one) => (
                        <PaperListItem value={one.id} icon={one.last?.error ? "gpp_maybe" : "shield"} description={[where(one), props.places.find(one.placeKey)?.available ? protectedNote(one) : t("sidebar.notHere")]
.filter(Boolean).join(" · ")}>
                            {protectedName(props.places, one)}
                        </PaperListItem>
                    )}
                </For>
            </PaperList>
        </PaperFlex>
    );
}
