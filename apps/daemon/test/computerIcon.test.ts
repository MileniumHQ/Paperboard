// What kind of computer each is taken for, from what it is made of.
import { expect, test } from "bun:test";
import type { ComputerIcon } from "@mileniumhq/paperapi";
import { identify, type SystemProbe } from "../src/system/identity";
import { ask } from "../src/system/osInfo";

type Made = Partial<Omit<SystemProbe, "read" | "exists" | "list">> & { files?: Record<string, string>; dirs?: Record<string, string[]> };

function probe({ files = {}, dirs = {}, ...over }: Made): SystemProbe {
	return {
		platform: "linux",
		release: "7.3.6",
		hostname: "box",
		username: "person",
		home: "/home/person",
		env: {},
		registry: {},
		read: (path) => files[path],
		exists: (path) => path in files || path in dirs,
		list: (dir) => dirs[dir] ?? [],
		...over,
	};
}

const dmi = (chassis: string, vendor = "Some Vendor") => ({ "/sys/class/dmi/id/chassis_type": chassis, "/sys/class/dmi/id/sys_vendor": vendor });
const SESSIONS = { "/usr/share/wayland-sessions": ["plasma.desktop"] };
const BATTERY = { "/sys/class/power_supply": ["AC", "BAT0"] };
// a wireless mouse's battery isn't the computer's
const MOUSE = { "/sys/class/power_supply": ["hidpp_battery_0"] };

const KINDS: [string, ComputerIcon, Made][] = [
	["a MacBook", "laptop_mac", { platform: "darwin", release: "25.0.0", battery: true }],
	["a Mac mini", "desktop_mac", { platform: "darwin", release: "25.0.0", battery: false }],
	["a Windows laptop", "laptop_windows", { platform: "win32", release: "10.0.26100", battery: true }],
	["a Windows desktop", "desktop_windows", { platform: "win32", release: "10.0.26100" }],
	["WSL on a desktop", "desktop_windows", { env: { WSL_DISTRO_NAME: "Ubuntu" } }],
	["a Chromebook's Linux", "laptop_chromebook", { files: { "/dev/.cros_milestone": "140", "/etc/apt/sources.list.d/cros.list": "" }, dirs: BATTERY }],
	["a Linux laptop", "computer", { files: dmi("10"), dirs: { ...BATTERY, ...SESSIONS } }],
	["a MacBook with Linux on it", "laptop_mac", { files: dmi("9", "Apple Inc."), dirs: { ...BATTERY, ...SESSIONS } }],
	["a desktop PC", "monitor", { files: dmi("3"), dirs: { ...SESSIONS, ...MOUSE } }],
	["a desktop PC with NixOS", "monitor", { files: dmi("3"), dirs: { "/run/current-system/sw/share/wayland-sessions": ["plasma.desktop"] } }],
	["a PC nobody sits at", "dns", { files: dmi("3") }],
	["a rack server, with a desktop too", "dns", { files: dmi("23"), dirs: SESSIONS }],
	["a Raspberry Pi without a screen", "dns", {}],
	["a Steam Deck", "indeterminate_question_box", { files: dmi("9", "Valve"), dirs: { ...BATTERY, ...SESSIONS } }],
	["a hand-held", "indeterminate_question_box", { files: dmi("11"), dirs: { ...BATTERY, ...SESSIONS } }],
	["a tablet", "indeterminate_question_box", { files: dmi("30"), dirs: BATTERY }],
	["a container", "indeterminate_question_box", { files: { "/.dockerenv": "" } }],
	["a codespace", "indeterminate_question_box", { env: { CODESPACES: "true" } }],
	["an agent's own computer", "indeterminate_question_box", { env: { CLAUDE_CODE_REMOTE: "true" }, files: dmi("3"), dirs: SESSIONS }],
	["a system nobody expected", "indeterminate_question_box", { platform: "freebsd" }],
];

for (const [kind, icon, made] of KINDS) test(`${kind} is ${icon}`, () => expect(identify(probe(made)).icon).toBe(icon));

// the daemon's start and every sign-in wait for what these commands say
test("a command that neither answers nor ends is refused in time", async () => {
	const stuck = ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"];
	await expect(ask(process.execPath, stuck, 300)).rejects.toThrow("didn't answer within 0.3 seconds");
	expect((await ask(process.execPath, ["-e", "console.log('fine')"])).trim()).toBe("fine");
	await expect(ask(process.execPath, ["-e", "process.exit(3)"])).rejects.toMatchObject({ code: 3 });
});
