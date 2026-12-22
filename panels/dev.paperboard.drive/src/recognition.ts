// Recognizing what's in photos (people, pets, and anything a search
// describes), for every computer at once: each looks at its own, with the
// same models. It's on or off for all of them; a computer that was away
// learns it once it's back.
import { createEffect, createMemo, createSignal, on } from "solid-js";
import { currentLanguage } from "@mileniumhq/paperapi/strings";
import { showError } from "@mileniumhq/paperui";
import { driveOn } from "./client";
import { t } from "./lang";
import type { Recognition } from "./lib/contract";
import type { Places } from "./places";

export type RecognitionHere = ReturnType<typeof createRecognition>;

export function createRecognition(places: Places) {
    const nameOf = (id: string) => places.computers().find((computer) => computer.id === id)?.name ?? t("common.aComputer");
    const failure = (id: string, why: unknown) => t("common.computerFailed", { computer: nameOf(id), error: why instanceof Error ? why.message : String(why) });

    // ---------------------------------------------------------------- on or off
    const each = createMemo(() => {
        const reachable = new Set(places.reachable());
        return places.computers().flatMap(({ id, state }) => (reachable.has(id) && state?.recognition ? [{ id, is: state.recognition }] : []));
    });
    /** what was just chosen here, until the computers say the same */
    const [chosen, setChosen] = createSignal<Pick<Recognition, "on" | "changed"> | null>(null);
    const setting = createMemo(() => [chosen(), ...each().map(({ is }) => is)].reduce<Pick<Recognition, "on" | "changed">>((last, one) => (one && one.changed > last.changed ? one : last), { on: false, changed: 0 }));
    async function set(on: boolean) {
        const next = { on, changed: Math.max(Date.now(), setting().changed + 1) };
        setChosen(next);
        const told = await Promise.allSettled(places.reachable().map((id) => driveOn(id).calls.recognitionSet(next)));
        const failed = told.find((one) => one.status === "rejected");
        if (!failed) return;
        // the ones that heard it tell the rest later; with none, nothing changed
        if (told.every((one) => one.status === "rejected") && chosen() === next) setChosen(null);
        showError(on ? t("recognize.onFailed") : t("recognize.offFailed"), failed.reason);
    }
    // one that was away when it changed is told now
    const behind = createMemo(() => (chosen() && !each().some(({ is }) => is.changed >= chosen()!.changed) ? "" : each().flatMap(({ id, is }) => (is.changed < setting().changed ? [id] : [])).join("\n")));
    createEffect(
        on(behind, (ids) => {
            const { on, changed } = setting();
            for (const id of ids.split("\n").filter(Boolean)) {
                driveOn(id)
                    .calls.recognitionSet({ on, changed })
                    .catch((err: unknown) => showError(on ? t("recognize.onFailed") : t("recognize.offFailed"), err));
            }
        }),
    );

    /** How far the computers are; null once each is done. */
    const progress = createMemo((): { text: string; percent: number } | null => {
        if (!setting().on) return null;
        const sum = (step: Recognition["step"][]) => each().filter(({ is }) => step.includes(is.step)).reduce((so, { is }) => ({ done: so.done + is.done, total: so.total + is.total }), { done: 0, total: 0 });
        const percentOf = ({ done, total }: { done: number; total: number }) => Math.floor((done / total) * 100);
        const downloading = sum(["downloading"]);
        if (downloading.total > 0) return { text: t("recognize.downloading", { percent: percentOf(downloading) }), percent: percentOf(downloading) };
        if (!each().some(({ is }) => is.step === "looking")) return null;
        const looked = sum(["looking", "ready"]);
        return { text: t("recognize.looking", { done: looked.done.toLocaleString(currentLanguage()), count: looked.total }), percent: percentOf(looked) };
    });
    const failed = createMemo(() => (setting().on ? each().flatMap(({ id, is }) => (is.step === "failed" ? [{ id, why: failure(id, is.error) }] : [])) : []));

    return {
        on: () => setting().on,
        turnOn: () => void set(true),
        turnOff: () => void set(false),
        /** what a computer failed at, for people */
        failure,
        progress,
        failed,
        /** Has the computers that failed try again. */
        retry: () => failed().forEach(({ id }) => void driveOn(id).calls.photosLook().catch((err: unknown) => showError(t("photos.lookFailed"), err))),
        /** says how far each computer is: a new text whenever one has begun or is done */
        steps: createMemo(() => each().map(({ id, is }) => `${id} ${is.on} ${is.step}`).join("\n")),
    };
}
