// What a release publishes, read by the program that gets it: the feed as scripts/publish makes it, and Papercrane. It
// needs `cargo build -p daemon`.
import { afterAll, expect, test } from "bun:test";
import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostTarget } from "../../../scripts/publish/binaries";
import { buildLatestYml, feedOf, osOf, paperboardPackages, r2YmlKey } from "../../../scripts/publish/publishLib";
import { releaseMessage, signRelease } from "../../../scripts/publish/releaseSigning";

const target = hostTarget();
const program = join(process.env.CARGO_TARGET_DIR ?? join(import.meta.dir, "../../../target"), "debug", osOf(target) === "windows" ? "papercrane.exe" : "papercrane");
const home = mkdtempSync(join(tmpdir(), "paperboard-update-"));
const { privateKey, publicKey } = generateKeyPairSync("ed25519");

const bytes = Buffer.from("the new package");
const sha512 = createHash("sha512").update(bytes).digest("base64");
// A Mac has nothing beside its zip
const [file, kind] = { linux: [paperboardPackages(target, "99.0.0")[0]?.releaseFile, "deb"], macos: [`paperboard-${target}.zip`, "zip"], windows: [`paperboard-${target}-setup.exe`, "exe"] }[osOf(target)] as [string, string];

let signature = signRelease(privateKey, releaseMessage.app("99.0.0", file, sha512));
const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
        const path = new URL(request.url).pathname;
        const feed = buildLatestYml(feedOf(target), "99.0.0", [{ target, file, sha512, size: bytes.length, signature }], new Date().toISOString());
        if (path === `/${r2YmlKey(feedOf(target))}`) return new Response(feed.text);
        return path === `/pb/99.0.0/${file}` ? new Response(bytes) : new Response("nothing", { status: 404 });
    },
});
afterAll(() => {
    server.stop(true);
    rmSync(home, { recursive: true, force: true });
});

async function update(): Promise<unknown[]> {
    await Bun.write(join(home, "local/endpoints.json"), JSON.stringify({ paperboard: { downloads: `http://127.0.0.1:${server.port}/pb` } }));
    const key = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
    const env = { ...process.env, PAPERBOARD_DIR: home, PAPERBOARD_RELEASE_PUBLIC_KEY: key };
    const child = Bun.spawn([program, "update-app", kind], { env, stdout: "pipe", stderr: "ignore" });
    const said = await new Response(child.stdout).text();
    return said.trim().split("\n").map((line) => JSON.parse(line));
}

test("Papercrane gets the app that a release publishes", async () => {
    if (!existsSync(program)) throw new Error(`${program} isn't built`);
    const [found, ready] = (await update()) as [unknown, { Ready: { file: string } }];
    expect(found).toEqual({ Found: { version: "99.0.0" } });
    expect(ready.Ready).toMatchObject({ version: "99.0.0", sha512: Buffer.from(sha512, "base64").toString("hex") });
    expect(readFileSync(ready.Ready.file)).toEqual(bytes);

    signature = signRelease(generateKeyPairSync("ed25519").privateKey, releaseMessage.app("99.0.0", file, sha512));
    expect((await update())[1]).toMatchObject({ Failed: { why: { en: "Paperboard isn't signed by Paperboard, so it wasn't used." } } });
});
