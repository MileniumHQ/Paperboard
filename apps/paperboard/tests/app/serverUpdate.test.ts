import { afterAll, describe, expect, test } from "bun:test";
import connectionPool from "../../src/main/communication/papercrane/ConnectionPool";
import type { UpdateTask } from "../../src/main/updatePlan";
import { taskJob } from "../../src/main/updateTasks";

// A Paperboard Server another app already updated refuses the release as not
// newer: that update is done, not failed. Anything else it refuses is the
// update's failure. One that runs as no service waits for someone to restart
// it, which is its own outcome; one a service manager restarts reports back.

const REFUSED = "Refusing update: 2.0.0 is not newer than the running 2.0.0";
const server = {
    version: "1.0.0" as string | null,
    recorded: [] as string[],
    answer: REFUSED as string,
    asked: 0,
};
const client = {
    updateCrane: async () => {
        if (server.answer === REFUSED) throw new Error(REFUSED);
        return server.answer;
    },
    getSystemInfo: async () => {
        server.asked++;
        if (server.version === null) throw new Error("not answering");
        return { version: server.version };
    },
    setConfig: async (key: string, value: { version: string }) => void server.recorded.push(`${key}=${value.version}`),
};
const realGetClient = connectionPool.getClient.bind(connectionPool);
connectionPool.getClient = (() => client) as unknown as typeof connectionPool.getClient;
afterAll(() => {
    connectionPool.getClient = realGetClient;
});

const task: UpdateTask = {
    type: "ext_crane",
    computerId: "far",
    version: "2.0.0",
    downloadUrl: "https://example.invalid/papercrane.tar.gz",
    name: "Paperboard Server",
    computerName: "Server",
    sha256: "a".repeat(64),
    signature: "signed",
};
const run = () => taskJob(task).run(() => undefined);

// Inventory: Updates — two apps updating one Paperboard Server.
describe("a Paperboard Server update another app made first", () => {
    test("one at the release is done, and its version recorded", async () => {
        Object.assign(server, { version: "2.0.0", recorded: [], answer: REFUSED });
        await run();
        expect(server.recorded).toEqual(["crane_version=2.0.0"]);
    });

    test("one past the release is done, and nothing older is recorded", async () => {
        Object.assign(server, { version: "2.1.0", recorded: [], answer: REFUSED });
        await run();
        expect(server.recorded).toEqual([]);
    });

    test("one still older, or that can't say, fails with why it refused", async () => {
        for (const version of ["1.0.0", null]) {
            Object.assign(server, { version, recorded: [], answer: REFUSED });
            await expect(run()).rejects.toThrow("not newer");
            expect(server.recorded).toEqual([]);
        }
    });
});

describe("a Paperboard Server update this app makes", () => {
    test("one that runs as no service waits for a restart at once, without asking for its version or recording one", async () => {
        Object.assign(server, { version: "1.0.0", recorded: [], answer: "awaiting-restart", asked: 0 });
        expect(await run()).toBe("awaiting-restart");
        expect(server.asked).toBe(0);
        expect(server.recorded).toEqual([]);
    });

    test("one its service manager restarts is done once it reports the release, and its version recorded", async () => {
        Object.assign(server, { version: "2.0.0", recorded: [], answer: "restarting", asked: 0 });
        expect(await run()).toBeUndefined();
        expect(server.asked).toBe(1);
        expect(server.recorded).toEqual(["crane_version=2.0.0"]);
    });
});
