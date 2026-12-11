// Saving files of a place on this device: one file as it is, and anything
// more as one zip, which the computer it is on packs first.
import { showError, showToast } from "@mileniumhq/paperui";
import { onComputer } from "@mileniumhq/paperapi";
import { createBegun } from "./begun";
import { driveOn } from "./client";
import { outermost, PANEL_ID, shortName } from "./lib/contract";
import { what } from "./drops";
import { t } from "./lang";
import type { PlacedPlace } from "./places";

type Wanted = { path: string; name: string; kind: "file" | "folder" };
type Packed = { path: string; name: string };

export type Downloads = ReturnType<typeof createDownloads>;

export function createDownloads() {
    const packing = createBegun<Packed>();

    async function save(computer: string, path: string, name: string, onComputerItself: boolean) {
        try {
            const result = await onComputer(computer).files.exportFile(path, PANEL_ID, { suggestedName: name, onComputer: onComputerItself });
            if (result.status === "exported") showToast({ title: t("files.downloaded", { name: shortName(name) }), icon: "download", variant: "success" });
        } catch (err) {
            showError(t("files.downloadFailed", { what: t("files.named", { name: shortName(name) }) }), err);
        }
    }

    return {
        async download(place: PlacedPlace, wanted: readonly Wanted[]) {
            const outer = outermost(wanted.map(({ path }) => path));
            const items = wanted.filter(({ path }) => outer.includes(path));
            const [first] = items;
            if (!first) return;
            // by where it is on the computer: every place's files save the same way
            if (items.length === 1 && first.kind === "file") return save(place.computer, `${place.location.replace(/[\\/]+$/, "")}/${first.path}`, first.name, true);
            try {
                const { id } = await driveOn(place.computer).calls.zip({ place: place.id, paths: items.map(({ path }) => path) });
                packing.begin(id, ({ path, name }) => void save(place.computer, path, name, false));
            } catch (err) {
                showError(t("files.downloadFailed", { what: what(items.map(({ name }) => name)) }), err);
            }
        },
        packed: ({ id, path, name }: Packed & { id: string }) => packing.over(id, { path, name }),
    };
}
