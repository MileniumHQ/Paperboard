// Broadcast events: which sockets declared which event names, and delivery
// to exactly those sockets.
import { WebSocket } from "ws";
import type { EventPayload } from "@mileniumhq/paperapi/protocol";
import type { TrafficMonitor } from "./monitor";
import { sendBounded } from "./wsFrames";

// per-socket broadcast interest is opt-in: a socket that never declares an
// events:subscribe list receives no broadcast event frames at all

export class EventSubscriptions {
    // broadcast interest per socket: socket → declared event names
    private bySocket = new Map<WebSocket, Set<string>>();
    // event name → sockets that declared it. A "*" entry receives every
    // event. Broadcasting walks only the interested sockets, never the whole
    // connection set: filtering after a broad scan is not scoping.
    private byEvent = new Map<string, Set<WebSocket>>();

    /** onInterest hears that which events are wanted may have changed */
    constructor(
        private monitor: TrafficMonitor,
        private onInterest: () => void,
    ) {}

    /** whether any socket would hear the event */
    wants(event: string): boolean {
        return this.byEvent.has(event) || this.byEvent.has("*");
    }

    /** every event name some socket declared */
    names(): string[] {
        return [...this.byEvent.keys()];
    }

    // sends an event to the sockets that declared it; fromPanel is who raised it
    deliver<E extends string>(event: E, payload: EventPayload<E>, fromPanel: string | null): void {
        const recipients = new Set<WebSocket>();
        for (const client of this.byEvent.get(event) ?? []) recipients.add(client);
        for (const client of this.byEvent.get("*") ?? []) recipients.add(client);
        if (recipients.size === 0 && !this.monitor.active) return;
        const msg = JSON.stringify({ type: "event", event, payload });
        this.monitor.event(fromPanel, event, msg, recipients.size);
        for (const client of recipients) {
            if (client.readyState !== WebSocket.OPEN) continue;
            if (!sendBounded(client, msg)) client.close(4429, "Slow event consumer");
        }
    }

    /** a socket that closed or lost its credential hears nothing more */
    forget(socket: WebSocket): void {
        this.drop(socket);
        this.onInterest();
    }

    private drop(socket: WebSocket): void {
        const names = this.bySocket.get(socket);
        if (names) {
            for (const name of names) {
                const set = this.byEvent.get(name);
                if (!set) continue;
                set.delete(socket);
                if (set.size === 0) this.byEvent.delete(name);
            }
        }
        this.bySocket.delete(socket);
    }

    clear(): void {
        this.bySocket.clear();
        this.byEvent.clear();
        this.onInterest();
    }

    // broadcast interest: full-replace declaration of the event names this
    // socket wants to receive, as events:subscribe's shape read them
    // (bounded, text only). events:unsubscribe is expressed as an empty
    // list — one idempotent toggle. Returns how many it hears.
    subscribe(socket: WebSocket, events: string[]): number {
        const declared = new Set(events);
        // full-replace: drop the old interest before indexing the new
        // declaration so the event index never holds a stale membership
        this.drop(socket);
        this.bySocket.set(socket, declared);
        for (const name of declared) {
            let set = this.byEvent.get(name);
            if (!set) {
                set = new Set();
                this.byEvent.set(name, set);
            }
            set.add(socket);
        }
        this.onInterest();
        return declared.size;
    }
}

/** What says a panel's listened events changed: "blocks:listened:<panel>", with them. */
export const LISTENED_PREFIX = "blocks:listened:";

/**
 * The Blocks events a flow listens for, by the panel that fires them, out of
 * the names sockets declared: "blocks:<panel>:<entry>" whose entry is an
 * event ("event.<id>" or "<project>/event.<id>"), sorted.
 */
export function listenedEvents(names: Iterable<string>): Map<string, string[]> {
    const byPanel = new Map<string, string[]>();
    for (const name of names) {
        if (!name.startsWith("blocks:") || name.startsWith(LISTENED_PREFIX)) continue;
        const rest = name.slice("blocks:".length);
        const colon = rest.indexOf(":");
        if (colon <= 0) continue;
        const panel = rest.slice(0, colon);
        const entry = rest.slice(colon + 1);
        if (!entry.slice(entry.indexOf("/") + 1).startsWith("event.")) continue;
        const entries = byPanel.get(panel) ?? [];
        entries.push(entry);
        byPanel.set(panel, entries);
    }
    for (const entries of byPanel.values()) entries.sort();
    return byPanel;
}
