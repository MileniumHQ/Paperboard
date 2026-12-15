// Passkey-signed MCP grants: the one place the daemon decides whether a grant
// holds for this computer, which methods and tools it permits, and isolates
// MCP session state per grant. Every signature check goes through the signing
// door (`@mileniumhq/paperapi/cloud/trust`); queued calls re-check trust,
// expiry and revocation right before dispatch.

import type { McpScope } from "@mileniumhq/paperapi/cloud";
import {
    CloudContractError,
    decode,
    mcpForward,
    type McpForward,
    type McpGrant,
    type Untrusted,
    untrusted,
    Verified,
    type VerifiedMcpGrant,
    verifyMcpGrant as doorVerifyMcpGrant,
} from "@mileniumhq/paperapi/cloud/trust";
import type { BlocksMcp, McpSession } from "../mcp/server";
import type { CloudTrustStore } from "./trustStore";

export const MCP_TOOL_REQUIRED_SCOPE: Record<string, McpScope> = {
    search_blocks: "discover",
    block_choices: "discover",
    block_field: "read",
    read_block: "read",
    run_block: "run",
    run_dangerous_block: "run_dangerous",
};

const MCP_SCOPES: readonly McpScope[] = ["discover", "read", "run", "run_dangerous"];
const MCP_SCOPE_SET = new Set<string>(MCP_SCOPES);

/** Methods a Cloud MCP grant may invoke; every other method fails closed. */
const MCP_ALLOWED_METHODS = new Set<string>([
    "initialize",
    "ping",
    "notifications/initialized",
    "notifications/cancelled",
    "tools/list",
    "tools/call",
]);

/** JSON-RPC error codes a refused grant answers with. */
export const MCP_GRANT_INVALID = -32001;
export const MCP_GRANT_FORBIDDEN = -32003;

/** Bounds on per-grant MCP sessions and queued work. */
export const MAX_MCP_GRANT_SESSIONS = 64;
export const MAX_MCP_QUEUED_PER_GRANT = 16;
export const MAX_MCP_IN_FLIGHT = 32;

/** A grant this computer won't honor, with the JSON-RPC code to answer it with. */
export class McpGrantError extends Error {
    constructor(
        message: string,
        readonly code: number = MCP_GRANT_INVALID,
    ) {
        super(message);
        this.name = "McpGrantError";
    }
}

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Returns whether a scope string is a recognized Paperboard MCP scope. */
export function isMcpScope(value: unknown): value is McpScope {
    return typeof value === "string" && MCP_SCOPE_SET.has(value);
}

/** Returns whether the given MCP tool name is permitted by the grant's scopes. Unknown tools fail closed. */
export function isMcpToolAllowedByScopes(toolName: string, scopes: readonly string[]): boolean {
    const required = MCP_TOOL_REQUIRED_SCOPE[toolName];
    if (!required) return false;
    return scopes.includes(required);
}

/**
 * Verifies a SignedMcpGrant through the signing door against this computer's
 * VerifiedLinkRecord, computerId, finite expiry, known scopes, and local
 * revocation list. Records accepted grants in the trust store so the owner can
 * see and revoke them.
 */
export async function verifyMcpGrant(
    raw: Untrusted,
    trustStore: CloudTrustStore,
    now: number,
): Promise<VerifiedMcpGrant> {
    await trustStore.ready();
    if (!trustStore.isLinked()) {
        throw new McpGrantError("Computer is not linked to Paperboard Cloud", MCP_GRANT_INVALID);
    }
    const { record } = trustStore.meshView();
    const computerId = trustStore.computerId();
    let proof: VerifiedMcpGrant;
    try {
        proof = await doorVerifyMcpGrant({ signed: raw, record, computerId, now });
    } catch (err) {
        if (err instanceof CloudContractError) {
            const code = err.code === "wrong_target" ? MCP_GRANT_FORBIDDEN : MCP_GRANT_INVALID;
            throw new McpGrantError(err.message, code);
        }
        throw new McpGrantError(err instanceof Error ? err.message : "MCP grant verification failed", MCP_GRANT_INVALID);
    }

    const { grant } = Verified.expect(proof, "mcp_grant");
    if (!grant.scopes.every(isMcpScope)) {
        throw new McpGrantError("MCP grant contains an unknown scope", MCP_GRANT_FORBIDDEN);
    }
    if (trustStore.isRevoked(grant.grantId)) {
        throw new McpGrantError("MCP grant has been revoked", MCP_GRANT_FORBIDDEN);
    }
    trustStore.recordGrant(proof);
    return proof;
}

/**
 * Synchronously re-checks whether a previously verified grant is still valid
 * right before dispatching a queued call. Returns null when valid, or an error.
 */
export function checkGrantStillValid(
    proof: VerifiedMcpGrant,
    trustStore: CloudTrustStore,
    now: number,
): McpGrantError | null {
    const { grant, credentialId } = Verified.expect(proof, "mcp_grant");
    if (!trustStore.isLinked()) {
        return new McpGrantError("Computer is not linked to Paperboard Cloud", MCP_GRANT_INVALID);
    }
    const view = trustStore.meshView();
    if (view.meshId !== grant.meshId || trustStore.computerId() !== grant.computerId) {
        return new McpGrantError("MCP grant does not match this computer or mesh", MCP_GRANT_FORBIDDEN);
    }
    const signedRecord = Verified.expect(view.record, "link_record").record;
    if (!signedRecord.controllers.some((c) => c.credentialId === credentialId)) {
        return new McpGrantError("MCP grant passkey is no longer trusted", MCP_GRANT_FORBIDDEN);
    }
    if (trustStore.isRevoked(grant.grantId)) {
        return new McpGrantError("MCP grant has been revoked", MCP_GRANT_FORBIDDEN);
    }
    if (grant.expiresAt <= now) {
        return new McpGrantError("MCP grant has expired", MCP_GRANT_INVALID);
    }
    if (!grant.scopes.every(isMcpScope)) {
        return new McpGrantError("MCP grant contains an unknown scope", MCP_GRANT_FORBIDDEN);
    }
    return null;
}

/** The JSON-RPC id of an MCP request, to answer it under. */
export function mcpRpcId(payload: unknown): string | number | null {
    return isRecord(payload) && (typeof payload.id === "string" || (typeof payload.id === "number" && Number.isFinite(payload.id)))
        ? payload.id
        : null;
}

export function mcpRpcError(payload: unknown, code: number, message: string) {
    return { jsonrpc: "2.0", id: mcpRpcId(payload), error: { code, message } };
}

/**
 * The error answer for a request the grant doesn't allow, or null to let it
 * through. Unknown methods and unknown tools fail closed.
 */
export function refuseMcpRequest(payload: unknown, grant: McpGrant, now: number) {
    if (grant.expiresAt <= now) {
        return mcpRpcError(payload, MCP_GRANT_INVALID, "MCP grant has expired");
    }
    if (!isRecord(payload) || typeof payload.method !== "string") {
        return mcpRpcError(payload, -32600, "One JSON-RPC 2.0 request or notification per message");
    }
    if (!MCP_ALLOWED_METHODS.has(payload.method)) {
        return mcpRpcError(payload, MCP_GRANT_FORBIDDEN, `MCP method "${payload.method}" is not allowed`);
    }
    if (payload.method === "tools/call") {
        const toolName = isRecord(payload.params) && typeof payload.params.name === "string" ? payload.params.name : "";
        if (!isMcpToolAllowedByScopes(toolName, grant.scopes)) {
            const needed = MCP_TOOL_REQUIRED_SCOPE[toolName] ?? "unknown";
            return mcpRpcError(
                payload,
                MCP_GRANT_FORBIDDEN,
                `MCP grant does not permit tool "${toolName}" (requires scope "${needed}")`,
            );
        }
    }
    return null;
}

/** Narrows a tools/list answer to the tools the grant allows. */
export function filterMcpAnswer(payload: unknown, answer: unknown, grant: McpGrant): unknown {
    if (
        !isRecord(payload) ||
        payload.method !== "tools/list" ||
        !isRecord(answer) ||
        !isRecord(answer.result) ||
        !Array.isArray(answer.result.tools)
    ) {
        return answer;
    }
    return {
        ...answer,
        result: {
            ...answer.result,
            tools: answer.result.tools.filter(
                (tool) => isRecord(tool) && typeof tool.name === "string" && isMcpToolAllowedByScopes(tool.name, grant.scopes),
            ),
        },
    };
}

export interface McpGrantDispatcherOptions {
    trustStore: CloudTrustStore;
    /** Local BlocksMcp server; each grant gets its own isolated McpSession. */
    mcp?: BlocksMcp;
    /** Custom handler (used in tests or when driving a custom MCP backend); receives the verified proof and per-grant session. */
    onRequest?: (req: { id: string; payload: unknown }, proof: VerifiedMcpGrant, session: McpSession | null) => Promise<unknown>;
    now?: () => number;
    maxSessions?: number;
    maxQueuedPerGrant?: number;
    maxInFlight?: number;
}

interface GrantSessionEntry {
    grantId: string;
    credentialId: string;
    meshId: string;
    expiresAt: number;
    scopes: readonly string[];
    session: McpSession | null;
    queue: Promise<unknown>;
    queued: number;
    lastUsedAt: number;
}

/**
 * Enforces per-call SignedMcpGrant verification, isolated per-grant MCP
 * sessions, bounded queues, and pre-dispatch re-checks so a grant revoked,
 * expired, or whose passkey was removed while queued never invokes a handler.
 */
export class McpGrantDispatcher {
    private readonly sessions = new Map<string, GrantSessionEntry>();
    private readonly now: () => number;
    private readonly maxSessions: number;
    private readonly maxQueuedPerGrant: number;
    private readonly maxInFlight: number;
    private readonly offChange: () => void;
    private inFlight = 0;
    private closed = false;

    constructor(private readonly opts: McpGrantDispatcherOptions) {
        this.now = opts.now ?? (() => Date.now());
        this.maxSessions = opts.maxSessions ?? MAX_MCP_GRANT_SESSIONS;
        this.maxQueuedPerGrant = opts.maxQueuedPerGrant ?? MAX_MCP_QUEUED_PER_GRANT;
        this.maxInFlight = opts.maxInFlight ?? MAX_MCP_IN_FLIGHT;
        this.offChange = opts.trustStore.onChange(() => this.sweepInvalidSessions());
    }

    /** Closes and removes any per-grant session whose grant is no longer valid. */
    sweepInvalidSessions(): void {
        const now = this.now();
        const linked = this.opts.trustStore.isLinked();
        const view = linked ? this.opts.trustStore.meshView() : null;
        const controllers = view ? Verified.expect(view.record, "link_record").record.controllers : [];
        for (const [grantId, entry] of [...this.sessions]) {
            const invalid =
                !linked ||
                !view ||
                view.meshId !== entry.meshId ||
                !controllers.some((c) => c.credentialId === entry.credentialId) ||
                this.opts.trustStore.isRevoked(grantId) ||
                entry.expiresAt <= now;
            if (invalid) {
                this.sessions.delete(grantId);
                entry.session?.close();
            }
        }
    }

    /** Calls running or queued behind another, across every grant (for diagnostics/tests). */
    callsInFlight(): number {
        return this.inFlight;
    }

    /** Number of active per-grant MCP sessions (for diagnostics/tests). */
    activeSessionCount(): number {
        return this.sessions.size;
    }

    close(): void {
        if (this.closed) return;
        this.closed = true;
        this.offChange();
        for (const entry of this.sessions.values()) {
            entry.session?.close();
        }
        this.sessions.clear();
    }

    /**
     * Handles one forwarded Cloud MCP message (`McpForward`), verifying the
     * SignedMcpGrant on every call and re-checking right before dispatch.
     */
    async handleForward(raw: Untrusted): Promise<{ kind: "mcp_response"; id: string; payload: unknown }> {
        let forward: McpForward;
        try {
            forward = decode(mcpForward, raw, "mcp");
        } catch (err) {
            throw new McpGrantError(err instanceof Error ? err.message : "Malformed MCP forward frame", MCP_GRANT_INVALID);
        }

        const reply = (payload: unknown) => ({ kind: "mcp_response" as const, id: forward.id, payload });
        if (this.closed) {
            return reply(mcpRpcError(forward.payload, MCP_GRANT_INVALID, "MCP dispatcher is closed"));
        }

        let proof: VerifiedMcpGrant;
        try {
            proof = await verifyMcpGrant(untrusted(forward.grant), this.opts.trustStore, this.now());
        } catch (err) {
            const code = err instanceof McpGrantError ? err.code : MCP_GRANT_INVALID;
            return reply(mcpRpcError(forward.payload, code, err instanceof Error ? err.message : "MCP grant invalid"));
        }

        const { grant, credentialId } = Verified.expect(proof, "mcp_grant");
        const earlyRefusal = refuseMcpRequest(forward.payload, grant, this.now());
        if (earlyRefusal) {
            return reply(earlyRefusal);
        }

        if (this.inFlight >= this.maxInFlight) {
            return reply(mcpRpcError(forward.payload, -32000, "Too many concurrent MCP requests"));
        }

        const entry = this.getOrCreateSession(grant, credentialId);
        if (!entry) {
            return reply(mcpRpcError(forward.payload, -32000, "Too many active MCP grant sessions"));
        }
        if (entry.queued >= this.maxQueuedPerGrant) {
            return reply(mcpRpcError(forward.payload, -32000, "Too many queued MCP requests for this grant"));
        }

        entry.queued++;
        entry.lastUsedAt = this.now();
        this.inFlight++;

        const run = async (): Promise<unknown> => {
            try {
                if (this.closed) {
                    return mcpRpcError(forward.payload, MCP_GRANT_INVALID, "MCP dispatcher is closed");
                }
                // Re-check trust, revocation, expiry, and scope right before dispatch
                const stillInvalid = checkGrantStillValid(proof, this.opts.trustStore, this.now());
                if (stillInvalid) {
                    this.evictSession(grant.grantId);
                    return mcpRpcError(forward.payload, stillInvalid.code, stillInvalid.message);
                }
                const lateRefusal = refuseMcpRequest(forward.payload, grant, this.now());
                if (lateRefusal) {
                    return lateRefusal;
                }

                let answer: unknown;
                if (this.opts.onRequest) {
                    answer = await this.opts.onRequest({ id: forward.id, payload: forward.payload }, proof, entry.session);
                } else if (entry.session) {
                    answer = await entry.session.handle(forward.payload);
                } else {
                    return mcpRpcError(forward.payload, -32603, "MCP handler not available");
                }
                return filterMcpAnswer(forward.payload, answer, grant);
            } catch (err) {
                return mcpRpcError(forward.payload, -32603, err instanceof Error ? err.message : "MCP handler failed");
            } finally {
                entry.queued--;
                this.inFlight--;
            }
        };

        const result = entry.queue.then(run, run);
        entry.queue = result.catch(() => {
            // quiet: errors are converted into JSON-RPC error payloads above
        });
        return reply(await result);
    }

    private getOrCreateSession(grant: McpGrant, credentialId: string): GrantSessionEntry | null {
        const existing = this.sessions.get(grant.grantId);
        if (existing) return existing;

        this.sweepInvalidSessions();
        if (this.sessions.size >= this.maxSessions) {
            // Evict the oldest idle session if possible; refuse if all are busy
            let oldestIdle: GrantSessionEntry | null = null;
            for (const candidate of this.sessions.values()) {
                if (candidate.queued === 0 && (!oldestIdle || candidate.lastUsedAt < oldestIdle.lastUsedAt)) {
                    oldestIdle = candidate;
                }
            }
            if (!oldestIdle) return null;
            this.evictSession(oldestIdle.grantId);
        }

        const session = this.opts.mcp
            ? this.opts.mcp.grantSession((name) => isMcpToolAllowedByScopes(name, grant.scopes))
            : null;
        const entry: GrantSessionEntry = {
            grantId: grant.grantId,
            credentialId,
            meshId: grant.meshId,
            expiresAt: grant.expiresAt,
            scopes: grant.scopes,
            session,
            queue: Promise.resolve(),
            queued: 0,
            lastUsedAt: this.now(),
        };
        this.sessions.set(grant.grantId, entry);
        return entry;
    }

    private evictSession(grantId: string): void {
        const entry = this.sessions.get(grantId);
        if (!entry) return;
        this.sessions.delete(grantId);
        entry.session?.close();
    }
}
