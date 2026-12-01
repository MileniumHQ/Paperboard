// What letting something go over a place or a folder does, wherever on the
// page that is: a file view, a part of its path, or a sidebar entry. Files
// from the device are uploaded; entries of one place move to another on the
// same disk and are copied to any other, as a desktop does; a backup is
// always copied. A name already taken is asked about first.
import { createSignal } from "solid-js";
import { showError, type PaperFileViewDrag, type PaperFileViewDrop, type PaperFileViewDropEffect } from "@mileniumhq/paperui";
import { backupsPanel, type Backups } from "./backups";
import { driveOn } from "./client";
import { backupRef } from "./lib/backupFiles";
import { baseOf } from "./lib/contract";
import type { PlaceView } from "./placeView";
import type { PlacedPlace, Places } from "./places";

type Entries = Extract<PaperFileViewDrop, { kind: "entries" }>;

/** Names already taken where something goes, waiting to hear what to do about them. */
export interface TakenQuestion {
    names: string[];
    effect: PaperFileViewDropEffect;
    to: PlacedPlace;
    drop: Entries;
}

export type Drops = ReturnType<typeof createDrops>;

export function createDrops(places: Places, backups: Backups, viewOf: (key: string) => PlaceView) {
    const [question, setQuestion] = createSignal<TakenQuestion | null>(null);
    /** the transfers this window began: what they bring is chosen when it lands */
    const begun = new Set<string>();

    const takes = (place: PlacedPlace | undefined): place is PlacedPlace => !!place && place.available && !place.away;

    function rule(drag: PaperFileViewDrag, key: string, asked: PaperFileViewDropEffect | null): PaperFileViewDropEffect | null {
        const to = places.find(key);
        if (!takes(to)) return null;
        if (backupsPanel(drag.from) !== null) return "copy";
        const from = places.find(drag.from);
        if (!takes(from)) return null;
        return asked ?? (from.computer === to.computer && from.volume !== undefined && from.volume === to.volume ? "move" : "copy");
    }

    async function bring(to: PlacedPlace, drop: Entries, exists?: "both" | "replace") {
        const from = places.find(drop.from);
        const what = drop.paths.length === 1 ? `“${baseOf(drop.paths[0])}”` : `${drop.paths.length} items`;
        try {
            if (!from) throw new Error("Where it was dragged from isn't in Drive anymore.");
            const { taken, id } = await driveOn(to.computer).calls.bring({
                place: to.id,
                folder: drop.folder,
                from: { computer: from.computer, place: from.id, paths: drop.paths },
                effect: drop.effect,
                ...(exists ? { exists } : {}),
            });
            if (id === null) setQuestion({ names: taken, effect: drop.effect, to, drop });
            else begun.add(id);
        } catch (err) {
            showError(`Couldn't ${drop.effect} ${what}`, err);
        }
    }

    async function bringBackups(to: PlacedPlace, panelId: string, drop: Entries) {
        const asked = backups.asked();
        const chosen = backups.at(panelId, drop.paths);
        if (!asked || chosen.length === 0) return;
        try {
            const { ids } = await driveOn(to.computer).calls.bringBackups({ place: to.id, folder: drop.folder, backups: chosen.map((backup) => backupRef(backup, asked, to.computer)) });
            for (const id of ids) begun.add(id);
        } catch (err) {
            showError(chosen.length === 1 ? `Couldn't copy “${chosen[0].name}”` : `Couldn't copy ${chosen.length} backups`, err);
        }
    }

    function drop(d: PaperFileViewDrop, key: string) {
        const to = places.find(key);
        if (!takes(to)) return;
        if (d.kind === "files") return viewOf(key).uploads.add(d.files, d.folder);
        const panelId = backupsPanel(d.from);
        void (panelId === null ? bring(to, d) : bringBackups(to, panelId, d));
    }

    return {
        rule,
        drop,
        question,
        /** what to do about the names that are taken; null leaves everything as it is */
        answer(exists: "both" | "replace" | null) {
            const asked = question();
            setQuestion(null);
            if (asked && exists) void bring(asked.to, asked.drop, exists);
        },
        /** whether this window began a transfer that has now arrived, told once */
        wasBegunHere: (id: string) => begun.delete(id),
    };
}
