// Panel secrets through the secrets RPC (src/rpc/secrets.ts): each panel's
// own vault by default, kept whole when a call fails, and a failure said in
// the language Paperboard shows.
import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { setLanguage } from "@mileniumhq/paperapi/strings";
import { SECRET_MAX_LENGTH } from "../src/security/credentials";
import { startDaemon, stopDaemon } from "testkit/inproc";
import { TEST_TIMEOUT_MS } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS);
afterEach(async () => {
    await stopDaemon();
    setLanguage("en");
});

test("in Spanish, a panel keeps and reads its own secrets, a refused one leaves the old value, and a failure is said in Spanish", async () => {
    const daemon = await startDaemon();
    await (await daemon.rpc()).ok("system:language", { language: "es-419" });
    const owner = await daemon.panelRpc("test.vault");
    await owner.ok("secrets:set", { panelId: "test.vault", name: "token", value: "tok-42" });
    expect(await owner.ok("secrets:get", { panelId: "test.vault", name: "token" })).toEqual({ found: true, value: "tok-42" });
    expect((await owner.ok("secrets:list", { panelId: "test.vault" })).keys).toEqual(["token"]);

    // too long: refused, and what was kept stays
    expect((await owner.fail("secrets:set", { panelId: "test.vault", name: "token", value: "x".repeat(SECRET_MAX_LENGTH + 1) })).code).toBe("INVALID_PARAMS");
    expect(await owner.ok("secrets:get", { panelId: "test.vault", name: "token" })).toEqual({ found: true, value: "tok-42" });

    // a failure with nothing to say of its own is named in Spanish
    const broken = spyOn(daemon.instance.engine, "getSecret").mockImplementation(() => { throw new Error(""); });
    try {
        expect((await owner.fail("secrets:get", { panelId: "test.vault", name: "token" })).error).toBe("Falló la operación de los secretos");
    } finally {
        broken.mockRestore();
    }

    // another panel's own vault holds none of them
    const other = await daemon.panelRpc("test.other");
    expect(await other.ok("secrets:get", { panelId: "test.other", name: "token" })).toEqual({ found: false, value: null });
    expect((await other.ok("secrets:list", { panelId: "test.other" })).keys).toEqual([]);
    expect((await owner.ok("secrets:delete", { panelId: "test.vault", name: "token" })).deleted).toBe(true);
});
