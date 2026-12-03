// What a tab that isn't shown has done since it was last looked at, in this
// window: printed lately, ended a command, or rang the bell.
import { createEffect, on, onCleanup } from "solid-js";
import { createStore } from "solid-js/store";
import type { LoaderStatus } from "@mileniumhq/paperui";
import { sessionKey } from "./placed";
import { tabSessions } from "./tabs";
import type { LiveSession, TerminalTab } from "./contract";

// how long a hidden tab counts as busy after it last printed
const BUSY_MS = 1500;

interface Attention {
    /** printed in the last moments */
    busy?: boolean;
    /** a command ended: how */
    finished?: "success" | "error";
    /** rang the bell */
    bell?: boolean;
}

export function createAttention(tabs: () => TerminalTab[], activeTab: () => string) {
    const [attention, setAttention] = createStore<Record<string, Attention>>({});
    const busyTimers = new Map<string, ReturnType<typeof setTimeout>>();
    onCleanup(() => busyTimers.forEach(clearTimeout));

    const ownerOf = (session: string) => tabs().find((t) => tabSessions(t).some((s) => s.id === session));
    const notice = (session: string, change: Attention) => {
        const tab = ownerOf(session);
        if (!tab || tab.id === activeTab()) return;
        setAttention(tab.id, (prev) => ({ ...prev, ...change }));
        return tab.id;
    };
    // the commands this window has seen end, so only new ones are told
    const seenCommand: Record<string, number> = {};
    const heard = new Set<string>();

    // looking at a tab is seeing what it did
    createEffect(on(activeTab, (id) => id && setAttention(id, { busy: undefined, finished: undefined, bell: undefined })));

    return {
        ownerOf,
        /** the session printed while it was hidden */
        output(session: string) {
            const tabId = notice(session, { busy: true });
            if (!tabId) return;
            clearTimeout(busyTimers.get(tabId));
            busyTimers.set(tabId, setTimeout(() => setAttention(tabId, "busy", false), BUSY_MS));
        },
        bell(session: string) {
            notice(session, { bell: true });
        },
        /** what a computer's shells said: a command that ended since this window last heard is news */
        live(computer: string, next: Record<string, LiveSession>) {
            for (const [id, state] of Object.entries(next)) {
                const session = sessionKey(computer, id);
                const seq = state.command?.seq ?? 0;
                const before = seenCommand[session] ?? 0;
                seenCommand[session] = seq;
                // a service that restarted counts from the start again
                if (seq === 0 || seq === before) continue;
                // what had ended before this window first heard the computer is not news
                if (heard.has(computer)) notice(session, { finished: state.command!.exitCode === 0 ? "success" : "error" });
            }
            heard.add(computer);
        },
        rang: (tabId: string) => Boolean(attention[tabId]?.bell),
        status(tabId: string): LoaderStatus | undefined {
            const a = attention[tabId];
            if (a?.busy) return "indeterminate";
            return a?.finished;
        },
    };
}
