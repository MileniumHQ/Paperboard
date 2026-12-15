// Passkey-signed MCP grants: the one place the daemon decides whether a grant
// holds for this computer and which tools it lets an agent call. Both the E2E
// tunnel and Cloud's direct MCP requests go through here.

import {
    base64UrlEncode,
    sha256,
    verifyWebAuthnAssertion,
    type McpScope,
    type McpSignedGrant,
    type WebAuthnAssertionPayload,
} from "@mileniumhq/paperapi/cloud";
import { passkeySite, type CloudLinkRecord, type CloudTrustStore } from "./trustStore";

const encoder = new TextEncoder();

export const MCP_TOOL_REQUIRED_SCOPE: Record<string, McpScope> = {
    search_blocks: "discover",
    block_choices: "discover",
    block_field: "read",
    read_block: "read",
    run_block: "run",
    run_dangerous_block: "run_dangerous",
};

const MCP_SCOPES: readonly McpScope[] = ["discover", "read", "run", "run_dangerous"];

/** JSON-RPC error codes a refused grant answers with. */
export const MCP_GRANT_INVALID = -32001;
export const MCP_GRANT_FORBIDDEN = -32003;

/** A grant this computer won't honor, with the JSON-RPC code to answer it with. */
export class McpGrantError extends Error {
    constructor(
        message: string,
        readonly code: number = MCP_GRANT_INVALID,
    ) {
        super(message);
    }
}

/**
 * Computes the canonical WebAuthn challenge string for an McpSignedGrant.
 * Both the owner's consent flow (signing) and the daemon (verifying) compute this exact value.
 */
export async function computeMcpGrantChallenge(grant: Omit<McpSignedGrant, "webauthn">): Promise<string> {
    const canonical = JSON.stringify({
        version: grant.version,
        grantId: grant.grantId,
        accountId: grant.accountId,
        clientId: grant.clientId,
        clientName: grant.clientName,
        scopes: [...grant.scopes].sort(),
        computerIds: [...grant.computerIds].sort(),
        issuedAt: grant.issuedAt,
        expiresAt: grant.expiresAt,
        passkeyId: grant.passkeyId,
    });
    const digest = await sha256(encoder.encode(`paperboard-mcp-grant-v1:${canonical}`));
    return base64UrlEncode(digest);
}

/** Returns whether the given MCP tool name is permitted by the grant's scopes. */
export function isMcpToolAllowedByScopes(toolName: string, scopes: readonly McpScope[]): boolean {
    const required = MCP_TOOL_REQUIRED_SCOPE[toolName];
    if (!required) return false;
    return scopes.includes(required);
}

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isStringList(v: unknown): v is string[] {
    return Array.isArray(v) && v.every((item) => typeof item === "string");
}

function isAssertion(v: unknown): v is WebAuthnAssertionPayload {
    return (
        isRecord(v) &&
        typeof v.id === "string" &&
        typeof v.rawId === "string" &&
        v.type === "public-key" &&
        isRecord(v.response)
    );
}

/** Checks a grant's shape; Cloud relays it, so nothing about it is assumed. */
export function parseMcpGrant(grant: unknown): McpSignedGrant {
    if (!isRecord(grant) || grant.version !== 1) throw new McpGrantError("Missing or invalid MCP signed grant");
    const { grantId, accountId, clientId, clientName, scopes, computerIds, issuedAt, expiresAt, passkeyId, webauthn } =
        grant;
    if (
        typeof grantId !== "string" ||
        typeof accountId !== "string" ||
        typeof clientId !== "string" ||
        typeof clientName !== "string" ||
        typeof passkeyId !== "string" ||
        typeof issuedAt !== "number" ||
        typeof expiresAt !== "number" ||
        !isStringList(computerIds) ||
        !isStringList(scopes) ||
        !scopes.every((scope) => MCP_SCOPES.includes(scope as McpScope)) ||
        !isAssertion(webauthn)
    ) {
        throw new McpGrantError("Missing or invalid MCP signed grant");
    }
    if (webauthn.id !== passkeyId || webauthn.rawId !== passkeyId) {
        throw new McpGrantError("MCP grant passkey mismatch");
    }
    return {
        version: 1,
        grantId,
        accountId,
        clientId,
        clientName,
        scopes: scopes as McpScope[],
        computerIds,
        issuedAt,
        expiresAt,
        passkeyId,
        webauthn,
    };
}

/**
 * Verifies a grant for this computer: right account and computer, unexpired,
 * signed by a passkey pinned here over exactly these terms. Throws
 * McpGrantError saying why not.
 */
export async function verifyMcpGrant(
    raw: unknown,
    link: CloudLinkRecord,
    trustStore: CloudTrustStore,
    now: number,
): Promise<McpSignedGrant> {
    const grant = parseMcpGrant(raw);
    if (grant.accountId !== link.accountId) throw new McpGrantError("MCP grant account mismatch", MCP_GRANT_FORBIDDEN);
    if (!grant.computerIds.includes("*") && !grant.computerIds.includes(link.computerId)) {
        throw new McpGrantError("MCP grant does not cover this computer", MCP_GRANT_FORBIDDEN);
    }
    if (grant.expiresAt <= now) throw new McpGrantError("MCP grant has expired");
    const pinned = trustStore.getPinnedPasskey(grant.passkeyId);
    if (!pinned) throw new McpGrantError("MCP grant passkey is not pinned on this computer");
    try {
        // a grant is one signature reused for every request, so it has no count to advance
        await verifyWebAuthnAssertion({
            payload: grant.webauthn,
            publicKeyCose: pinned.publicKeyCose,
            expectedChallenge: await computeMcpGrantChallenge(grant),
            ...passkeySite(link.appOrigin),
            requireUserVerification: true,
        });
    } catch (err) {
        throw new McpGrantError(err instanceof Error ? err.message : "MCP grant signature invalid");
    }
    return grant;
}

/** The JSON-RPC id of an MCP request, to answer it under. */
export function mcpRpcId(payload: unknown): string | number | null {
    return isRecord(payload) && (typeof payload.id === "string" || typeof payload.id === "number") ? payload.id : null;
}

export function mcpRpcError(payload: unknown, code: number, message: string) {
    return { jsonrpc: "2.0", id: mcpRpcId(payload), error: { code, message } };
}

/**
 * The error answer for a request the grant doesn't allow, or null to let it
 * through. A tools/call names its tool in params; one that doesn't is refused.
 */
export function refuseMcpRequest(payload: unknown, grant: McpSignedGrant, now: number) {
    if (grant.expiresAt <= now) return mcpRpcError(payload, MCP_GRANT_INVALID, "MCP grant has expired");
    if (!isRecord(payload) || payload.method !== "tools/call") return null;
    const toolName = isRecord(payload.params) && typeof payload.params.name === "string" ? payload.params.name : "";
    if (isMcpToolAllowedByScopes(toolName, grant.scopes)) return null;
    const needed = MCP_TOOL_REQUIRED_SCOPE[toolName] ?? "unknown";
    return mcpRpcError(
        payload,
        MCP_GRANT_FORBIDDEN,
        `MCP grant does not permit tool "${toolName}" (requires scope "${needed}")`,
    );
}

/** Narrows a tools/list answer to the tools the grant allows. */
export function filterMcpAnswer(payload: unknown, answer: unknown, grant: McpSignedGrant): unknown {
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
