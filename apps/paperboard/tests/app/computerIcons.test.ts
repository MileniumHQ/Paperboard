// A computer's icon, as the app keeps it: an icon that isn't one never costs
// the other computers, and a daemon from before icons still brings its list.
import { afterAll, beforeEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { tempDir } from "testkit/fs";
import { loadOrCreateTlsIdentity } from "daemon/security/tlsIdentity";
import { ConnectionPool } from "../../src/main/communication/papercrane/ConnectionPool";

const file = () => path.join(process.env.PAPERBOARD_DIR!, "local", "paired_computers.json");
const local = { id: "local", name: "This Computer", host: "127.0.0.1", port: 45464, isLocal: true };
const remote = (id: string, icon: unknown) => ({ id, name: id, host: "10.0.0.2", port: 45464, token: `token-${id}`, cert: `cert-${id}`, icon, isLocal: false });

beforeEach(() => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify({ computers: [{ ...local, icon: "dns" }] }));
});
afterAll(() => fs.rmSync(file(), { force: true }));

async function openPool(): Promise<ConnectionPool> {
    const pool = new ConnectionPool();
    await pool.localRecorded;
    return pool;
}

/** This computer's daemon answering peer:list as `listed`, and a client for each computer it brings that never dials out. */
function answering(pool: ConnectionPool, listed: unknown): () => Promise<void> {
    const client = (call: (action: string) => Promise<unknown>) => ({
        call,
        on: () => undefined,
        disconnect: () => undefined,
        retarget: () => undefined,
        getStatus: () => ({ connected: false, isRemote: true, host: "10.0.0.3", port: 45464 }),
    });
    const clients = (pool as unknown as { clients: Map<string, unknown> }).clients;
    clients.set("local", client(async (action) => {
        if (action !== "peer:list") throw new Error(`Unknown action: ${action}`);
        return listed;
    }));
    const peers = (listed as { peers: { id: string }[] }).peers;
    for (const peer of peers) clients.set(peer.id, client(async () => undefined));
    return () => (pool as unknown as { syncPeers: () => Promise<void> }).syncPeers();
}

const workshop = (over: Record<string, unknown> = {}) => {
    const { cert } = loadOrCreateTlsIdentity(tempDir());
    return { id: "workshop-id", name: "Workshop", host: "10.0.0.3", port: 45464, cert, token: "their-token", state: "paired", ...over };
};

test("one saved icon that isn't one leaves out that computer alone", async () => {
    fs.writeFileSync(file(), JSON.stringify({ computers: [local, remote("broken", "emoji:abc"), remote("fine", "monogram:PB")] }));
    const pool = await openPool();
    expect(pool.loadError).toBeNull();
    expect(pool.getComputer("broken")).toBeUndefined();
    expect(pool.getComputer("fine")).toMatchObject({ icon: "monogram:PB", token: "token-fine" });
});

// TODO(remove after v0.7): a v0.5 daemon lists no icons
test("a daemon from before icons still brings the computers it pairs, and their icons stay", async () => {
    const pool = await openPool();
    const peer = workshop();
    await answering(pool, { peers: [peer], over: [], open: true })();
    const listed = pool.listComputers();
    expect(listed.find((c) => c.id === "local")).toMatchObject({ icon: "dns" });
    expect(listed.find((c) => c.id === "local")).not.toHaveProperty("customIcon");
    expect(listed.find((c) => c.sharedId !== undefined && !c.isLocal)).toMatchObject({ name: "Workshop" });
});

test("a chosen icon is listed as chosen, and one that isn't an icon takes nothing in", async () => {
    const pool = await openPool();
    const peer = workshop({ icon: "emoji:🦊", customIcon: "emoji:🦊" });
    await answering(pool, { icon: "dns", peers: [peer], over: [], open: true })();
    const added = pool.listComputers().find((c) => !c.isLocal);
    expect(added).toMatchObject({ name: "Workshop", icon: "emoji:🦊", customIcon: "emoji:🦊" });
    expect(pool.getComputer("local")?.customIcon).toBeUndefined();

    const other = workshop({ id: "other-id", name: "Other", icon: 42 });
    await expect(answering(pool, { icon: "dns", peers: [peer, other], over: [], open: true })()).rejects.toThrow("Invalid computer icon");
    expect(pool.listComputers().some((c) => c.name === "Other")).toBe(false);
});
