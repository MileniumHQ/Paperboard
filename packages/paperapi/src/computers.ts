// The paired computers, and a panel's APIs on one of them. Everything that
// touches a computer's files, devices, ports or backups goes through onComputer(), so
// which computer it means is said once, where the page opens, and never left
// to a default.
import { createBackupApi } from "./backups";
import { createBlocksReader } from "./blocks";
import { PEERS_EVENT } from "./channels";
import { clientOn, type PanelContract, type ScopeArgs, type ServiceClient } from "./contract";
import { createDeviceApi } from "./devices";
import { createFileApi } from "./file";
import { learnThisComputer } from "./identity";
import { getTransport } from "./ipc";
import { createPackageApi } from "./package";
import { createPortApi } from "./ports";
import { createSecretsApi } from "./secrets";
import { computerIcon } from "./computerIcon";
import { createSystemApi, type PaperSymbol } from "./system";
import { createTerminalApi } from "./terminal";
import { whenChanged } from "./transport/whenChanged";

/** One of the paired computers, by the id all of them know it by. */
export interface Computer {
    id: string;
    name: string;
    icon: PaperSymbol;
    /** the one this document is connected to */
    isThis: boolean;
    /** whether it answered when last asked; the one this document is connected to always has */
    online: boolean;
}

// the list is the connected daemon's own, wherever the page came from
const CONNECTED = "local";

export const computersApi = {
    /** every paired computer, this one first */
    list: async (): Promise<Computer[]> => {
        const { computers } = await getTransport(CONNECTED).call("computers:list", {});
        for (const computer of computers) computerIcon(computer.icon);
        const own = computers.find((computer) => computer.isThis);
        if (own) learnThisComputer(own.id);
        return computers;
    },

    /** Hears that the computers changed (one added, removed, renamed), and that the connection came back, when they may have. */
    onChanged: (listener: () => void): (() => void) => whenChanged(PEERS_EVENT, listener, CONNECTED),
};

/** A panel's APIs on one computer. */
export interface ComputerApis {
    readonly id: string;
    /** the panel's service there, as serviceClient has it on the page's own computer */
    service<C extends PanelContract<any>>(contract: C, ...scope: ScopeArgs<C>): ServiceClient<C>;
    service<C extends PanelContract<any>>(contract: C): ServiceClient<C, "unscoped">;
    readonly files: ReturnType<typeof createFileApi>;
    /** the devices plugged into it */
    readonly devices: ReturnType<typeof createDeviceApi>;
    readonly ports: ReturnType<typeof createPortApi>;
    readonly backups: ReturnType<typeof createBackupApi>;
    /** what its Blocks registry offers */
    readonly blocks: ReturnType<typeof createBlocksReader>;
    readonly packages: ReturnType<typeof createPackageApi>;
    readonly secrets: ReturnType<typeof createSecretsApi>;
    readonly system: ReturnType<typeof createSystemApi>;
    readonly terminals: ReturnType<typeof createTerminalApi>;
}

const bound = new Map<string, ComputerApis>();

/** The panel's APIs on one computer, by its id. */
export function onComputer(id: string): ComputerApis {
    if (typeof id !== "string" || !id) throw new Error("onComputer needs a computer's id");
    let apis = bound.get(id);
    if (!apis) {
        apis = {
            id,
            service: (contract: PanelContract<any>, scope?: Record<string, unknown>) => clientOn(contract, scope, id),
            files: createFileApi(id),
            devices: createDeviceApi(id),
            ports: createPortApi(id),
            backups: createBackupApi(id),
            blocks: createBlocksReader(id),
            packages: createPackageApi(id),
            secrets: createSecretsApi(id),
            system: createSystemApi(id),
            terminals: createTerminalApi(id),
        };
        bound.set(id, apis);
    }
    return apis;
}
