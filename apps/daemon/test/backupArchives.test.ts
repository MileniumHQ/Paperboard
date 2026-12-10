import { describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { listTree, tempDir } from "testkit/fs";
import { fakeS3 } from "testkit/cloud";
import { TEST_TIMEOUT_MS } from "testkit/wait";
import { cut, pack, scan, unpack, type ArchiveContents } from "../src/backups/archive";
import { RECORD_MAX_BYTES, copyChanged, listBackups, previousList, putBackup, removeBackup, removeStrays, stageBackup, type Shelf } from "../src/backups/catalog";
import { readList, writeList, type BackupList } from "../src/backups/list";
import { LocalBackupStore } from "../src/backups/localStore";
import { S3BackupStore } from "../src/backups/s3Store";
import { newBackupId, type BackupRecord, type FileSlice } from "../src/backups/types";
import { shelfOf } from "./helpers/backups";

setDefaultTimeout(TEST_TIMEOUT_MS);

const HERE = { id: "c-here", name: "Here" };
const ALL: ArchiveContents = { paths: [""], exclude: [], skip: [], data: { kept: [1, 2] }, name: "World" };

// what was written just now is compared by its contents: this makes a file old enough to be trusted by its times
const LONG_AGO = new Date(Date.now() - 60_000);
function write(root: string, name: string, content: string | Buffer): void {
	const file = path.join(root, name);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content);
	fs.utimesSync(file, LONG_AGO, LONG_AGO);
}

let clock = Date.now();
/** backs root up the way the service does; partBytes cuts small enough to see */
async function backUp(shelf: Shelf, root: string, options: { contents?: ArchiveContents; computer?: { id: string; name: string }; partBytes?: number; meanwhile?: () => Promise<void>; signal?: AbortSignal; packing?: (done: number) => void; saving?: (done: number) => void } = {}): Promise<BackupRecord> {
	const { contents = ALL, computer = HERE } = options;
	// a second apart, so they sort
	const id = newBackupId(new Date((clock += 1000)));
	const work = tempDir();
	const previous = await previousList(shelf, "test.panel", "w1", computer.id);
	const copied = await copyChanged(root, id, contents, previous, path.join(work, "archive"), options.packing, options.partBytes, options.signal);
	const listFile = path.join(work, "list");
	const list = await writeList(copied.list, listFile);
	const record: BackupRecord = {
		format: 3, id, panelId: "test.panel", target: "w1", createdAt: new Date(clock).toISOString(), size: copied.bytes, sha256: list.sha256, panelVersion: "1.0.0", label: null, root: null,
		paths: contents.paths, exclude: contents.exclude, added: copied.added, needs: copied.list.archives.map((a) => a.id).filter((a) => a !== id), computer, name: contents.name,
	};
	await options.meanwhile?.();
	await putBackup(shelf, record, copied, listFile, options.saving, options.signal);
	return record;
}

async function contentsOf(shelf: Shelf, record: BackupRecord, only: string[] | null = null): Promise<Record<string, string>> {
	const { filesDir } = await stageBackup(shelf, record, tempDir(), () => undefined, only);
	return Object.fromEntries(listTree(filesDir).filter((name) => fs.statSync(path.join(filesDir, name)).isFile()).map((name) => [name, fs.readFileSync(path.join(filesDir, name), "utf8")]));
}

const local = () => {
	const root = path.join(tempDir(), "panels");
	return { root, shelf: shelfOf(new LocalBackupStore(root)), files: () => fs.readdirSync(path.join(root, "test.panel", "w1")).sort() };
};

describe("a backup copies what changed", () => {
	test("the next backup archives only new and changed files, and each one restores as it was made", async () => {
		const { shelf } = local();
		const root = tempDir();
		for (const [name, content] of [["big.dat", "B".repeat(5000)], ["same.txt", "same"], ["edit.txt", "before"], ["gone.txt", "gone"], ["deep/er/x", "x"], ["empty", ""]] as const) write(root, name, content);
		fs.mkdirSync(path.join(root, "hollow"));
		const first = await backUp(shelf, root);
		expect({ needs: first.needs, size: first.size, added: first.added }).toEqual({ needs: [], size: 5015, added: 5015 });

		write(root, "edit.txt", "after!");
		write(root, "new.txt", "new");
		fs.rmSync(path.join(root, "gone.txt"));
		const second = await backUp(shelf, root);
		expect({ needs: second.needs, added: second.added }).toEqual({ needs: [first.id], added: "after!".length + "new".length });

		expect(await contentsOf(shelf, first)).toEqual({ "big.dat": "B".repeat(5000), "same.txt": "same", "edit.txt": "before", "gone.txt": "gone", "deep/er/x": "x", empty: "" });
		expect(await contentsOf(shelf, second)).toEqual({ "big.dat": "B".repeat(5000), "same.txt": "same", "edit.txt": "after!", "new.txt": "new", "deep/er/x": "x", empty: "" });
		const { filesDir, data } = await stageBackup(shelf, second, tempDir(), () => undefined);
		expect(data).toEqual({ kept: [1, 2] });
		// an empty folder comes back, and a file as old as it was
		expect(fs.statSync(path.join(filesDir, "hollow")).isDirectory()).toBe(true);
		expect(fs.statSync(path.join(filesDir, "same.txt")).mtimeMs).toBe(LONG_AGO.getTime());

		// nothing changed: no archive at all
		const third = await backUp(shelf, root);
		expect(third.added).toBe(0);
		expect(await contentsOf(shelf, third)).toEqual(await contentsOf(shelf, second));
	});

	test("a file whose times moved is compared by its contents, and one changed within its size and times' tick is not missed", async () => {
		const { shelf } = local();
		const root = tempDir();
		write(root, "touched.txt", "same");
		fs.writeFileSync(path.join(root, "fresh.txt"), "one");
		await backUp(shelf, root);
		const now = new Date();
		fs.utimesSync(path.join(root, "touched.txt"), now, now);
		// written again with the times it had: only its contents tell
		const { mtime, atime } = fs.statSync(path.join(root, "fresh.txt"));
		fs.writeFileSync(path.join(root, "fresh.txt"), "two");
		fs.utimesSync(path.join(root, "fresh.txt"), atime, mtime);
		const next = await backUp(shelf, root);
		expect(next.added).toBe(3);
		expect(await contentsOf(shelf, next)).toEqual({ "touched.txt": "same", "fresh.txt": "two" });
	});

	test("an archive less than half used is leaned on no more", async () => {
		const { shelf, files } = local();
		const root = tempDir();
		write(root, "world.dat", "W".repeat(1000));
		write(root, "config.txt", "config");
		const first = await backUp(shelf, root);
		write(root, "world.dat", "X".repeat(1001));
		const second = await backUp(shelf, root);
		// the 1 kB archive would have stayed for 6 bytes
		expect({ needs: second.needs, added: second.added }).toEqual({ needs: [], added: 1007 });
		await removeBackup(shelf, first);
		expect(files().some((name) => name.startsWith(first.id))).toBe(false);
		expect(await contentsOf(shelf, second)).toEqual({ "world.dat": "X".repeat(1001), "config.txt": "config" });
	});

	test("removing a backup keeps the archives others need, and they go with the last that does", async () => {
		const { shelf, files } = local();
		const root = tempDir();
		write(root, "base.dat", "base".repeat(100));
		const first = await backUp(shelf, root);
		write(root, "one.txt", "1");
		const second = await backUp(shelf, root);
		write(root, "two.txt", "2");
		const third = await backUp(shelf, root);
		expect(third.needs.sort()).toEqual([first.id, second.id]);

		await removeBackup(shelf, first);
		await removeBackup(shelf, second);
		expect((await listBackups(shelf, "test.panel", "w1")).map((r) => r.id)).toEqual([third.id]);
		expect(files()).toEqual([`${first.id}.pbbackup`, `${second.id}.pbbackup`, `${third.id}.json`, `${third.id}.pbbackup`, `${third.id}.pblist`].sort());
		expect(await contentsOf(shelf, third)).toEqual({ "base.dat": "base".repeat(100), "one.txt": "1", "two.txt": "2" });
		await removeBackup(shelf, third);
		expect(files()).toEqual([]);
	});

	test("another computer's backups of the same name are never leaned on, and neither is an archive that isn't whole", async () => {
		const { shelf, root: store } = local();
		const root = tempDir();
		write(root, "a.txt", "aaaa");
		const there = await backUp(shelf, root, { computer: { id: "c-there", name: "There" } });
		const here = await backUp(shelf, root);
		expect(here.needs).toEqual([]);
		fs.truncateSync(path.join(store, "test.panel", "w1", `${here.id}.pbbackup`), 10);
		const again = await backUp(shelf, root);
		expect({ needs: again.needs, added: again.added }).toEqual({ needs: [], added: 4 });
		expect(there.needs).toEqual([]);
	});

	test("an archive is cut into parts, which are the .tar.gz again put together, and a part that changed is refused", async () => {
		const { shelf, root: store, files } = local();
		const root = tempDir();
		// what gzip can't make smaller
		write(root, "noise.bin", Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 7919 + (i >> 3) * 104729) % 251)));
		const record = await backUp(shelf, root, { partBytes: 500 });
		const parts = files().filter((name) => name.endsWith(".pbbackup"));
		expect(parts.length).toBeGreaterThan(2);
		const dir = path.join(store, "test.panel", "w1");
		const { filesDir } = await stageBackup(shelf, record, tempDir(), () => undefined);
		expect(fs.readFileSync(path.join(filesDir, "noise.bin")).equals(fs.readFileSync(path.join(root, "noise.bin")))).toBe(true);

		const second = path.join(dir, `${record.id}.2.pbbackup`);
		const bytes = fs.readFileSync(second);
		bytes[100]! ^= 1;
		fs.writeFileSync(second, bytes);
		await expect(stageBackup(shelf, record, tempDir(), () => undefined)).rejects.toThrow("not the backup that was saved");
	});

	test("one file of a big archive needs only the parts it is in", async () => {
		const { root: store, shelf, files } = local();
		const root = tempDir();
		// what doesn't shrink, so each file is a section and some parts
		const bytes = () => Buffer.from(crypto.getRandomValues(new Uint8Array(600_000))).toString("hex").repeat(40);
		const held = Object.fromEntries([1, 2, 3, 4].map((n) => [`${n}.bin`, bytes()]));
		for (const [name, content] of Object.entries(held)) write(root, name, content);
		write(root, "5.txt", "small");
		const record = await backUp(shelf, root, { partBytes: 40_000 });
		const parts = files().filter((name) => name.endsWith(".pbbackup"));
		expect(parts.length).toBeGreaterThan(3);
		const got: string[] = [];
		const counting: Shelf = { ...shelf, store: new Proxy(shelf.store, { get: (target, key) => (key === "get" ? (name: string, ...rest: [string, number]) => (got.push(name), target.get(name, ...rest)) : Reflect.get(target, key).bind(target)) }) };
		expect(await contentsOf(counting, record, ["3.bin"])).toEqual({ "3.bin": held["3.bin"]! });
		const fetched = got.filter((name) => name.endsWith(".pbbackup")).length;
		expect(fetched).toBeGreaterThan(0);
		expect(fetched).toBeLessThan(parts.length);
		// what is apart, the last one among it, and all of it
		expect(await contentsOf(shelf, record, ["1.bin", "4.bin", "5.txt"])).toEqual({ "1.bin": held["1.bin"]!, "4.bin": held["4.bin"]!, "5.txt": "small" });
		expect(await contentsOf(shelf, record)).toEqual({ ...held, "5.txt": "small" });
		// put together the parts are still one .tar.gz
		const whole = path.join(tempDir(), "whole");
		fs.writeFileSync(whole, Buffer.concat([...parts.keys()].map((i) => fs.readFileSync(path.join(store, "test.panel", "w1", `${record.id}${i === 0 ? "" : `.${i + 1}`}.pbbackup`)))));
		expect(zlib.gunzipSync(fs.readFileSync(whole)).length % 512).toBe(0);
	});

	test("a section unpacks alone however its last bytes arrive", async () => {
		const root = tempDir();
		// a section each, and noise at their ends, so the last bytes of one come apart
		const held = ["1.bin", "2.bin"].map((name) => {
			write(root, name, Buffer.concat([Buffer.alloc(5 * 1024 * 1024, name), Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 7919 + (i >> 3) * 104729) % 251))]));
			return { path: name, file: path.join(root, name) };
		});
		const archive = path.join(tempDir(), "archive");
		const packed = await pack(held, archive);
		expect(packed.sections).toHaveLength(2);
		const end = packed.sections[1]!;
		for (const piece of [1, 2, 3, 5, 7, 11]) {
			const slices: FileSlice[] = [{ path: archive, start: 0, size: end - 400 }];
			for (let start = end - 400; start < end; start += piece) slices.push({ path: archive, start, size: Math.min(piece, end - start) });
			const out = tempDir();
			await unpack(slices, [{ ...packed.files.get("1.bin")!, archive: "a" }], out);
			expect(fs.readFileSync(path.join(out, "1.bin")).equals(fs.readFileSync(path.join(root, "1.bin")))).toBe(true);
		}
	});

	test("chosen files come back alone, and only from the archives that hold them", async () => {
		const { shelf, root: store } = local();
		const root = tempDir();
		for (const name of ["keep/a.txt", "keep/b.txt", "keepsake.txt"]) write(root, name, name.repeat(20));
		const first = await backUp(shelf, root);
		write(root, "later/c.txt", "c");
		const second = await backUp(shelf, root);
		fs.rmSync(path.join(store, "test.panel", "w1", `${second.id}.pbbackup`));
		expect(Object.keys(await contentsOf(shelf, second, ["keep"]))).toEqual(["keep/a.txt", "keep/b.txt"]);
		expect(Object.keys(await contentsOf(shelf, second, ["keepsake.txt"]))).toEqual(["keepsake.txt"]);
		await expect(contentsOf(shelf, second, ["later"])).rejects.toThrow();
		expect(first.needs).toEqual([]);
	});

	test("exclude, skip and links are left out, and a named path that isn't there fails", async () => {
		const root = tempDir();
		for (const name of ["a/b/f.txt", "a/session.lock", "a/cache/x"]) write(root, name, "f");
		fs.symlinkSync(path.join(root, "a", "b", "f.txt"), path.join(root, "a", "link"));
		const found = await scan(root, { ...ALL, paths: ["a"], exclude: ["a/cache"], skip: ["session.lock"] });
		expect({ files: found.files.map((f) => f.path), folders: found.folders }).toEqual({ files: ["a/b/f.txt"], folders: ["a", "a/b"] });
		await expect(scan(root, { ...ALL, paths: ["nowhere"] })).rejects.toThrow("nothing there");
	});
});

describe("a backup that fails leaves nothing that looks like one", () => {
	test("a record that can't be saved takes its archive and list with it", async () => {
		const s3 = fakeS3("bucket");
		const shelf = shelfOf(new S3BackupStore({ endpoint: s3.url, region: "us-east-1", bucket: "bucket", prefix: "pb", accessKeyId: "AKID", pathStyle: true }, { secretAccessKey: "k" }));
		const root = tempDir();
		write(root, "a.txt", "a");
		s3.refusePut = (key) => key.endsWith(".json");
		try {
			await expect(backUp(shelf, root)).rejects.toThrow("Uploading to the bucket");
			expect([...s3.objects.keys()]).toEqual([]);
		} finally {
			await s3.close();
		}
	});

	test("one stopped while it packs stops reading, and nothing reaches the location", async () => {
		const { root: location, shelf } = local();
		const root = tempDir();
		write(root, "big.dat", Buffer.alloc(8 * 1024 * 1024, 7));
		const stop = new AbortController();
		const reason = new Error("stopped");
		let read = 0;
		await expect(backUp(shelf, root, { signal: stop.signal, packing: (done) => { read = done; if (done > 0) stop.abort(reason); } })).rejects.toBe(reason);
		expect(read).toBeLessThan(8 * 1024 * 1024);
		expect(listTree(location)).toEqual([]);
	});

	test("one stopped while it is saved takes the parts it put, here and in a bucket, and leaves no part file", async () => {
		const s3 = fakeS3("bucket");
		const bucket = shelfOf(new S3BackupStore({ endpoint: s3.url, region: "us-east-1", bucket: "bucket", prefix: "pb", accessKeyId: "AKID", pathStyle: true }, { secretAccessKey: "k" }));
		const { root: location, shelf: here } = local();
		const root = tempDir();
		// random, so it packs to several parts
		write(root, "big.dat", Buffer.from(crypto.getRandomValues(new Uint8Array(600_000))));
		try {
			for (const [shelf, left] of [[here, () => listTree(location).filter((name) => fs.statSync(path.join(location, name)).isFile())], [bucket, () => [...s3.objects.keys()]]] as const) {
				const stop = new AbortController();
				const reason = new Error("stopped");
				const puts = s3.requests.length;
				// the second part is cut off while it is sent, after the first was kept
				let sent = 0;
				await expect(backUp(shelf, root, { partBytes: 200_000, signal: stop.signal, saving: (done) => { sent = done; if (done > 200_000) stop.abort(reason); } })).rejects.toBe(reason);
				// it stopped within the second part, not at its end
				expect(sent).toBeLessThan(400_000);
				expect(left()).toEqual([]);
				// the first part was kept, then taken back
				if (shelf === bucket) expect(s3.requests.slice(puts).filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path.replace(/^.*\//, "")}`)).toEqual(expect.arrayContaining([expect.stringMatching(/^PUT .*\.pbbackup$/), expect.stringMatching(/^DELETE .*\.pbbackup$/)]));
			}
		} finally {
			await s3.close();
		}
	});

	test("a backup whose base was removed while it was sent is refused, not kept broken", async () => {
		const { shelf } = local();
		const root = tempDir();
		write(root, "a.txt", "a");
		const first = await backUp(shelf, root);
		write(root, "b.txt", "b");
		await expect(backUp(shelf, root, { meanwhile: () => removeBackup(shelf, first) })).rejects.toThrow("removed meanwhile");
		expect(await shelf.store.list("")).toEqual([]);
	});

	test("a removal keeps the archives of a backup that is being saved, here or on another computer", async () => {
		const { shelf, files } = local();
		const root = tempDir();
		write(root, "a.txt", "a");
		const first = await backUp(shelf, root);
		write(root, "b.txt", "b");
		// its list is there, its archives were found whole, and its record comes next
		let removed = false;
		const put = async (name: string, ...rest: unknown[]) => {
			if (name.endsWith(".json") && !removed) {
				removed = true;
				await removeBackup({ ...shelf, key: {} }, first);
			}
			return (shelf.store.put as (...args: unknown[]) => Promise<void>)(name, ...rest);
		};
		const racing: Shelf = { ...shelf, store: new Proxy(shelf.store, { get: (target, key) => (key === "put" ? put : Reflect.get(target, key).bind(target)) }) };
		const second = await backUp(racing, root);
		expect(second.needs).toEqual([first.id]);
		expect((await listBackups(shelf, "test.panel", "w1")).map((r) => r.id)).toEqual([second.id]);
		expect(await contentsOf(shelf, second)).toEqual({ "a.txt": "a", "b.txt": "b" });
		// and it goes with the last that needs it
		await removeBackup(shelf, second);
		expect(files()).toEqual([]);
	});

	test("a backup whose base a removal has decided to take is refused, though the archive is still there", async () => {
		const { shelf, files } = local();
		const root = tempDir();
		write(root, "a.txt", "a");
		const first = await backUp(shelf, root);
		write(root, "b.txt", "b");
		// the removal waits with its archive's delete, having found no one who needs it
		const decided = Promise.withResolvers<void>();
		const saved = Promise.withResolvers<void>();
		const remove = async (name: string) => {
			if (name.endsWith(".pbbackup")) {
				decided.resolve();
				await saved.promise;
			}
			await shelf.store.remove(name);
		};
		const slow: Shelf = { ...shelf, key: {}, store: new Proxy(shelf.store, { get: (target, key) => (key === "remove" ? remove : Reflect.get(target, key).bind(target)) }) };
		let removal: Promise<void> | undefined;
		const meanwhile = async () => {
			removal = removeBackup(slow, first);
			await decided.promise;
			expect(files()).toEqual([`${first.id}.pbbackup`]);
		};
		try {
			await expect(backUp(shelf, root, { meanwhile })).rejects.toThrow("removed meanwhile");
			expect(files()).toEqual([`${first.id}.pbbackup`]);
		} finally {
			saved.resolve();
		}
		await removal;
		expect(files()).toEqual([]);
		// the next one holds everything itself
		const next = await backUp(shelf, root);
		expect(next.needs).toEqual([]);
		expect(await contentsOf(shelf, next)).toEqual({ "a.txt": "a", "b.txt": "b" });
	});

	test("while a list of a backup being saved can't be read, no archive beside it goes", async () => {
		const { shelf, root: store, files } = local();
		const root = tempDir();
		write(root, "a.txt", "a");
		const first = await backUp(shelf, root);
		const saving = newBackupId(new Date((clock += 1000)));
		fs.writeFileSync(path.join(store, "test.panel", "w1", `${saving}.pblist`), "x");
		await removeBackup(shelf, first);
		expect(files()).toEqual([`${first.id}.pbbackup`, `${saving}.pblist`].sort());
		await removeStrays(shelf, "test.panel", "w1", Date.now() + 8 * 24 * 60 * 60_000);
		expect(files()).toEqual([]);
	});

	test("a record too large to read back is refused before anything is sent", async () => {
		const { shelf } = local();
		const root = tempDir();
		write(root, "a.txt", "a");
		await expect(backUp(shelf, root, { contents: { ...ALL, name: "x".repeat(RECORD_MAX_BYTES) } })).rejects.toThrow("its record can hold");
		expect(await shelf.store.list("")).toEqual([]);
		// the most paths there can be
		const exclude = Array.from({ length: 64 }, (_, i) => `${i}/${"ü".repeat(1000)}`);
		await backUp(shelf, root, { contents: { ...ALL, exclude } });
		expect(await listBackups({ ...shelf, key: {} }, "test.panel", "w1")).toHaveLength(1);
	});

	test("what a cut off backup left is removed once it is a week old, and nothing a record names", async () => {
		const { shelf, root: store, files } = local();
		const root = tempDir();
		write(root, "a.txt", "a");
		const record = await backUp(shelf, root);
		const dir = path.join(store, "test.panel", "w1");
		const stray = newBackupId(new Date(Date.now() - 24 * 60 * 60_000));
		for (const name of [`${stray}.pbbackup`, `${stray}.2.pbbackup`, `${stray}.pblist`]) fs.writeFileSync(path.join(dir, name), "x");
		// a record whose list is gone is for someone to look into
		const headless = newBackupId(new Date(Date.now() - 24 * 60 * 60_000));
		for (const name of [`${headless}.pbbackup`, `${headless}.json`]) fs.writeFileSync(path.join(dir, name), JSON.stringify({ ...record, id: headless }));
		await removeStrays(shelf, "test.panel", "w1");
		expect(files().filter((name) => name.startsWith(stray))).toHaveLength(3);
		await removeStrays(shelf, "test.panel", "w1", Date.now() + 8 * 24 * 60 * 60_000);
		expect(files().filter((name) => name.startsWith(stray))).toEqual([]);
		expect(files().filter((name) => name.startsWith(headless))).toHaveLength(2);
		expect(await contentsOf(shelf, record)).toEqual({ "a.txt": "a" });
	});

	test("a file that got shorter while it was read fails the archive, and one that went is left out", async () => {
		const root = tempDir();
		write(root, "a.txt", "a".repeat(3 * 1024 * 1024));
		write(root, "b.txt", "b");
		const out = path.join(tempDir(), "archive");
		let cutShort = false;
		await expect(pack([{ path: "a.txt", file: path.join(root, "a.txt") }], out, () => {
			if (!cutShort) fs.truncateSync(path.join(root, "a.txt"), 10);
			cutShort = true;
		})).rejects.toThrow("got shorter");
		const packed = await pack([{ path: "gone.txt", file: path.join(root, "gone.txt") }, { path: "b.txt", file: path.join(root, "b.txt") }], path.join(tempDir(), "archive"));
		expect([...packed.files.keys()]).toEqual(["b.txt"]);
	});
});

describe("a location's files are not trusted", () => {
	async function made(): Promise<{ list: BackupList; parts: FileSlice[] }> {
		const root = tempDir();
		write(root, "a.txt", "aaaa");
		write(root, `${"long/".repeat(40)}ünïcode.txt`, "long");
		const archive = path.join(tempDir(), "archive");
		const copied = await copyChanged(root, newBackupId(), ALL, null, archive);
		return { list: copied.list, parts: [{ path: archive, start: 0, size: fs.statSync(archive).size }] };
	}

	test("a long or unusual name survives its archive", async () => {
		const { list, parts } = await made();
		const out = tempDir();
		await unpack(parts, list.files, out);
		expect(fs.readFileSync(path.join(out, `${"long/".repeat(40)}ünïcode.txt`), "utf8")).toBe("long");
	});

	test("a file that isn't what the list says, isn't in the archive, or is cut off is refused", async () => {
		const { list, parts } = await made();
		const [file] = list.files.filter((f) => f.path === "a.txt");
		await expect(unpack(parts, [{ ...file!, sha256: "0".repeat(64) }], tempDir())).rejects.toThrow("damaged");
		await expect(unpack(parts, [{ ...file!, path: "other.txt" }], tempDir())).rejects.toThrow("doesn't hold other.txt");
		const short = path.join(tempDir(), "short");
		fs.writeFileSync(short, fs.readFileSync(parts[0]!.path).subarray(0, 60));
		await expect(unpack([{ path: short, start: 0, size: 60 }], [file!], tempDir())).rejects.toThrow();
		expect((await cut(parts[0]!.path, 1000))[0]!.size).toBeLessThanOrEqual(1000);
	});

	test("a list that names a path outside, an archive it doesn't have, or isn't its record's is refused", async () => {
		const { list } = await made();
		const file = path.join(tempDir(), "list");
		const good = await writeList(list, file);
		expect((await readList(file, good.sha256)).files).toEqual(list.files);
		await expect(readList(file, "0".repeat(64))).rejects.toThrow("does not match");
		const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString());
		for (const change of [{ files: [["../up", 1, 1, 1, 420, "a".repeat(64), 0, 0]] }, { files: [["/abs", 1, 1, 1, 420, "a".repeat(64), 0, 0]] }, { files: [["a", 1, 1, 1, 420, "a".repeat(64), 7, 0]] }, { files: [["a", 1, 1, 1, 420, "a".repeat(64), 0, 9]] }, { archives: list.archives.map((archive) => ({ ...archive, sections: [0, 1e12] })) }, { folders: ["a/../.."] }, { archives: [{ id: "x" }] }]) {
			const bad = path.join(tempDir(), "bad");
			const bytes = zlib.gzipSync(JSON.stringify({ ...raw, ...change }));
			fs.writeFileSync(bad, bytes);
			await expect(readList(bad, new Bun.CryptoHasher("sha256").update(bytes).digest("hex"))).rejects.toThrow("damaged");
		}
	});
});
