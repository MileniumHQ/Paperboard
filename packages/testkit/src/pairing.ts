import * as path from "node:path";
import { plainCode, proveCode } from "daemon/security/pairingCode";
import { readTlsCert } from "daemon/security/tlsIdentity";
import type { CraneProcess } from "./crane";
import { Rpc } from "./rpc";
import { waitFor } from "./wait";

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

/** a running crane, as pairing needs it: one a test started, or one an app runs in itself */
export type PairableCrane = Pick<CraneProcess, "dataDir" | "port" | "url" | "rpc">;

/** Pairs `far` into `near`'s computers the way the app does, and waits until both know it. */
export async function pairCranes(near: PairableCrane, far: PairableCrane): Promise<void> {
	const here = await near.rpc();
	const there = await far.rpc();
	const pairer = await Rpc.open(far.url);
	try {
		const { code } = await there.ok("system:pairing-start");
		const invitation = await here.ok("peer:invite");
		await pairWith((action, params) => pairer.ok(action, params), code, "test");
		const joined = await pairer.ok("peer:join", { from: invitation.cert, lines: invitation.lines });
		await pairer.ok("auth:revoke-self");
		await here.ok("peer:keep", { answer: joined, cert: readTlsCert(path.join(far.dataDir, "local"))!, host: "127.0.0.1", port: far.port });
		await waitFor("the two to know each other", async () => (await here.ok("peer:list")).peers.some((p: { state: string }) => p.state === "paired"));
	} finally {
		await Promise.all([here.close(), there.close(), pairer.close()]);
	}
}
