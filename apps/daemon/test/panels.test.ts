import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { PaperCraneEngine } from "../src/engine/index";
import { describeUnavailablePanelPath } from "../src/engine/panels";
import { dataDir, tempDir } from "testkit/fs";

describe("unavailable panel folder handling", () => {
	test("names the unplugged Windows drive when a linked panel points to a missing drive letter", () => {
		expect(
			describeUnavailablePanelPath("E:\\Paperboard\\dev-panel", (root) => root === "C:\\"),
		).toBe("Its folder (E:\\Paperboard\\dev-panel) is on drive E:, which isn't connected right now.");

		expect(
			describeUnavailablePanelPath("\\\\?\\d:\\panels\\my-panel", () => false),
		).toBe("Its folder (d:\\panels\\my-panel) is on drive D:, which isn't connected right now.");
	});

	test("reports a missing linked folder cleanly when the drive is connected or on POSIX", () => {
		expect(
			describeUnavailablePanelPath("C:\\Paperboard\\missing-panel", (root) => root === "C:\\"),
		).toBe("Its linked folder (C:\\Paperboard\\missing-panel) couldn't be found.");

		expect(
			describeUnavailablePanelPath("/mnt/usb/missing-panel"),
		).toBe("Its linked folder (/mnt/usb/missing-panel) couldn't be found.");

		expect(describeUnavailablePanelPath(null)).toBe("Its folder couldn't be found.");
	});

	test("listPanels reports a broken panel symlink cleanly instead of raw ENOENT stat", async () => {
		const dir = dataDir();
		const engine = new PaperCraneEngine(dir);
		const missingTarget = path.join(tempDir(), "unplugged-drive", "my-panel");
		fs.symlinkSync(missingTarget, path.join(dir, "panels", "dev.test.unplugged"));

		const result = await engine.listPanels();
		expect(result.panels).toEqual([]);
		expect(result.invalid).toHaveLength(1);
		expect(result.invalid[0]!.id).toBe("dev.test.unplugged");
		expect(result.invalid[0]!.error).not.toContain("ENOENT");
		expect(result.invalid[0]!.error).toContain("couldn't be found");
	});
});
