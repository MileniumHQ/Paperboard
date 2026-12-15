import type { WebSocket, WebSocketServer } from "ws";
import type { PaperCraneEngine } from "../engine/index";
import type { PaperCraneAuth } from "../security/auth";
import type { PanelKeeper } from "../peers/panelKeeper";
import type { Peers } from "../peers/peers";
import type { EventPayload } from "@mileniumhq/paperapi/protocol";

// per-connection context for all RPC handlers
export interface RpcContext {
    /** aborts when the caller stops waiting for this request; a handler
     *  that can stop partway (a backup, a download) cleans up and stops */
    signal: AbortSignal;
    wss: WebSocketServer;
    ws: WebSocket;
    engine: PaperCraneEngine;
    auth: PaperCraneAuth;
    // panel scope granted at token issuance (auth panelId claim). Null =
    // full-authority caller (master/host token or noAuth dev mode).
    // Handlers derive identity from this, never from a caller parameter.
    callerPanelId: () => string | null;
    // the credential this socket signed in with
    callerToken: () => string | null;
    // signed in with this computer's own host credential (local/crane.json):
    // never a panel, a relay, or a paired computer's token
    isOwnHost: () => boolean;
    // signed in through Paperboard Cloud: the actions the RPC table marks
    // cloud: "deny" are refused
    viaCloud: boolean;
    // the peer's address as the socket reports it
    remoteAddress: string;
    peers: Peers | null;
    /** what keeps the panels here Paperboard's; null beside no peers */
    keeper: PanelKeeper | null;
    // other computers can reach this daemon
    networkOpen: () => boolean;
    /** stops the daemon as a signal does, leaving its workloads, with the exit
     *  code that has its service manager start it again; null for a server
     *  without a daemon's lifecycle */
    exitForUpdate: (() => void) | null;
    // an event the contract declares carries its payload (PaperAPI's protocol/events.ts)
    sendEvent: <E extends string>(event: E, payload: EventPayload<E>) => void;
    broadcastEvent: <E extends string>(event: E, payload: EventPayload<E>) => void;
    /** the panel's Blocks events a flow listens for now, as "event.<id>" or "<project>/event.<id>" */
    listened: (panelId: string) => string[];
    reply: (id: unknown, result: unknown, error?: string, code?: string) => void;
}
