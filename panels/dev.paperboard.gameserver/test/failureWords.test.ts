import { describe, expect, test } from "bun:test";
import * as net from "node:net";
import { readableFailure } from "../src/lib/failure";
import { apiFetch } from "../src/lib/userAgent";

// a failed install or read says what happened in words, not in Node's
describe("failures in words", () => {
    test("a file where a folder belongs, and a site that can't be reached, are sentences that keep their code", () => {
        expect(readableFailure("EEXIST: file already exists, mkdir '/srv/paperboard/packages'")).toBe("/srv/paperboard/packages is a file where a folder belongs (EEXIST).");
        expect(readableFailure("Request failed: ECONNREFUSED: Unable to connect. Is the computer able to access the url?")).toBe(
            "The connection failed (ECONNREFUSED). Check the computer's internet connection, then try again.",
        );
        expect(readableFailure("Couldn't load the versions")).toBe("Couldn't load the versions");
    });

    test("a request no one answers names the site and keeps its code", async () => {
        // a port that was free a moment ago: nothing listens there
        const server = net.createServer();
        const port = await new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port)));
        await new Promise<void>((resolve) => server.close(() => resolve()));
        const failed = await apiFetch(`http://127.0.0.1:${port}/versions.json`).then(() => null, (err: Error & { code?: string }) => err);
        expect(failed?.message).toStartWith(`Couldn't reach 127.0.0.1:${port}`);
        expect(failed?.message).toEndWith("Check the computer's internet connection, then try again.");
        expect(failed?.code).toBeTruthy();
        // one called off is as it was
        const stop = new AbortController();
        stop.abort();
        await expect(apiFetch(`http://127.0.0.1:${port}/`, { signal: stop.signal })).rejects.toHaveProperty("name", "AbortError");
    });
});
