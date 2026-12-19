// The sites of every paired computer, as one list, and the changes a person
// makes to one. Each is changed on the computer it is on, whose service
// writes it and announces it.
import { createComputed, createMemo, createSignal, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { PaperSymbol, PanelComputer } from "@mileniumhq/paperapi";
import { currentLanguage } from "@mileniumhq/paperapi/strings";
import { computerAway } from "@mileniumhq/paperui";
import { createStateSignal } from "@mileniumhq/paperui/headless";
import { builderEverywhere, builderOn } from "../editor/client";
import type { BuilderState, SiteSummary } from "../lib/contract";
import { t } from "../lang";

/** the panel's name, where one is said */
export const PANEL_NAME = "Builder";

export type BuilderComputer = PanelComputer<BuilderState>;

/** Which site, on which computer. */
export interface SiteRef {
    id: string;
    computer: string;
}

/** A site and the computer it is on. */
export interface PlacedSite extends SiteSummary, SiteRef {
    /** what it is known by here: its computer and its id */
    key: string;
    computerName: string;
    computerIcon: PaperSymbol;
    /** its computer can't be asked: what is shown of it is what was last seen */
    away: boolean;
    /** what is shown of it was last seen, and its computer hasn't said it is so (yet): nothing can be asked of it */
    unconfirmed: boolean;
}

export const keyOf = ({ id, computer }: SiteRef): string => `${computer}/${id}`;

export type SitesState = ReturnType<typeof createSites>;

export function createSites() {
    const all = builderEverywhere();
    onCleanup(all.dispose);
    const [computers, setComputers] = createStateSignal<readonly BuilderComputer[]>(all.computers());
    all.subscribe((next) => setComputers(next));
    // the list of computers is in, and this one answered or said why it can't
    const [listed, setListed] = createSignal(false);
    const heard = () => setListed(true);
    all.ready().then(heard, heard); // quiet: the computer's own entry says why
    const placed = (site: SiteSummary, computer: BuilderComputer): PlacedSite => ({
        // the store's own: it changes its rows in place, and this is everyone's
        ...structuredClone(site),
        key: keyOf({ id: site.id, computer: computer.id }),
        computer: computer.id,
        computerName: computer.name,
        computerIcon: computer.icon,
        away: computerAway(computer, PANEL_NAME) !== null,
        unconfirmed: computer.stale,
    });
    // reconciled by key, so a site keeps its object across announcements and its card stays mounted
    const [state, setState] = createStore<{ sites: PlacedSite[] }>({ sites: [] });
    createComputed(() => {
        const next = computers().flatMap((computer) => (computer.state?.sites ?? []).map((site) => placed(site, computer)));
        // the most recently edited first, wherever it is
        setState("sites", reconcile(next.sort((a, b) => b.edited - a.edited), { key: "key" }));
    });
    const computer = (id: string) => computers().find((c) => c.id === id);
    /** what a call just answered with, before the list shows it */
    const at = (id: string, summary: SiteSummary): PlacedSite => {
        const on = computer(id);
        if (!on) throw new Error(t("sites.computerGone"));
        return placed(summary, on);
    };

    return {
        computers,
        computer,
        several: createMemo(() => computers().length > 1),
        /** every computer's sites are read, or it's known why not; or some sites are known */
        loaded: createMemo(() => {
            if (state.sites.length) return true;
            return listed() && computers().every((c) => c.error !== undefined || c.state?.loaded || (c.status !== "connected" && c.status !== "connecting"));
        }),
        list: () => state.sites,
        find: (key: string): PlacedSite | undefined => state.sites.find((site) => site.key === key),
        create: async (on: string, name: string) => at(on, await builderOn(on).calls.createSite({ name })),
        rename: ({ id, computer }: SiteRef, name: string) => builderOn(computer).calls.renameSite({ site: id, name }),
        /** a copy beside it, on the same computer */
        duplicate: async ({ id, computer: on }: SiteRef) => at(on, await builderOn(on).calls.duplicateSite({ site: id })),
        remove: ({ id, computer }: SiteRef) => builderOn(computer).calls.deleteSite({ site: id }),
    };
}

/** The computer a new site is made on: the chosen one, or else this one, or the first that answers. */
export function createRunsOn(sites: SitesState) {
    const [chosen, choose] = createStateSignal<string | null>(null);
    const runsOn = createMemo(() => {
        const able = sites.computers().filter((computer) => computer.status === "connected" && computer.state?.loaded);
        return (able.find(({ id }) => id === chosen()) ?? able.find(({ isThis }) => isThis) ?? able[0])?.id;
    });
    return { runsOn, choose };
}

/** "Edited 5 minutes ago", as the home screen says it. */
export function editedText(at: number, now = Date.now()): string {
    if (!at) return t("sites.neverEdited");
    const minutes = Math.round((now - at) / 60_000);
    if (minutes < 1) return t("sites.editedNow");
    if (minutes < 60) return t("sites.editedMinutes", { count: minutes });
    const hours = Math.round(minutes / 60);
    if (hours < 24) return t("sites.editedHours", { count: hours });
    const date = new Date(at);
    const sameYear = date.getFullYear() === new Date(now).getFullYear();
    return t("sites.editedOn", { date: date.toLocaleDateString(currentLanguage(), { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }) });
}
