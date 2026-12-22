// What is in the trash of every computer that can be asked.
import { createEffect, createMemo, on, onCleanup } from "solid-js";
import { createRead } from "@mileniumhq/paperui";
import { driveOn } from "./client";
import type { Trashed } from "./lib/contract";
import type { Places } from "./places";
import { placeKey } from "./places";
import { t } from "./lang";

export interface TrashedHere extends Trashed {
    /** what it is known by here */
    key: string;
    computer: string;
}

/** Reads something of every computer that can be asked, once it's `wanted`, and again when one says it changed. */
export function createReadEverywhere<T extends { key: string }>(places: Places, read: (computer: string) => Promise<T[]>, onChanged: (computer: string, changed: () => void) => () => void, wanted: () => boolean = () => true) {
    const reachable = createMemo(() => places.reachable().join("\n"));
    const all = createRead(
        async (ids: string) => {
            const computers = ids.split("\n");
            const answers = await Promise.allSettled(computers.map(read));
            const nameOf = (id: string) => places.computers().find((computer) => computer.id === id)?.name ?? t("common.aComputer");
            return {
                items: answers.flatMap((answer) => (answer.status === "fulfilled" ? answer.value : [])),
                failed: answers.flatMap((answer, i) => (answer.status === "fulfilled" ? [] : [{ key: computers[i]!, why: t("common.computerFailed", { computer: nameOf(computers[i]!), error: answer.reason instanceof Error ? answer.reason.message : String(answer.reason) }) }])),
            };
        },
        { source: () => (wanted() && reachable()) || null, key: "key" },
    );
    createEffect(
        on(reachable, (ids) => {
            for (const id of ids.split("\n").filter(Boolean)) onCleanup(onChanged(id, () => void all.reload()));
        }),
    );
    return { items: () => all.value()?.items ?? [], failed: () => all.value()?.failed ?? [], loading: all.loading, reload: all.reload };
}

export type TrashState = ReturnType<typeof createTrash>;

export function createTrash(places: Places) {
    return createReadEverywhere<TrashedHere>(
        places,
        async (computer) => (await driveOn(computer).calls.trashed()).map((item) => ({ ...item, computer, key: `${placeKey(computer, item.place)}//${item.id}` })),
        (computer, changed) => {
            const { events, onChanged } = driveOn(computer);
            const off = [events.trashChanged(changed), onChanged(changed)];
            return () => off.forEach((stop) => stop());
        },
    );
}
