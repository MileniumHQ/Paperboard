// What letting something go over a place or a folder does, wherever on the
// page that is: a file view, a part of its path, or a sidebar entry. Files
// from the device are uploaded; entries of one place move to another on the
// same disk and are copied to any other, as a desktop does; a backup is
// always copied. A name already taken is asked about first. What this window
// began is chosen where it lands, and can be undone.
import { createSignal } from "solid-js";
import { showError, showToast, type PaperFileViewDrag, type PaperFileViewDrop, type PaperFileViewDropEffect } from "@mileniumhq/paperui";
import { backupsPanel, type Backups } from "./backups";
import { createBegun } from "./begun";
import { driveOn } from "./client";
import { backupRef } from "./lib/backupFiles";
import type { Clipboard } from "./clipboard";
import { t } from "./lang";
import { baseOf, outermost, parentOf, shortName, type Version } from "./lib/contract";
import type { PlaceView } from "./placeView";
import { type PlacedPlace, type Places } from "./places";
import type { Undo } from "./undo";

type Entries = Extract<PaperFileViewDrop, { kind: "entries" }>;

/** Names already taken where something goes, waiting to hear what to do about them. */
export interface TakenQuestion {
    names: string[];
    effect: PaperFileViewDropEffect;
    to: PlacedPlace;
    drop: Entries;
}

export type Drops = ReturnType<typeof createDrops>;

/** Some files, as a sentence about them names them: one by its name, more by how many. */
export const what = (names: readonly string[]) => (names.length === 1 ? t("files.named", { name: shortName(names[0]!) }) : t("files.items", { count: names.length }));

/** Puts files of a place in its trash; says why not when the place can't keep them. */
export async function trash(place: PlacedPlace, paths: readonly string[], undo: Undo): Promise<{ cannot: string | null }> {
    const gone = outermost(paths);
    const items = what(gone.map(baseOf));
    const { calls } = driveOn(place.computer);
    const { ids, cannot } = await calls.trash({ place: place.id, paths: [...gone] });
    if (cannot !== null) return { cannot };
    const back = undo.add(t("undo.trash", { what: items }), async () => {
        await calls.putBack({ place: place.id, ids });
    });
    showToast({ title: t("files.trashed", { what: items }), icon: "delete", action: { label: t("common.undo"), onClick: back } });
    return { cannot: null };
}

export function createDrops(places: Places, backups: Backups, viewOf: (key: string) => PlaceView, undo: Undo, clipboard: Clipboard) {
    const [question, setQuestion] = createSignal<TakenQuestion | null>(null);
    /** the transfers this window began: what each brought */
    const begun = createBegun<{ paths: readonly string[]; linksLeft: number }>();
    const begin = (id: string, over: (landed: readonly string[]) => void) =>
        begun.begin(id, ({ paths, linksLeft }) => {
            over(paths);
            if (linksLeft === 0) return;
            showToast({
                title: t("files.linksLeft", { count: linksLeft }),
                message: t("files.linksLeftNote"),
                icon: "link_off",
                variant: "warning",
            });
        });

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
        const paths = outermost(drop.paths);
        const items = what(paths.map(baseOf));
        try {
            if (!from) throw new Error(t("files.fromGone"));
            const { taken, id } = await driveOn(to.computer).calls.bring({
                place: to.id,
                folder: drop.folder,
                from: { computer: from.computer, place: from.id, paths: [...paths] },
                effect: drop.effect,
                ...(exists ? { exists } : {}),
            });
            if (id === null) setQuestion({ names: taken, effect: drop.effect, to, drop });
            else begin(id, (landed) => {
                void viewOf(to.key).landed(landed);
                undo.add(drop.effect === "move" ? t("undo.move", { what: items }) : t("undo.copy", { what: items }), () => (drop.effect === "move" ? moveBack(from, to, paths, landed) : unmake(to, landed)));
            });
        } catch (err) {
            showError(drop.effect === "move" ? t("files.moveFailed", { what: items }) : t("files.copyFailed", { what: items }), err);
        }
    }

    async function unmake(place: PlacedPlace, paths: readonly string[]) {
        const { cannot } = await driveOn(place.computer).calls.trash({ place: place.id, paths: [...paths] });
        if (cannot !== null) throw new Error(t("undo.cannotTrash", { why: cannot }));
    }

    /** Moves what landed back to the folders it was in. */
    async function moveBack(from: PlacedPlace, to: PlacedPlace, was: readonly string[], landed: readonly string[]) {
        for (const folder of new Set(was.map(parentOf))) {
            const paths = landed.filter((_, i) => parentOf(was[i]) === folder);
            await driveOn(from.computer).calls.bring({ place: from.id, folder, from: { computer: to.computer, place: to.id, paths }, effect: "move", exists: "both" });
        }
    }

    async function bringBackups(to: PlacedPlace, panelId: string, drop: Entries) {
        const asked = backups.asked();
        const chosen = backups.at(panelId, drop.paths);
        if (!asked || chosen.length === 0) return;
        try {
            const { id } = await driveOn(to.computer).calls.bringBackups({ place: to.id, folder: drop.folder, backups: chosen.map((backup) => backupRef(backup, asked, to.computer)) });
            begin(id, (landed) => void viewOf(to.key).landed(landed));
        } catch (err) {
            showError(chosen.length === 1 ? t("files.copyFailed", { what: t("files.named", { name: shortName(chosen[0].name) }) }) : t("backups.copyFailed", { count: chosen.length }), err);
        }
    }

    function drop(d: PaperFileViewDrop, key: string) {
        const to = places.find(key);
        if (!takes(to)) return;
        if (d.kind === "files") return void viewOf(key).upload(d, d.folder);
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
        /** A transfer of a computer's arrived. */
        arrived: ({ id, paths, linksLeft }: { id: string; paths: string[]; linksLeft: number }) => begun.over(id, { paths, linksLeft }),
        /** Puts files of an earlier version in a folder: in place of what's there, or beside it. */
        async restore(to: PlacedPlace, folder: string, version: Version, paths: readonly string[], exists: "both" | "replace") {
            const items = what(paths.map(baseOf));
            try {
                const { id } = await driveOn(to.computer).calls.bringVersion({ place: to.id, folder, version, paths: [...paths], exists });
                begin(id, (landed) => {
                    void viewOf(to.key).landed(landed);
                    showToast({ title: t("files.restored", { what: items }), message: exists === "replace" ? t("files.restoredKept") : undefined, icon: "history", variant: "success" });
                });
            } catch (err) {
                showError(t("files.restoreFailed", { what: items }), err);
            }
        },
        /** Pastes what was copied or cut into a folder. */
        paste(key: string, folder: string) {
            const clip = clipboard.clip();
            const to = places.find(key);
            if (!clip || !takes(to)) return;
            const paths = clip.effect === "move" && clip.from === key ? clip.paths.filter((p) => parentOf(p) !== folder) : clip.paths;
            // what was cut is there once
            if (clip.effect === "move") clipboard.clear();
            if (paths.length > 0) void bring(to, { kind: "entries", from: clip.from, paths: [...paths], folder, effect: clip.effect });
        },
        /** Makes a copy of each beside it. */
        duplicate(key: string, paths: readonly string[]) {
            const to = places.find(key);
            if (!takes(to)) return;
            const outer = outermost(paths);
            for (const folder of new Set(outer.map(parentOf))) void bring(to, { kind: "entries", from: key, paths: outer.filter((p) => parentOf(p) === folder), folder, effect: "copy" });
        },
    };
}
