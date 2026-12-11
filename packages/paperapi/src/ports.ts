// Network ports a panel's program opens on the computer. A panel claims a
// port by a name of its own ("java", "bedrock") and Paperboard decides the
// number: never one another claim holds, never one another program on the
// computer is using. When the number asked for is taken, the user's setting
// decides: refuse with an error that says who has it, or give the next free
// port. Write the number you get into your program's config; never assume
// the one you asked for. A claim lasts while the program runs: claim right
// before starting it and release once it stops, so programs that never run
// at once can share a number. A server that opens the ports after its own (a
// game port and the query port after it) claims them together with `count`:
// they are checked and moved as one, so they stay in a row.
import { RPC_ROUTES } from "./ipc";
import { requirePanelId } from "./panelIdentity";

export type PortProtocol = "tcp" | "udp" | "tcp+udp";
/** what Paperboard does when the port asked for is taken; the user's setting */
export type PortPolicy = "refuse" | "next-free";

export interface PortClaim {
    panelId: string;
    /** the panel's own name for the port, unique per panel */
    name: string;
    /** who holds it, for people: "Game Server (Java)" */
    label: string;
    protocol: PortProtocol;
    port: number;
    /** how many ports in a row the claim holds, from `port`; 1 unless the request asked for more */
    count: number;
}

export interface PortRequest {
    /** lowercase letters, digits and dashes, up to 32 */
    name: string;
    /** up to 80 characters; shown in errors and in Paperboard's settings */
    label: string;
    protocol: PortProtocol;
    /** the number the panel would like */
    preferred: number;
    /** ports in a row from the number, 1 to 16, all checked and moved together; 1 when left out */
    count?: number;
}

export const createPortApi = (scope?: string) => ({
    /** call right before your program opens the port: gives it `preferred`,
     * or, as the policy says, refuses or moves it when another claim or
     * program has it. Write the number it returns into your program's config. */
    claim: (appId: string, request: PortRequest): Promise<PortClaim> =>
        RPC_ROUTES["ports-claim"].call(scope, { panelId: requirePanelId(appId), ...request }),

    /** call once your program stops: a stopped program holds no port.
     * Releasing one not held does nothing. */
    release: (appId: string, name: string): Promise<void> =>
        RPC_ROUTES["ports-release"].call(scope, { panelId: requirePanelId(appId), name }),

    /** why the port couldn't have this number now, as a sentence, or null when it could:
     * ask before saving a number someone typed. Nothing is claimed or moved. */
    check: (appId: string, request: Omit<PortRequest, "preferred"> & { port: number }): Promise<string | null> =>
        RPC_ROUTES["ports-check"].call(scope, { panelId: requirePanelId(appId), ...request }),

    list: (appId: string): Promise<PortClaim[]> =>
        RPC_ROUTES["ports-list"].call(scope, { panelId: requirePanelId(appId) }),
});

export const portApi = createPortApi();

/** Paperboard's own settings: every claim on the computer and the policy.
 * These need the host's credential; a panel's is refused. */
export const portSettingsApi = {
    all: (scope?: string): Promise<{ claims: PortClaim[]; policy: PortPolicy }> => RPC_ROUTES["ports-all"].call(scope, {}),
    setPolicy: (policy: PortPolicy, scope?: string): Promise<PortPolicy> => RPC_ROUTES["ports-policy-set"].call(scope, { policy }),
};
