// A computer that runs v0.5: its own code for paired computers, told what to do one JSON line at
// a time, so the tests of `group` have the real thing at the other end.
import * as path from "node:path";
import { createInterface } from "node:readline";
import { proveCode, ShownCode } from "../../../target/v0.5/apps/daemon/src/security/pairingCode";
import { certFingerprint } from "../../../target/v0.5/apps/daemon/src/security/pinnedTls";
import { PaperCraneAuth } from "../../../target/v0.5/apps/daemon/src/security/auth";
import { loadOrCreateTlsIdentity } from "../../../target/v0.5/apps/daemon/src/security/tlsIdentity";
import type { NetworkPort } from "../../../target/v0.5/apps/daemon/src/peers/networkPort";
import { peerTokens } from "../../../target/v0.5/apps/daemon/src/peers/peerToken";
import { Peers } from "../../../target/v0.5/apps/daemon/src/peers/peers";
import { PanelSync } from "../../../target/v0.5/apps/daemon/src/peers/panelSync";

const dir = process.argv[2]!;
const identity = loadOrCreateTlsIdentity(dir);
const network = { current: () => address, open: async () => address, close: async () => undefined, isKept: () => true, stop: () => undefined };
const address = { port: 45464, cert: identity.cert };
const panels = new PanelSync(path.join(dir, "sync"));
const peers = new Peers({
    dir,
    auth: new PaperCraneAuth(false, dir),
    network: network as unknown as NetworkPort,
    panels,
    installed: () => [{ id: "terminal", version: "0.5.0" }],
    icon: "dns",
});

let shown: Awaited<ReturnType<typeof ShownCode.create>>;
let answered: ReturnType<typeof shown.answer>;
let typed: Awaited<ReturnType<typeof proveCode>>;

const does: Record<string, (told: any) => unknown> = {
    cert: () => identity.cert,
    tokens: ({ cert }) => peerTokens(identity, cert),
    lines: () => peers.sharedLines(),
    names: () => peers.peers().peers.map((peer) => peer.name).sort(),
    invite: async () => (await peers.invite()).lines,
    join: ({ cert, lines }) => peers.join(cert, lines, "192.168.1.9"),
    keep: ({ cert, answer }) => peers.keep(answer, cert, { host: "192.168.1.9", port: 45464 }),
    removed: ({ token }) => peers.removedLine(token),
    sync: ({ token, lines }) => peers.sync(token, lines, "192.168.1.9"),
    remove: ({ cert }) => peers.remove(cert),
    rename: ({ name }) => peers.rename(undefined, name),
    share: ({ panel, key, value }) => void panels.set(panel, ...(key.split("/") as [string, string]), value),
    fingerprints: () => panels.fingerprints(),
    // it calls, as one that differs does
    exchange: ({ panel, list }) => (panels.take(panel, list), panels.list(panel)),
    show: async ({ code }) => void (shown = await ShownCode.create(code, certFingerprint(identity.cert))),
    answer: ({ request }) => (answered = shown.answer(request)).response,
    proven: ({ finish }) => answered.proven(finish),
    type: async ({ code }) => (typed = await proveCode(code)).request,
    finish: ({ response, fingerprint }) => typed.finish(response, fingerprint),
};

for await (const line of createInterface({ input: process.stdin })) {
    const told = JSON.parse(line);
    let said;
    try {
        said = { ok: (await does[told.do]!(told)) ?? null };
        // what it follows an answer with is done too
        await new Promise((resolve) => setImmediate(resolve));
    } catch (error) {
        said = { error: String(error) };
    }
    // its log goes to the same place
    process.stdout.write(`\n> ${JSON.stringify(said)}\n`);
}
process.exit();
