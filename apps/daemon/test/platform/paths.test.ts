import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { TEST_TIMEOUT_MS, within } from "testkit/wait";
import * as fs from "node:fs";
import * as path from "node:path";
import { PaperCraneEngine } from "../../src/engine/index";
import { resolveDavPath } from "../../src/server/dav";
import { dataDir, listTree, tempDir } from "testkit/fs";
import { startDaemon, stopDaemon, type InProcessDaemon } from "testkit/inproc";
import type { Rpc } from "testkit/rpc";

setDefaultTimeout(TEST_TIMEOUT_MS);

let daemon: InProcessDaemon;
let panel: Rpc;
let outside: string;

beforeAll(async () => {
	// a start that hangs says which step it was waiting on
	daemon = await within("the in-process daemon to start", startDaemon(), 25_000);
	panel = await within("the panel's RPC connection", daemon.panelRpc("test.paths"), 25_000);
	outside = tempDir("pb-outside-");
	fs.writeFileSync(path.join(outside, "secret.txt"), "outside bytes");
});
afterAll(async () => {
	// a start that failed leaves what there is to end
	await panel?.close();
	// whichever daemon started, one that finished after its wait timed out included
	await stopDaemon();
});

const panelRoot = () => path.join(daemon.dataDir, "files", "test.paths");

// Panel file, config and workspace paths stay inside the panel.
describe("panel file, config and workspace paths stay inside the panel", () => {
	test("paths resolve under files/<panel>/, and an empty path is the panel root only for getPath and exists", async () => {
		const written = (await panel.ok("file:write", { targetPath: path.join("a", "b.txt"), content: "x" })).path;
		expect(written).toBe(path.join(panelRoot(), "a", "b.txt"));
		expect((await panel.ok("file:getPath", { targetPath: "" })).path).toBe(panelRoot());
		expect((await panel.ok("file:exists", { targetPath: "" })).exists).toBe(true);
		for (const action of ["file:read", "file:write", "file:delete"]) {
			expect((await panel.fail(action, { targetPath: "", content: "x" })).code).toBe("INVALID_PARAMS");
		}
	});

	test("a folder is listed, made, moved and deleted, and nothing is ever replaced", async () => {
		await panel.ok("file:write", { targetPath: path.join("tree", "one.txt"), content: "one" });
		await panel.ok("file:createFolder", { targetPath: path.join("tree", "sub") });
		expect((await panel.fail("file:createFolder", { targetPath: path.join("tree", "sub") })).error).toContain("there already");
		const { entries } = await panel.ok("file:list", { targetPath: "tree" });
		expect((entries as { name: string; kind: string; size: number }[]).map(({ name, kind, size }) => [name, kind, size]).sort()).toEqual([["one.txt", "file", 3], ["sub", "folder", 0]]);
		await panel.ok("file:move", { targetPath: path.join("tree", "one.txt"), to: path.join("tree", "sub", "two.txt") });
		await panel.ok("file:write", { targetPath: path.join("tree", "one.txt"), content: "new" });
		expect((await panel.fail("file:move", { targetPath: path.join("tree", "one.txt"), to: path.join("tree", "sub", "two.txt") })).error).toContain("there already");
		expect((await panel.fail("file:move", { targetPath: "tree", to: path.join("tree", "sub", "tree") })).error).toContain("into itself");
		await panel.ok("file:move", { targetPath: path.join("tree", "one.txt"), to: path.join("tree", "ONE.txt") });
		expect((await panel.ok("file:delete", { targetPath: "tree" })).success).toBe(false);
		expect((await panel.ok("file:delete", { targetPath: path.join("tree", "ONE.txt", "x") })).success).toBe(false);
		// what is still being written isn't there yet
		fs.writeFileSync(path.join(panelRoot(), "tree", "film.mp4.davpart-6f1c2a34-0000-4000-8000-000000000000"), "half");
		expect((await panel.ok("file:list", { targetPath: "tree" })).entries.map((e: { name: string }) => e.name).sort()).toEqual(["ONE.txt", "sub"]);
		expect((await panel.ok("file:delete", { targetPath: "tree", folders: true })).success).toBe(true);
		expect((await panel.ok("file:delete", { targetPath: ".", folders: true })).success).toBe(false);
		expect(fs.existsSync(path.join(panelRoot(), "tree"))).toBe(false);
		expect((await panel.call("file:move", { targetPath: path.join("a", "b.txt"), to: path.join("..", "test.paths-evil", "b.txt") })).error).toBeTruthy();
		expect((await panel.call("file:list", { targetPath: ".." })).error).toBeTruthy();
	});

	test("traversal and sibling-prefix escapes are refused and nothing outside changes", async () => {
		const sibling = path.join(daemon.dataDir, "files", "test.paths-evil");
		const before = listTree(daemon.dataDir);
		for (const target of [path.join("..", "..", "local", "crane.json"), path.join("..", "test.paths-evil", "x.txt"), path.join("..", "srv-evil")]) {
			expect((await panel.call("file:write", { targetPath: target, content: "pwned" })).error).toBeTruthy();
			expect((await panel.call("file:read", { targetPath: target })).error).toBeTruthy();
		}
		expect(fs.existsSync(sibling)).toBe(false);
		expect(listTree(daemon.dataDir)).toEqual(before);
	});

	test("config ids and workspace paths that climb, are absolute or are not .json are refused", async () => {
		for (const params of [
			{ id: "shell-../../x", data: {} },
			{ id: "test.paths", path: path.join("..", "x.json"), data: {} },
			{ id: "test.paths", path: path.resolve(outside, "x.json"), data: {} },
			{ id: "test.paths", path: "tabs.txt", data: {} },
		]) {
			expect((await panel.fail("config:set", params)).code).toBe("INVALID_PARAMS");
		}
		expect(fs.readdirSync(outside)).toEqual(["secret.txt"]);
	});

	if (process.platform !== "win32") {
		test("symlinked components are refused, including a symlinked folder that points outside", async () => {
			fs.mkdirSync(panelRoot(), { recursive: true });
			fs.symlinkSync(outside, path.join(panelRoot(), "escape"));
			fs.symlinkSync(path.join(outside, "secret.txt"), path.join(panelRoot(), "link.txt"));
			expect((await panel.call("file:read", { targetPath: "escape/secret.txt" })).error).toContain("symbolic link");
			expect((await panel.call("file:write", { targetPath: "escape/new.txt", content: "x" })).error).toContain("symbolic link");
			expect((await panel.call("file:read", { targetPath: "link.txt" })).error).toContain("symbolic link");
			expect((await panel.call("file:write", { targetPath: "link.txt", content: "pwned" })).error).toBeTruthy();
			expect((await panel.call("file:move", { targetPath: "link.txt", to: "moved.txt" })).error).toContain("symbolic link");
			expect((await panel.call("file:move", { targetPath: path.join("a", "b.txt"), to: path.join("escape", "b.txt") })).error).toContain("symbolic link");
			const names = (await panel.ok("file:list", { targetPath: "" })).entries.map((e: { name: string }) => e.name);
			expect(names).toContain("a");
			expect(names).not.toContain("escape");
			expect(names).not.toContain("link.txt");
			// a folder goes with the links in it, and what they lead to stays
			fs.mkdirSync(path.join(panelRoot(), "doomed", "deep"), { recursive: true });
			fs.symlinkSync(outside, path.join(panelRoot(), "doomed", "deep", "escape"));
			fs.symlinkSync(path.join(outside, "secret.txt"), path.join(panelRoot(), "doomed", "link.txt"));
			expect((await panel.ok("file:delete", { targetPath: "doomed", folders: true })).success).toBe(true);
			expect(fs.existsSync(path.join(panelRoot(), "doomed"))).toBe(false);
			expect((await panel.call("config:set", { id: "test.paths", path: "escape/w.json", data: {} })).error).toBeTruthy();
			expect(fs.readdirSync(outside)).toEqual(["secret.txt"]);
			expect(fs.readFileSync(path.join(outside, "secret.txt"), "utf8")).toBe("outside bytes");
		});
	}

	if (process.platform === "darwin" || process.platform === "win32") {
		test("a data directory spelled in another case still resolves on a case-insensitive filesystem", async () => {
			const dir = dataDir();
			const respelled = path.join(path.dirname(dir), path.basename(dir).toUpperCase());
			const engine = new PaperCraneEngine(respelled);
			const written = await engine.writeFile("note.txt", "case", "test.case");
			expect(fs.readFileSync(path.join(dir, "files", "test.case", "note.txt"), "utf8")).toBe("case");
			expect(await engine.readFile("note.txt", "test.case")).toBe("case");
			expect(written.toLowerCase()).toBe(path.join(dir, "files", "test.case", "note.txt").toLowerCase());
		});
	}

	if (process.platform === "win32") {
		test("WebDAV refuses what Windows opens under another spelling: trailing dots and spaces, streams and short names", () => {
			const root = tempDir("pb-dav-");
			fs.mkdirSync(path.join(root, "local"));
			fs.writeFileSync(path.join(root, "secrets.json"), "{}");
			fs.writeFileSync(path.join(root, "notes.txt"), "notes");
			// a volume that makes short names gives secrets.json one
			const shortName = fs.existsSync(path.join(root, "SECRET~1.JSO")) ? ["/SECRET~1.JSO"] : [];
			for (const rel of ["/local./x", "/local /x", "/local::$INDEX_ALLOCATION/x", "/secrets.json.", "/secrets.json::$DATA", ...shortName]) {
				expect(resolveDavPath(root, rel)).toBeNull();
			}
			expect(resolveDavPath(root, "/notes.txt")).toBe(path.join(root, "notes.txt"));
			expect(resolveDavPath(root, "/..notes.txt")).toBe(path.join(root, "..notes.txt"));
		});
	}
});
