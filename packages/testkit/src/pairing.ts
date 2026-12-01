import { plainCode, proveCode } from "daemon/security/pairingCode";

/**
 * Pairs over `call` with the code a daemon shows, the way an app does, and
 * resolves with the daemon's answer. `certificate` is the fingerprint the
 * socket was served with; a plain socket has none.
 */
export async function pairWith(call: (action: string, params: Record<string, unknown>) => Promise<any>, code: string, clientName?: string, certificate = ""): Promise<any> {
	const proof = await proveCode(plainCode(code));
	const { response } = await call("auth:pair-begin", { request: proof.request });
	const finish = proof.finish(response, certificate);
	if (finish === null) throw new Error("that code didn't match");
	return call("auth:pair", { finish, clientName });
}
