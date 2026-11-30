// The paired computers, and a panel's APIs on one of them. Everything that
// touches a computer's files, ports or backups goes through onComputer(), so
// which computer it means is said once, where the page opens, and never left
// to a default.
import { createBackupApi } from "./backups";
import { createBlocksReader } from "./blocks";
import { PEERS_EVENT } from "./channels";
import { clientOn, type PanelContract, type ScopeArgs, type ServiceClient } from "./contract";
import { createFileApi } from "./file";
import { learnThisComputer } from "./identity";
import { getTransport } from "./ipc";
import { createPackageApi } from "./package";
import { createPortApi } from "./ports";
import { createSecretsApi } from "./secrets";
import { computerIcon, createSystemApi, type ComputerIcon } from "./system";
import { createTerminalApi } from "./terminal";

/** One of the paired computers, by the id all of them know it by. */
export interface Computer {
    id: string;
    name: string;
    icon: ComputerIcon;
    /** the one this document is connected to */
    isThis: boolean;
}

// the list is the connected daemon's own, wherever the page came from
const CONNECTED = "local";

export const computersApi = {
    /** every paired computer, this one first */
    list: async (): Promise<Computer[]> => {
        const { computers } = await getTransport(CONNECTED).call("computers:list", {});
        const own = computers.find((computer) => computer.isThis);
        if (own) learnThisComputer(own.id);
        return computers.map((computer) => ({ ...computer, icon: computerIcon(computer.icon) }));
    },

    /** Hears that the computers changed (one added, removed, renamed), and that the connection came back, when they may have. */
    onChanged: (listener: () => void): (() => void) => {
        const transport = getTransport(CONNECTED);
        const off = transport.subscribeEvent(PEERS_EVENT, () => listener());
        let lost = false;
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
    },
};

/** A panel's APIs on one computer. */
export interface ComputerApis {
    readonly id: string;
    /** the panel's service there, as serviceClient has it on the page's own computer */
    service<C extends PanelContract<any>>(contract: C, ...scope: ScopeArgs<C>): ServiceClient<C>;
    service<C extends PanelContract<any>>(contract: C): ServiceClient<C, "unscoped">;
    readonly files: ReturnType<typeof createFileApi>;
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
