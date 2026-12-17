// Paired computers for the Cloud tests: each a real paired list (Peers) with
// its trust store reading the link lines there, the way the daemon wires them,
// and the steps pairing and keeping up take between two of them.
import * as path from "node:path";
import { expect } from "bun:test";
import { approveDevice, readApprovalFragment, type RelyingParty, untrusted, type VerifiedLinkApproval } from "@mileniumhq/paperapi/cloud/trust";
import { tempDir } from "testkit/fs";
import { installPasskeys, type VirtualPasskey } from "testkit/lyingCloud";
import { CloudTrustStore } from "../../src/cloud/trustStore";
import { computerKey, printOf } from "../../src/peers/computerLine";
import type { NetworkPort } from "../../src/peers/networkPort";
import { PanelSync } from "../../src/peers/panelSync";
import { Peers } from "../../src/peers/peers";
import { PaperCraneAuth } from "../../src/security/auth";
import { loadOrCreateTlsIdentity } from "../../src/security/tlsIdentity";

const running: Peers[] = [];

/** stops every computer made since the last call; for afterEach */
export function stopComputers(): void {
    for (const peers of running.splice(0)) peers.stop();
}

/** a computer whose network is open, which asks nobody on its own; its Cloud keys are on its line */
export async function computer(port: number, dir = tempDir()) {
    const { cert } = loadOrCreateTlsIdentity(dir);
    const auth = new PaperCraneAuth(false, dir);
    const network = { current: () => ({ port, cert }), open: async () => ({ port, cert }), close: async () => undefined, isKept: () => true, stop: () => undefined };
    const peers = new Peers({ dir, auth, network: network as unknown as NetworkPort, panels: new PanelSync(path.join(dir, "sync")), installed: () => [], icon: "dns" });
    running.push(peers);
    const store = new CloudTrustStore(path.join(dir, "cloud"), peers.linkPort());
    await store.ready();
    const identity = await store.getIdentityKeyPair();
    // as DaemonCloud does once the store is ready: the paired list carries this computer's Cloud keys
    peers.setOwnCloud({ identityPublicKey: identity.publicKeyBase64Url, daemonTokenHash: store.daemonTokenHash(), sealPublicKey: store.sealKey().publicKey, os: "linux", arch: "x64", daemonVersion: "1.0.0" });
    const others = () => peers.peers().peers.map((p) => p.cert).sort();
    return { dir, cert, peers, store, identityKey: identity.publicKeyBase64Url, others, key: computerKey(printOf(cert)) };
}
export type Computer = Awaited<ReturnType<typeof computer>>;

/** `from` enters `to`'s code and joins its group */
export async function pair(from: Computer, to: Computer): Promise<void> {
    const { lines, cert } = await from.peers.invite();
    const answer = to.peers.join(cert, lines, "127.0.0.1");
    await from.peers.keep(answer, to.cert, { host: "127.0.0.1", port: 1 });
}

/** `from` hands its lines to `to`, and hears what that one knows */
export async function sync(from: Computer, to: Computer): Promise<void> {
    const token = from.peers.peers().peers.find((p) => p.cert === to.cert)!.token;
    await from.peers.invite();
    const lines = await from.peers.sharedLines();
    const removed = to.peers.removedLine(token);
    const answer = removed ? { lines: [removed] } : await to.peers.sync(token, lines, "127.0.0.1");
    await new Promise((resolve) => setImmediate(resolve));
    await from.peers.mergeSharedLines(answer.lines);
}

/** every computer syncs with each one it lists, round after round, as their rounds would */
export async function settleAll(...computers: Computer[]): Promise<void> {
    for (let round = 0; round < 4; round++) {
        for (const from of computers) {
            for (const to of computers) {
                if (from === to || !from.others().includes(to.cert)) continue;
                // quiet: one that hasn't heard of the other yet turns it away until a later round
                await sync(from, to).catch((err: { code?: string }) => expect(err.code).toBe("FORBIDDEN"));
            }
        }
    }
}

/** links `c` with a touch of `passkey` on the approval page, the answer handed over as Cloud would carry it */
export async function linkWith(c: Computer, passkey: VirtualPasskey, rp: RelyingParty, target: { cloudOrigin: string; appOrigin: string }, accountId = "acct-1"): Promise<VerifiedLinkApproval> {
    const started = await c.store.startLink(target);
    const approval = await readApprovalFragment(started.fragment);
    const approvalId = base64Url(32);
    const nonce = base64Url(32);
    const undo = installPasskeys([passkey], target.appOrigin);
    let approved;
    try {
        approved = await approveDevice({
            approval,
            approvalId,
            info: { approvalId, nonce, secretHash: started.secretHash, membersDigest: started.membersDigest },
            passkeys: untrusted([{ credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose }]),
            rp,
        });
    } finally {
        undo();
    }
    const link = approved.link!;
    return c.store.finishLink(untrusted({ approvalId, nonce, credentialId: link.credentialId, publicKeyCose: link.publicKeyCose, assertion: approved.assertion, proof: link.proof }), accountId);
}

const base64Url = (bytes: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");
