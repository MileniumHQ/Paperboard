import { base64UrlEncode, type McpScope } from "@mileniumhq/paperapi/cloud";
import { mcpGrant, passkeyAssert, type SignedMcpGrant } from "@mileniumhq/paperapi/cloud/trust";

export async function signMcpGrant(input: {
    meshId: string;
    computerId: string;
    clientName: string;
    scopes: McpScope[];
    expiresInDays: number;
    passkeyId: string;
}): Promise<SignedMcpGrant> {
    const grant = mcpGrant({
        grantId: base64UrlEncode(crypto.getRandomValues(new Uint8Array(32))),
        meshId: input.meshId,
        computerId: input.computerId,
        clientName: input.clientName,
        scopes: [...input.scopes].sort(),
        expiresAt: Date.now() + input.expiresInDays * 86_400_000,
    }, "grant");
    const assertion = await passkeyAssert({ kind: "mcp_grant", grant }, { rpId: window.location.hostname, allow: [input.passkeyId] });
    return { grant, credentialId: assertion.rawId, assertion };
}
