import { type IpcMain, webContents } from "electron";
import shelldata from "./shelldata";
import discovery from "./discovery";
import connectionPool from "./papercrane/ConnectionPool";
import { isShellUrl } from "./shellGuard";
import { addShellPushSink, pushToShells } from "./shellPush";
import type { DiscoveredComputer } from "../../shared/shellContract";

// privileged/host-coupled channels only; data flows through daemon
export function startCommunicator(ipcMain: IpcMain) {
    shelldata(ipcMain);

    // event pushes go to shell documents only, by the same allowlist every
    // shell channel answers by: a panel, the screenshot controller or any
    // other page gets none. Browser-mode tabs attach their own sink (browserHost).
    const removeWindowSink = addShellPushSink((channel, payload) => {
        for (const wc of webContents.getAllWebContents()) {
            if (!wc.isDestroyed() && isShellUrl(wc.getURL())) wc.send(channel, payload);
        }
    });

    // the computers Add Computer offers: found nearby and not already
    // Paperboard's, pushed when that changes (one found, or one paired)
    let offered = "";
    const offer = (services: DiscoveredComputer[]) => {
        const addable = connectionPool.addable(services);
        const key = JSON.stringify(addable);
        if (key === offered) return;
        offered = key;
        pushToShells("discovery-changed", addable);
    };
    // a paired computer seen at a new address is followed there
    const onDiscovery = (services: DiscoveredComputer[]) => {
        void connectionPool.followDiscovered(services);
        offer(services);
    };
    // a failure to browse is kept and said by discovery-list
    discovery.start();
    discovery.on("update", onDiscovery);

    // mirror pool changes; payload matches computers-list
    const onPoolChange = () => {
        // one added while a shell shows them
        connectionPool.connectAll();
        pushToShells("computers-changed", {
            computers: connectionPool.listComputers(),
        });
        offer(discovery.list());
    };
    connectionPool.on("change", onPoolChange);
    const onUnreachable = () => discovery.rediscover();
    connectionPool.on("unreachable", onUnreachable);

    // stop forwarding so restart never double-subscribes
    return () => {
        connectionPool.off("change", onPoolChange);
        connectionPool.off("unreachable", onUnreachable);
        discovery.off("update", onDiscovery);
        discovery.stop();
        removeWindowSink();
    };
}
