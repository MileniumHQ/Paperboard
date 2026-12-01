// The bots of every paired computer, as one list, and the changes a person
// makes to one. Each is changed on the computer it is on, whose service saves
// it and announces it.
import { createComputed, createMemo, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { onComputer, type ComputerIcon, type PanelComputer } from "@mileniumhq/paperapi";
import { computerAway } from "@mileniumhq/paperui";
import { createStateSignal } from "@mileniumhq/paperui/headless";
import { byCreation, createBotId, newTokenName, PANEL_ID, tokenName, type BotSummary, type BotsServiceState } from "./bots";
import { botOn, botsEverywhere } from "./client";

/** the panel's name, where one is said */
export const PANEL_NAME = "Bot Creator";

export type BotsComputer = PanelComputer<BotsServiceState>;

/** Which bot, on which computer. */
export interface BotRef {
    id: string;
    computer: string;
}

/** A bot and the computer it runs on. */
export interface PlacedBot extends BotSummary, BotRef {
    /** what it is known by here: its computer and its id */
    key: string;
    computerName: string;
    computerIcon: ComputerIcon;
    /** its computer can't be asked: what is shown of it is what was last seen */
    away: boolean;
}

export const keyOf = ({ id, computer }: BotRef): string => `${computer}/${id}`;

export type BotsState = ReturnType<typeof createBots>;

export function createBots() {
    const all = botsEverywhere();
    onCleanup(all.dispose);
    const [computers, setComputers] = createStateSignal<readonly BotsComputer[]>(all.computers());
    all.subscribe((next) => setComputers(next));
    // reconciled by key, so a bot keeps its object across announcements and
    // its card stays mounted: a remounted switch would skip its slide
    const [state, setState] = createStore<{ bots: PlacedBot[] }>({ bots: [] });
    createComputed(() => {
        const next = computers().flatMap((computer) =>
            byCreation(computer.state?.botsError ? [] : computer.state?.bots ?? []).map((bot): PlacedBot => ({
                // the store's own: it changes its rows in place, and this is everyone's
                ...structuredClone(bot),
                key: keyOf({ id: bot.id, computer: computer.id }),
                computer: computer.id,
                computerName: computer.name,
                computerIcon: computer.icon,
                away: computerAway(computer, PANEL_NAME) !== null,
            })),
        );
        setState("bots", reconcile(next, { key: "key" }));
    });
    const find = (key: string | null): PlacedBot | undefined => (key === null ? undefined : state.bots.find((bot) => bot.key === key));

    return {
        computers,
        computer: (id: string) => computers().find((computer) => computer.id === id),
        /** this computer answered, or it's known why not, or another's bots are known */
        loaded: createMemo(() => {
            const [own] = computers();
            return own?.state !== undefined || own?.error !== undefined || own?.status !== "connecting" || state.bots.length > 0;
        }),
        /** this computer's first, each computer's oldest first */
        list: () => state.bots,
        find,
        /** the setup guide was finished or skipped on one of the computers */
        guideSeen: createMemo(() => computers().some((computer) => computer.state?.setupGuideSeen)),
        /** nothing was saved on any computer, as far as those that answered say */
        empty: createMemo(() => {
            const [own] = computers();
            return own?.status === "connected" && state.bots.length === 0 && computers().every((computer) => !computer.state?.botsError && computer.status !== "connecting");
        }),
        /** a computer answered with what it has */
        answered: createMemo(() => computers().some((computer) => computer.status === "connected" && !computer.state?.botsError)),
        /** the service reads its saved bots again, after it couldn't at the start; throws why when it still can't */
        readAgain: (computer: string) => botOn(computer).calls.readBotsAgain(),
        /**
         * Adds a bot: the token goes to its computer's vault under the new
         * bot's id, never through a call, and the service there keeps the bot
         * once it logs in.
         */
        add: async (token: string, computer: string): Promise<BotRef> => {
            const id = createBotId();
            await onComputer(computer).secrets.set(tokenName(id), token, PANEL_ID);
            const service = botOn(computer);
            await service.calls.addBot({ bot: id });
            return { id, computer };
        },
        /**
         * Gives the service a new token for the same bot, in the vault beside
         * the saved one: the service replaces the saved token only once
         * Discord takes the new one, then reconnects the bot if it is on.
         */
        replaceToken: async ({ id, computer }: BotRef, token: string) => {
            await onComputer(computer).secrets.set(newTokenName(id), token, PANEL_ID);
            return botOn(computer).calls.replaceToken({ bot: id });
        },
        /** the setup guide was finished or skipped: it never shows again */
        markSetupGuideSeen: () => botOn(computers()[0]!.id).calls.markSetupGuideSeen(),
        setEnabled: ({ id, computer }: BotRef, enabled: boolean) => {
            const { calls } = botOn(computer);
            return enabled ? calls.connectBot({ bot: id }) : calls.disconnectBot({ bot: id });
        },
        /** `anyway` deletes it even though Discord refused to take its slash commands off */
        remove: ({ id, computer }: BotRef, anyway = false) => botOn(computer).calls.deleteBot({ bot: id, anyway }),
    };
}

/** The computer a new bot runs on: this one or the first that answers, or the chosen one. One that goes away meanwhile isn't swapped for another, which would be handed the token. */
export function createRunsOn(bots: BotsState) {
    const [chosen, choose] = createStateSignal<string | null>(null);
    const able = createMemo(() => bots.computers().filter((computer) => computer.status === "connected" && !computer.state?.botsError));
    createComputed(() => {
        if (chosen() === null) choose((able().find(({ isThis }) => isThis) ?? able()[0])?.id ?? null);
    });
    const runsOn = createMemo(() => able().find(({ id }) => id === chosen())?.id);
    return { runsOn, choose };
}
