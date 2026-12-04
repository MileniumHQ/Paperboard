// A storage device as a backup location on every release target: Paperboard's
// folder on it is hidden (a dot everywhere but Windows, which needs the
// attribute), and a file is flushed onto it and read back the same.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { TEST_TIMEOUT_MS } from "testkit/wait";
import { dataDir, tempDir } from "testkit/fs";
import { PaperCraneEngine } from "../../src/engine/index";
import { BackupService } from "../../src/backups/service";
import { DRIVE_FOLDER } from "../../src/backups/deviceStore";
import { DeviceWatch, deviceId } from "../../src/system/devices";
import { peersAlone } from "../helpers/backups";

setDefaultTimeout(TEST_TIMEOUT_MS);

describe("a storage device as a backup location on this system", () => {
	test("its folder is hidden, and a file put on it is read back the same", async () => {
		const mount = path.join(tempDir(), "USB");
		fs.mkdirSync(mount);
		const watch = new DeviceWatch({ read: async () => [{ mount, name: "USB" }] }, 60_000);
		const { locations } = new BackupService(new PaperCraneEngine(dataDir()), {}, watch);
		locations.usePeers(peersAlone());
		const added = await locations.add({ kind: "device", label: "USB", deviceId: deviceId({ mount }) });

		const folder = path.join(mount, DRIVE_FOLDER);
		if (process.platform === "win32") {
			// attrib prints the attributes, then the path
			const said = execFileSync("attrib", [folder], { encoding: "utf8", windowsHide: true });
			expect(said.slice(0, said.indexOf(folder))).toContain("H");
		}

		const part = path.join(tempDir(), "part");
		fs.writeFileSync(part, "backup bytes");
		const { store } = await locations.shelfAt(added.id);
		await store.put("p/_panel/a.pbbackup", { path: part, start: 0, size: 12 });
		expect(fs.readdirSync(path.join(folder, "backups", "p", "_panel"))).toEqual(["a.pbbackup"]);
		const back = path.join(tempDir(), "back");
		await store.get("p/_panel/a.pbbackup", back, 1024);
		expect(fs.readFileSync(back, "utf8")).toBe("backup bytes");
	});
});
