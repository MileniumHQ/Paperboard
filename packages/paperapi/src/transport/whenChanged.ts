import { getTransport } from "../ipc";
import type { RpcEvent } from "../protocol/events";

/** Hears an event that says something changed, and that the connection came back, when it may have. */
export function whenChanged(event: RpcEvent, listener: () => void, scope?: string): () => void {
    const transport = getTransport(scope);
    const off = transport.subscribeEvent(event, () => listener());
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
