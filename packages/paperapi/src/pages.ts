// A panel's page tells the computer that serves it that it is open, on the
// page's own connection: the computer counts it until that connection
// closes, and tells the panel's service how many of its pages are open
// (definePanelService's onPagesChanged). A widget is not a page.
import { errorCode, errorMessage } from "./errors";
import { getTransport } from "./ipc";
import type { CraneTransport } from "./ws";
import { problemsApi } from "./problems";

const announced = new WeakSet<CraneTransport>();

/** Counts this document as one of the panel's open pages on a computer, now and after each reconnect. */
export function announcePage(panelId: string, computer?: string): void {
    const transport = getTransport(computer);
    if (announced.has(transport)) return;
    announced.add(transport);
    const announce = () =>
        transport.call("pages:open", { panelId }).catch((err: unknown) => {
            // quiet: a Paperboard Server from before pages were counted doesn't know the call, and there is nothing to count with
            if (errorCode(err) === "NOT_FOUND") return;
            // quiet: the connection failed, not the call; it is announced again once it is back, and a problem sent over it would dial it again
            if (!transport.isConnected()) return;
            problemsApi.report(panelId, { key: "paperapi:pages", title: "The panel's service couldn't be told its page is open", message: errorMessage(err) }, computer);
        });
    transport.onStatus((status) => {
        if (status.connected) void announce();
    });
    void announce();
}
