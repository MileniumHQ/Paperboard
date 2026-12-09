import { describe, expect, test } from "bun:test";
import { formatWindowsFirewallWarning, parseWindowsFirewallRules } from "../src/system/windowsFirewall";

describe("Windows Firewall warning", () => {
	const program = "C:\\Users\\alice\\papercrane.exe";
	const block = (profiles: string[]) => ({ name: "{block}", displayName: "papercrane.exe", profiles });

	test("reads the networks this computer is on and the block rules with the profiles they apply to", () => {
		const parsed = parseWindowsFirewallRules([
			"Active\tPrivate,DomainAuthenticated",
			"Block\t{1111}\tpapercrane.exe\tPublic",
			"Block\t{2222}\tPaperboard Server\tAny",
			"Block\t{3333}\t\tDomain, Private",
		].join("\r\n"));
		expect(parsed).toEqual({
			active: ["Private", "Domain"],
			blocks: [
				{ name: "{1111}", displayName: "papercrane.exe", profiles: ["Public"] },
				{ name: "{2222}", displayName: "Paperboard Server", profiles: ["Domain", "Private", "Public"] },
				{ name: "{3333}", displayName: "{3333}", profiles: ["Domain", "Private"] },
			],
		});
	});

	test("an app allowed for private networks only, on a private network, gets no warning for its public block", () => {
		expect(formatWindowsFirewallWarning(program, { active: ["Private"], blocks: [block(["Public"])] })).toBeNull();
	});

	test("a block for the network this computer is on is named, with where to allow it, never opening it to public networks", () => {
		const warning = formatWindowsFirewallWarning(program, { active: ["Private"], blocks: [block(["Private", "Public"])] });
		expect(warning).toContain(`Windows Firewall is blocking ${program} on this network`);
		expect(warning).toContain("    papercrane.exe");
		expect(warning).toContain("Allow papercrane for private networks in Windows Security > Firewall & network protection > Allow an app through firewall.");
		expect(warning).not.toContain("profile=any");
	});

	test("on a public network, it says to make the network private first", () => {
		const warning = formatWindowsFirewallWarning(program, { active: ["Public"], blocks: [block(["Public"])] });
		expect(warning).toContain("This network is set to Public");
		expect(warning).toContain("set it to Private in Settings > Network & internet");
	});

	test("with no rule at all there is nothing to warn about: Windows asks on its own as papercrane listens", () => {
		expect(formatWindowsFirewallWarning(program, { active: ["Private"], blocks: [] })).toBeNull();
	});

	test("says when Windows Firewall couldn't be checked", () => {
		expect(formatWindowsFirewallWarning(program, { failed: "Access denied" })).toBe(`Windows Firewall couldn't be checked for rules blocking ${program}: Access denied`);
	});
});
