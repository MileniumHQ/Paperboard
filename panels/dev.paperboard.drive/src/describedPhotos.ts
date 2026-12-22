// Search by description, for every computer at once: each has its own photos
// described, by the same model, so what they find goes in one list. It's on
// or off for all of them; a computer that was away learns it once it's back.
import { batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { currentLanguage } from "@mileniumhq/paperapi/strings";
import { showError } from "@mileniumhq/paperui";
import { driveOn } from "./client";
import { t } from "./lang";
import type { DescriptionSearch } from "./lib/contract";
import { relevant } from "./lib/relevant";
import { photoKey, type PhotoHere } from "./photos";
import { placeKey, type Places } from "./places";

/** a pause in typing this long begins it */
const TYPED_MS = 300;

export type DescribedPhotos = ReturnType<typeof createDescribedPhotos>;

export function createDescribedPhotos(places: Places, timeline: () => readonly PhotoHere[]) {
    const nameOf = (id: string) => places.computers().find((computer) => computer.id === id)?.name ?? t("common.aComputer");
    const failure = (id: string, why: unknown) => t("common.computerFailed", { computer: nameOf(id), error: why instanceof Error ? why.message : String(why) });

    // ---------------------------------------------------------------- on or off
    const each = createMemo(() => {
        const reachable = new Set(places.reachable());
        return places.computers().flatMap(({ id, state }) => (reachable.has(id) && state?.descriptionSearch ? [{ id, is: state.descriptionSearch }] : []));
    });
    /** what was just chosen here, until the computers say the same */
    const [chosen, setChosen] = createSignal<Pick<DescriptionSearch, "on" | "changed"> | null>(null);
    const setting = createMemo(() => [chosen(), ...each().map(({ is }) => is)].reduce<Pick<DescriptionSearch, "on" | "changed">>((last, one) => (one && one.changed > last.changed ? one : last), { on: false, changed: 0 }));
    async function set(on: boolean) {
        const next = { on, changed: Math.max(Date.now(), setting().changed + 1) };
        setChosen(next);
        const told = await Promise.allSettled(places.reachable().map((id) => driveOn(id).calls.descriptionSearchSet(next)));
        const failed = told.find((one) => one.status === "rejected");
        if (!failed) return;
        // the ones that heard it tell the rest later; with none, nothing changed
        if (told.every((one) => one.status === "rejected") && chosen() === next) setChosen(null);
        showError(on ? t("describe.onFailed") : t("describe.offFailed"), failed.reason);
    }
    // one that was away when it changed is told now
    const behind = createMemo(() => (chosen() && !each().some(({ is }) => is.changed >= chosen()!.changed) ? "" : each().flatMap(({ id, is }) => (is.changed < setting().changed ? [id] : [])).join("\n")));
    createEffect(
        on(behind, (ids) => {
            const { on, changed } = setting();
            for (const id of ids.split("\n").filter(Boolean)) {
                driveOn(id)
                    .calls.descriptionSearchSet({ on, changed })
                    .catch((err: unknown) => showError(on ? t("describe.onFailed") : t("describe.offFailed"), err));
            }
        }),
    );

    /** How far the computers are; null once each is done. */
    const progress = createMemo(() => {
        if (!setting().on) return null;
        const sum = (step: DescriptionSearch["step"][]) => each().filter(({ is }) => step.includes(is.step)).reduce((so, { is }) => ({ done: so.done + is.done, total: so.total + is.total }), { done: 0, total: 0 });
        const downloading = sum(["downloading"]);
        if (downloading.total > 0) return t("describe.downloading", { percent: Math.floor((downloading.done / downloading.total) * 100) });
        if (!each().some(({ is }) => is.step === "describing")) return null;
        const { done, total } = sum(["describing", "ready"]);
        return t("describe.describing", { done: done.toLocaleString(currentLanguage()), count: total });
    });
    const failed = createMemo(() => (setting().on ? each().flatMap(({ id, is }) => (is.step === "failed" ? [{ id, why: failure(id, is.error) }] : [])) : []));

    // ---------------------------------------------------------------- finding
    const [query, setQuery] = createSignal("");
    const words = createMemo(() => query().trim());
    const [searching, setSearching] = createSignal(false);
    const [scores, setScores] = createSignal<ReadonlyMap<string, number>>(new Map());
    const [unasked, setUnasked] = createSignal<readonly string[]>([]);

    async function find(asked: string, isOver: () => boolean) {
        const computers = places.reachable();
        const answers = await Promise.allSettled(computers.map((id) => driveOn(id).calls.photosDescribed({ words: asked })));
        if (isOver()) return;
        const found = answers.flatMap((answer, i) => (answer.status === "fulfilled" ? answer.value.map(({ place, path, score }) => ({ key: photoKey(placeKey(computers[i]!, place), path), score })) : []));
        batch(() => {
            setSearching(false);
            setScores(new Map(relevant(found).map(({ key, score }) => [key, score])));
            setUnasked(answers.flatMap((answer, i) => (answer.status === "rejected" ? [failure(computers[i]!, answer.reason)] : [])));
        });
    }
    const wanted = createMemo(() => (setting().on ? words() : ""));
    const steps = createMemo(() => each().map(({ id, is }) => `${id} ${is.step}`).join("\n"));
    // asked again as a computer comes or goes, or is done with its photos: what was found shows until then
    createEffect(
        on(
            [wanted, steps],
            ([asked], before) => {
                if (asked === "") {
                    batch(() => {
                        setSearching(false);
                        setScores(new Map());
                        setUnasked([]);
                    });
                    return;
                }
                if (asked !== before?.[0]) setSearching(true);
                let over = false;
                const timer = setTimeout(() => void find(asked, () => over), TYPED_MS);
                onCleanup(() => {
                    over = true;
                    clearTimeout(timer);
                });
            },
        ),
    );
    const found = createMemo(() => {
        const by = scores();
        return by.size === 0 ? [] : timeline().filter(({ key }) => by.has(key)).sort((a, b) => by.get(b.key)! - by.get(a.key)!);
    });

    return {
        on: () => setting().on,
        turnOn: () => void set(true),
        turnOff: () => void set(false),
        progress,
        failed,
        /** Has a computer that failed try again. */
        retry: (id: string) => void driveOn(id).calls.photosLook().catch((err: unknown) => showError(t("photos.lookFailed"), err)),
        query,
        setQuery,
        /** there are words to look for */
        active: () => setting().on && words() !== "",
        searching,
        /** the nearest to the words first */
        found,
        unasked,
    };
}
