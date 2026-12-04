// What a backup location is called when Paperboard names it: a storage
// device by its name without the Windows drive letter, never one already
// taken, and never longer than the daemon takes.
import { describe, expect, test } from "bun:test";
import { LOCATION_LABEL_MAX } from "@mileniumhq/paperapi";
import { deviceLocationLabel, uniqueLocationLabel } from "../../src/renderer/src/components/backups/locationLabel";

describe("location names", () => {
	test("a Windows drive is named without its letter, and a taken name gets a number", () => {
		expect(deviceLocationLabel("Samsung T7 (E:)", [])).toBe("Samsung T7");
		expect(deviceLocationLabel("Samsung T7 (F:)", ["Samsung T7"])).toBe("Samsung T7 2");
		expect(uniqueLocationLabel("Google Drive", ["Google Drive", "Google Drive 2"])).toBe("Google Drive 3");
	});

	test("a long name is cut to fit, its number included", () => {
		const long = "A".repeat(80);
		expect(deviceLocationLabel(long, [])).toHaveLength(LOCATION_LABEL_MAX);
		const second = deviceLocationLabel(long, [deviceLocationLabel(long, [])]);
		expect(second).toHaveLength(LOCATION_LABEL_MAX);
		expect(second.endsWith(" 2")).toBe(true);
	});
});
