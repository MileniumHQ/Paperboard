// The lying-Cloud invariant has to fail when a check inside its scenario
// fails: a scenario's refusal is returned, a failed `expect` is thrown.
import { describe, expect, test } from "bun:test";
import { expectTrustUnchanged, isFailedExpect } from "../src/lyingCloud";

describe("expectTrustUnchanged", () => {
	test("a refusal comes back for the test to check", async () => {
		const refusal = new Error("refused");
		expect(await expectTrustUnchanged(() => 1, async () => {
			throw refusal;
		})).toBe(refusal);
	});

	test.each([
		["toBe", () => expect(1).toBe(2)],
		["a labelled toEqual", () => expect(1, "label").toEqual(2)],
		["toMatchObject", () => expect({ code: "a" }).toMatchObject({ code: "b" })],
		["unreachable", () => expect.unreachable("no")],
		["resolves", () => expect(Promise.resolve(1)).resolves.toBe(2)],
	] as const)("a failed %s inside the scenario fails the test", async (_name, check) => {
		const thrown = await expectTrustUnchanged(() => 1, async () => {
			await check();
		}).then(() => null, (err: unknown) => err);
		expect(isFailedExpect(thrown)).toBe(true);
	});

	test("errors that aren't checks are refusals", () => {
		expect(isFailedExpect(new Error("refused"))).toBe(false);
		expect(isFailedExpect(new TypeError("bad"))).toBe(false);
		expect(isFailedExpect("toBe")).toBe(false);
	});

	test("changed trust fails, even when the scenario was refused", async () => {
		let trust = 1;
		const thrown = await expectTrustUnchanged(() => trust, async () => {
			trust = 2;
			throw new Error("refused");
		}).then(() => null, (err: unknown) => err);
		expect(String(thrown)).toContain("A lying Cloud changed trust");
	});
});
