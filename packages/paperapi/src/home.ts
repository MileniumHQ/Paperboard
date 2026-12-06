// Paperboard's Home: two arrangements (a window's and a phone's) that every
// paired computer holds the same copy of, read and changed on the computer
// this document is connected to. The newest change wins. What an arrangement
// says is the app's to read. These need the host's credential; a panel's is
// refused.
import { PEERS_EVENT } from "./channels";
import { getTransport } from "./ipc";
import { HOME_LAYOUTS, type HomeLayoutName } from "./protocol";
import { whenChanged } from "./transport/whenChanged";

export { HOME_LAYOUTS, type HomeLayoutName };

// Home is the connected daemon's, wherever the page came from
const CONNECTED = "local";

export const homeApi = {
    /** each arrangement as it was last saved, null where none was, and the id the computers know this one by */
    get: (): Promise<{ layouts: Record<HomeLayoutName, unknown>; computerId: string }> => getTransport(CONNECTED).call("home:get", {}),
    /** arranges Home, for every computer */
    set: async (layout: HomeLayoutName, value: unknown): Promise<void> => {
        await getTransport(CONNECTED).call("home:set", { layout, value });
    },
    /** hears that the computers' list changed, which Home is part of, and that the connection came back */
    onChanged: (listener: () => void): (() => void) => whenChanged(PEERS_EVENT, listener, CONNECTED),
};
