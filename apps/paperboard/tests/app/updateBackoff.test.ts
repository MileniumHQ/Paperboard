import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { inUpdateBackoff, recordUpdateRun } from "../../src/main/updateBackoff";
import { tempDir } from "../platform/app/support/temp";

// Paperboard looks for updates at every launch, so restarting into a new
// version picks up the panel updates that waited on it. Only a run of failed
// looks holds the next launch's look back for a while.

const MINUTE = 60_000;

function runFile(contents?: object): string {
    const file = path.join(tempDir("update-backoff"), "last_update.json");
    if (contents) fs.writeFileSync(file, JSON.stringify(contents));
    return file;
}

describe("update backoff", () => {
    test("a launch right after a clean look still looks", () => {
        const file = runFile();
        recordUpdateRun(file, 0, 1_000);
        expect(inUpdateBackoff(file, 1_000 + MINUTE)).toBe(false);
    });

    test("a file a clean Beta 4 look wrote doesn't hold the launch back", () => {
        const file = runFile({ lastUpdate: 1_000, consecutiveFailures: 0 });
        expect(inUpdateBackoff(file, 1_000 + MINUTE)).toBe(false);
    });

    test("one failed look doesn't hold the next launch back", () => {
        const file = runFile();
        recordUpdateRun(file, 1, 1_000);
        expect(inUpdateBackoff(file, 1_000 + MINUTE)).toBe(false);
    });

    test("two failed looks in a row hold launches back for half an hour", () => {
        const file = runFile();
        recordUpdateRun(file, 1, 1_000);
        recordUpdateRun(file, 3, 2_000);
        expect(inUpdateBackoff(file, 2_000 + 29 * MINUTE)).toBe(true);
        expect(inUpdateBackoff(file, 2_000 + 30 * MINUTE)).toBe(false);
    });

    test("a clean look ends the backoff and the streak", () => {
        const file = runFile();
        recordUpdateRun(file, 1, 1_000);
        recordUpdateRun(file, 1, 2_000);
        recordUpdateRun(file, 0, 3_000);
        expect(inUpdateBackoff(file, 3_000 + MINUTE)).toBe(false);
        recordUpdateRun(file, 1, 4_000);
        expect(inUpdateBackoff(file, 4_000 + MINUTE)).toBe(false);
    });

    test("an unreadable file throws instead of counting as no backoff", () => {
        const file = runFile();
        fs.mkdirSync(file);
        expect(() => inUpdateBackoff(file)).toThrow();
    });
});
