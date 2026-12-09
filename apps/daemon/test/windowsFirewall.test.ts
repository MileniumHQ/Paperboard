import { describe, expect, test } from "bun:test";
import { formatWindowsFirewallWarning, parseWindowsFirewallRules } from "../src/system/windowsFirewall";

describe("Windows Firewall startup warning", () => {
	const program = "C:\\Users\\alice\\papercrane.exe";

	test("parses Allow and Block rules from PowerShell output", () => {
		const parsed = parseWindowsFirewallRules([
			"Allow\t{1111}\tPaperboard Server",
			"Block\t{2222}\tpapercrane.exe",
		].join("\r\n"));
		expect(parsed).toEqual({
			allows: [{ name: "{1111}", displayName: "Paperboard Server" }],
			blocks: [{ name: "{2222}", displayName: "papercrane.exe" }],
		});
	});

	test("warns with Remove-NetFirewallRule when an explicit Block rule exists, even alongside an Allow rule", () => {
		const warning = formatWindowsFirewallWarning(
			program,
			{
				allows: [{ name: "{allow}", displayName: "Paperboard Server" }],
				blocks: [{ name: "{block}", displayName: "papercrane.exe" }],
			},
			{ requireAllow: true },
		);
		expect(warning).toContain(`Windows Firewall is blocking ${program}`);
		expect(warning).toContain("Allow an app through firewall");
		expect(warning).toContain("Remove-NetFirewallRule -Name '{block}'");
	});

	test("warns on fresh user-run startup when no Allow rule exists yet", () => {
		const warning = formatWindowsFirewallWarning(
			program,
			{ allows: [], blocks: [] },
			{ requireAllow: true },
		);
		expect(warning).toContain(`Windows Firewall may block ${program}`);
		expect(warning).toContain("Allow an app through firewall");
		expect(warning).toContain(`netsh advfirewall firewall add rule name="Paperboard Server" dir=in action=allow program="${program}"`);
	});

	test("returns null when an Allow rule exists and no Block rule exists", () => {
		const warning = formatWindowsFirewallWarning(
			program,
			{ allows: [{ name: "{allow}", displayName: "Paperboard Server" }], blocks: [] },
			{ requireAllow: true },
		);
		expect(warning).toBeNull();
	});

	test("reports when Windows Firewall could not be checked", () => {
		const warning = formatWindowsFirewallWarning(program, { failed: "Access denied" }, { requireAllow: true });
		expect(warning).toBe(`Windows Firewall couldn't be checked for rules blocking ${program}: Access denied`);
	});
});
