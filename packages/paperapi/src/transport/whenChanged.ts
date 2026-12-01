import { getTransport } from "../ipc";
import type { EventPayload, RpcEvent } from "../protocol/events";

/** Hears an event that says something changed (all of them, or those `about` is true of), and that the connection came back, when it may have. */
export function whenChanged<E extends RpcEvent>(event: E, listener: () => void, scope?: string, about: (payload: EventPayload<E>) => boolean = () => true): () => void {
    const transport = getTransport(scope);
    const off = transport.subscribeEvent(event, (payload) => {
        if (about(payload as EventPayload<E>)) listener();
    });
    let lost = !transport.isConnected();
    const onStatus = ({ connected }: { connected: boolean }) => {
        if (connected && lost) listener();
        lost = !connected;
    };
    transport.onStatus(onStatus);
    transport.keepConnected();
    return () => {
        off();
        transport.offStatus(onStatus);
    };
}
