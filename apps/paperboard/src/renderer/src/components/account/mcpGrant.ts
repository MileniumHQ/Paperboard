// Signing an MCP grant with a passkey: the owner's consent page signs exactly
// what the daemon checks (apps/daemon/src/cloud/relayClient.ts,
// computeMcpGrantChallenge), so a computer runs tools only for what its
// owner approved, whatever Cloud says.
import { sha256, type McpScope, type McpSignedGrant } from "@mileniumhq/paperapi/cloud";
import { assertPasskey } from "./passkeys";

const encoder = new TextEncoder();

/** the bytes a grant's passkey signs: the daemon expects their base64url as the challenge */
export async function mcpGrantChallenge(grant: Omit<McpSignedGrant, "webauthn">): Promise<Uint8Array> {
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
    return sha256(encoder.encode(`paperboard-mcp-grant-v1:${canonical}`));
}

/** a grant signed by the passkey this session signed in with */
export async function signMcpGrant(input: {
    accountId: string;
    clientId: string;
    clientName: string;
    scopes: McpScope[];
    computerIds: string[];
    expiresInDays: number;
    passkeyId: string;
    rpId: string;
}): Promise<McpSignedGrant> {
    const issuedAt = Date.now();
    const unsigned: Omit<McpSignedGrant, "webauthn"> = {
        version: 1,
        grantId: crypto.randomUUID(),
        accountId: input.accountId,
        clientId: input.clientId,
        clientName: input.clientName,
        scopes: input.scopes,
        computerIds: input.computerIds,
        issuedAt,
        expiresAt: issuedAt + input.expiresInDays * 24 * 60 * 60 * 1000,
        passkeyId: input.passkeyId,
    };
    const webauthn = await assertPasskey({ challenge: await mcpGrantChallenge(unsigned), rpId: input.rpId, allow: [input.passkeyId] });
    return { ...unsigned, webauthn };
}
