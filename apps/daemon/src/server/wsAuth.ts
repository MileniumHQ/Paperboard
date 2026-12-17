// The auth actions of an RPC socket: pairing, verifying a credential,
// narrowing to a panel, issuing panel tokens and revoking its own. Every
// other action passes the gate here first.
import * as os from "os";
import type { WebSocket } from "ws";
import type { PairingProof, PaperCraneAuth } from "../security/auth";
import { getDetailedOsInfo } from "../system/osInfo";
import { mdnsHostName } from "./hostname";
import { ErrorCode } from "../core/protocol";
import { isRecord } from "../core/storage";
import { readParams } from "@mileniumhq/paperapi/protocol";
import { requireHost } from "../security/principal";
import type { Peers } from "../peers/peers";
import type { SocketIdentity } from "./wsIdentity";

export interface AuthContext {
    ws: WebSocket;
    auth: PaperCraneAuth;
    identity: SocketIdentity;
    /** the peer's address as the socket reports it */
    remoteAddress: unknown;
    /** the fingerprint of the certificate this socket was served with, "" on a plain one */
    certificate: () => string;
    reply: (result: unknown, error?: string, code?: string) => void;
    revokeSockets: (sockets?: Set<WebSocket>) => void;
    peers?: Peers;
}

async function computerFacts(peers?: Peers) {
    const osInfo = await getDetailedOsInfo();
    const mdnsName = mdnsHostName();
    return {
        hostname: os.hostname().replace(/\.local$/i, ""),
        os: osInfo.os,
        osVersion: osInfo.osVersion,
        distroId: osInfo.distroId,
        distroName: osInfo.distroName,
        flavor: osInfo.flavor,
        machine: osInfo.machine,
        board: osInfo.board,
        operator: osInfo.operator,
        icon: peers?.ownIcon() ?? osInfo.icon,
        arch: process.arch,
        ...(mdnsName ? { mdnsName } : {}),
    };
}

// a socket halfway through pairing
const proofs = new WeakMap<WebSocket, PairingProof>();

/** Answers the auth actions and refuses calls the socket may not make; true when the request was answered. */
export async function handleAuth(action: unknown, params: unknown, ctx: AuthContext): Promise<boolean> {
    const { auth, identity, reply } = ctx;
    const given = isRecord(params) ? params : {};

    // auth handshake
    if (action === "auth:pair" || action === "auth:pair-begin") {
        if (identity.authenticated) {
            reply(null, "Pairing requires a new unauthenticated connection", ErrorCode.FORBIDDEN);
            return true;
        }
        if (action === "auth:pair-begin") {
            const begun = await auth.beginPairing(given.request, ctx.certificate(), String(ctx.remoteAddress ?? "unknown"));
            if ("error" in begun) reply(null, begun.error);
            else {
                proofs.set(ctx.ws, begun);
                reply({ response: begun.response, waitSeconds: begun.waitSeconds });
            }
            return true;
        }
        const proof = proofs.get(ctx.ws);
        if (!proof) {
            // TODO(remove after v0.6): an app from before the code stayed secret sends the code itself
            reply(null, given.code === undefined ? "Pairing begins with auth:pair-begin" : "That computer's Paperboard is newer. Update Paperboard on yours, then pair again.");
            return true;
        }
        proofs.delete(ctx.ws);
        const result = auth.pair(proof, given.finish, typeof given.clientName === "string" ? given.clientName : undefined);
        if ("error" in result) reply(null, result.error);
        else {
            identity.grant(result.token, null);
            reply({ success: true, token: result.token, ...(await computerFacts(ctx.peers)) });
        }
        return true;
    }

    if (action === "auth:verify") {
        const token = typeof given.token === "string" ? given.token : null;
        // another computer's token, while this daemon hears whether it was removed: answered after
        await auth.peerLetIn(token);
        if (ctx.ws.readyState !== ctx.ws.OPEN) return true;
        const entry = token ? auth.resolveToken(token) : null;
        const valid = auth.noAuth || entry !== null;
        if (valid) {
            if (
                identity.panelId &&
                (entry?.panelId !== identity.panelId || (entry?.relayTo ?? null) !== identity.relayTo)
            ) {
                reply(null, "A scoped connection cannot broaden or change its identity", ErrorCode.FORBIDDEN);
                return true;
            }
            identity.grant(token, entry?.panelId ?? null, entry?.relayTo ?? null);
            // what the computer is goes to the host's own connection (the
            // shell keeps a paired computer's identity current with it); a
            // panel or relay credential is answered without reading it
            const host = !entry?.panelId && !entry?.relayTo;
            reply({ success: true, ...(host ? await computerFacts(ctx.peers) : {}) });
        } else {
            reply(null, "Invalid authentication token", ErrorCode.AUTH_REQUIRED);
        }
        return true;
    }

    if (!identity.authenticated) {
        const token = typeof given.token === "string" ? given.token : null;
        await auth.peerLetIn(token);
        // one that closed while it was held is answered nothing, and indexed nowhere
        if (ctx.ws.readyState !== ctx.ws.OPEN) return true;
        const entry = token ? auth.resolveToken(token) : null;
        if (!token || (entry === null && !auth.noAuth)) {
            // a computer that was removed hears that it was, and nothing else
            const removed = action === "peer:sync" ? ctx.peers?.removedLine(given.token) : null;
            if (removed) reply({ lines: [removed] });
            else reply(null, "Unauthorized. Authentication required.", ErrorCode.AUTH_REQUIRED);
            return true;
        }
        identity.grant(token, entry?.panelId ?? null, entry?.relayTo ?? null);
    }

    // relay sockets exist only to carry tunnels (handled before RPC); no
    // local RPC answers them
    if (identity.relayTo !== null && action !== "auth:revoke-self") {
        reply(null, `${String(action)} refused: this credential only relays to computer "${identity.relayTo}"`, ErrorCode.FORBIDDEN);
        return true;
    }

    // A paired host can narrow this connection permanently. The issuing
    // host token remains attached for live revocation.
    if (action === "auth:scope") {
        requireHost(identity.panelId, action);
        identity.grant(identity.token, readParams(action, params).panelId);
        reply({ success: true });
        return true;
    }
    // A tunnel a Cloud session opened narrows itself to what Cloud may ask,
    // for good: the token it signed in with is a paired computer's, which
    // could ask anything.
    if (action === "auth:cloud") {
        identity.viaCloud = true;
        reply({ success: true });
        return true;
    }
    if (action === "auth:panel-token") {
        requireHost(identity.panelId, action);
        const { panelId, relayTo: servedBy } = readParams(action, params);
        // relayTo names the computer that serves the panel; a panel served
        // from elsewhere gets a relay-only credential
        const relayTo = servedBy === undefined || servedBy === "local" ? null : servedBy;
        reply({
            token: relayTo
                ? auth.issueRelayToken(panelId, relayTo, identity.token ?? undefined)
                : auth.issuePanelToken(panelId, identity.token ?? undefined),
            ...(ctx.peers ? { computerId: ctx.peers.ownId() } : {}),
        });
        return true;
    }

    // revoke-self is socket-bound, no token parameter. Scoped relays must
    // not revoke their host's pairing credential.
    if (action === "auth:revoke-self") {
        if (identity.panelId && auth.matchToken(identity.token ?? undefined)?.panelId !== identity.panelId) {
            reply(null, "A scoped relay cannot revoke its issuing host", ErrorCode.FORBIDDEN);
            return true;
        }
        if (!identity.token) {
            reply(null, "Unauthorized. Authentication required.", ErrorCode.AUTH_REQUIRED);
            return true;
        }
        // persist before replying: a failed vault write throws to the error
        // reply and the token stays live. This socket is unindexed so the
        // revocation broadcast cannot close it before its own reply is sent.
        identity.unindexToken();
        try {
            // a peer leaving is forgotten here as it is there
            ctx.peers?.leaves(identity.token);
            auth.revokeToken(identity.token);
        } catch (err) {
            identity.reindexToken();
            throw err;
        }
        identity.authenticated = false;
        reply({ revoked: true });
        ctx.revokeSockets(new Set([ctx.ws]));
        return true;
    }
    return false;
}
