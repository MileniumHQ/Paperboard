#!/usr/bin/env bun
// v0.5's own code, in target/v0.5: the tests that meet a computer with v0.5, or take over what it
// left running, have the real thing at the other end (packages/testkit/src/older.rs asks for it).
// It comes out of this repository's history, so none of it is kept twice. TODO(remove after v0.7)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The last commit of `main` with only v0.5 in it. */
const COMMIT = "28d9b840dbe4eb517141493c3b4c9b0f8c5a4846";
const NEEDED = ["package.json", "bun.lock", ":(glob)*/*/package.json", "apps/daemon", "apps/paperboard/src/shared", "apps/paperboard/electron-builder.yml", "packages/paperapi", "packages/release"];

const root = join(import.meta.dir, "../..");
export const place = join(root, "target/v0.5");
/** Written last, so it's only there when everything else is. */
const mark = join(place, "whole");
const wanted = [COMMIT, ...NEEDED].join("\n");

function run(command: string, args: string[], cwd = root): void {
    const { status, error } = spawnSync(command, args, { cwd, stdio: ["ignore", "ignore", "inherit"] });
    if (error) throw error;
    if (status !== 0) throw new Error(`${command} ${args[0]} failed (${status})`);
}

if (!existsSync(mark) || readFileSync(mark, "utf8") !== wanted) {
    rmSync(place, { recursive: true, force: true });
    mkdirSync(place, { recursive: true });
    // A checkout of CI has only its own commit
    if (spawnSync("git", ["cat-file", "-e", `${COMMIT}^{commit}`], { cwd: root }).status !== 0) run("git", ["fetch", "--depth", "1", "origin", COMMIT]);
    run("git", ["archive", "-o", join(place, "v0.5.tar"), COMMIT, "--", ...NEEDED]);
    run("tar", ["-xf", "v0.5.tar"], place);
    unlinkSync(join(place, "v0.5.tar"));
    const only = ["daemon", "@mileniumhq/paperapi", "@mileniumhq/release"].flatMap((name) => ["--filter", name]);
    run("bun", ["install", "--frozen-lockfile", "--linker", "hoisted", ...only], place);
    writeFileSync(mark, wanted);
}
