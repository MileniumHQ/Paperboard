// The storage devices plugged into the computer the tests run on, as a
// panel asks for them: read without failing on every release target, each
// at a folder that's there, in the computer the daemon is. Not the disk the
// system runs from.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { TEST_TIMEOUT_MS } from "testkit/wait";
import * as fs from "node:fs";
import * as path from "node:path";
import { startDaemon, type InProcessDaemon } from "testkit/inproc";
import type { Rpc } from "testkit/rpc";
import type { Device } from "@mileniumhq/paperapi";
import { windowsLetters } from "../../src/system/devices";

setDefaultTimeout(TEST_TIMEOUT_MS);

let daemon: InProcessDaemon;
let panel: Rpc;

beforeAll(async () => {
	daemon = await startDaemon();
	panel = await daemon.panelRpc("test.devices");
});
afterAll(async () => {
	// a start that failed leaves what there is to end
	await panel?.close();
	await daemon?.stop();
});

describe("devices on this system", () => {
	test("the devices plugged in are listed without failing, each at a folder that's there, in this computer", async () => {
		const { devices } = (await panel.ok("devices:list", {})) as { devices: Device[] };
		const { computers } = (await panel.ok("computers:list", {})) as { computers: { id: string; isThis: boolean }[] };
		const self = computers.find((c) => c.isThis)!.id;
		for (const device of devices) {
			expect(device).toMatchObject({ computer: self, kind: "storage" });
			expect(path.isAbsolute(device.mount)).toBe(true);
			expect(fs.statSync(device.mount).isDirectory()).toBe(true);
			expect(device.name).not.toBe("");
		}
		expect(new Set(devices.map((d) => d.id)).size).toBe(devices.length);
		if (process.platform === "win32") {
			const system = (process.env.SystemDrive ?? "C:").slice(0, 1).toUpperCase();
			expect((await windowsLetters()).map((l) => l.letter)).toContain(system);
			expect(devices.map((d) => d.mount)).not.toContain(`${system}:\\`);
		}
	});

	test("ejecting a device that isn't plugged in is refused with why", async () => {
		expect((await panel.fail("devices:eject", { id: "storage-0000000000000000" })).error).toBe("That device isn't plugged in.");
	});
});
