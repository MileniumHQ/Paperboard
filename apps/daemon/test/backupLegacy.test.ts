// What people have from before v0.5: their backups, and the locations they added.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { PaperCraneEngine } from "../src/engine/index";
import { BackupService } from "../src/backups/service";
import { listBackups, removeBackup, stageBackup } from "../src/backups/catalog";
import { readBackupConfig } from "../src/backups/config";
import { LocalBackupStore } from "../src/backups/localStore";
import { S3BackupStore } from "../src/backups/s3Store";
import { DriveBackupStore } from "../src/backups/driveStore";
import { newBackupId } from "../src/backups/types";
import { fakeDrive, fakeS3 } from "testkit/cloud";
import { dataDir, tempDir } from "testkit/fs";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";
import { oldBackup, peersAlone, seedDrive, shelfOf } from "./helpers/backups";

setDefaultTimeout(TEST_TIMEOUT_MS);

describe("from before v0.5", () => {
	const s3 = fakeS3("bucket");
	const drive = fakeDrive();
	drive.accounts.set("refresh-alice", "alice");
	afterAll(async () => {
		await s3.close();
		await drive.close();
	});

	test("backups made before v0.5 list, restore and go at every location", async () => {
		const folder = new DriveBackupStore("d-old", { clientId: "client", folderId: "" }, { clientSecret: "secret", refreshToken: "refresh-alice" }, drive.endpoints);
		const folderId = await folder.createFolder();
		const stores = {
			local: new LocalBackupStore(path.join(tempDir(), "panels")),
			s3: new S3BackupStore({ endpoint: s3.url, region: "us-east-1", bucket: "bucket", prefix: "old", accessKeyId: "AKID", pathStyle: true }, { secretAccessKey: "s3cret" }),
			drive: new DriveBackupStore("d-old", { clientId: "client", folderId }, { clientSecret: "secret", refreshToken: "refresh-alice" }, drive.endpoints),
		};
		for (const [kind, store] of Object.entries(stores)) {
			const { record, file } = oldBackup("test.cloud", "alpha");
			if (kind === "drive") seedDrive(drive, folderId, "alice", record, file);
			else {
				const text = path.join(tempDir(), "record");
				fs.writeFileSync(text, JSON.stringify(record));
				await store.put(`test.cloud/alpha/${record.id}.pbbackup`, { path: file, start: 0, size: record.size });
				await store.put(`test.cloud/alpha/${record.id}.json`, { path: text, start: 0, size: fs.statSync(text).size });
			}
			const shelf = shelfOf(store);
			const listed = await listBackups(shelf, "test.cloud", "alpha");
			expect({ kind, listed }).toEqual({ kind, listed: [{ ...record, root: null, added: record.size, needs: [], computer: null, name: null }] });
			expect(await listBackups(shelf, "test.cloud", null)).toEqual([]);
			const staged = await stageBackup(shelf, listed[0]!, tempDir(), () => undefined);
			expect(staged.data).toEqual({ kept: 1 });
			expect(fs.readFileSync(path.join(staged.filesDir, "world.dat"), "utf8")).toBe("old world");
			await removeBackup(shelf, listed[0]!);
			expect({ kind, left: await store.list("") }).toEqual({ kind, left: [] });
		}
	});

	test("backups from before targets are not listed and stay where they are", async () => {
		const root = path.join(tempDir(), "panels");
		const id = newBackupId();
		const old = path.join(root, "test.old");
		fs.mkdirSync(old, { recursive: true });
		fs.writeFileSync(path.join(old, `${id}.json`), JSON.stringify({ format: 1, id, panelId: "test.old", createdAt: new Date().toISOString(), size: 1, sha256: "a".repeat(64), panelVersion: null, label: null }));
		fs.writeFileSync(path.join(old, `${id}.pbbackup`), "x");
		expect(await listBackups(shelfOf(new LocalBackupStore(root)), "test.old", null)).toEqual([]);
		expect(fs.readdirSync(old).sort()).toEqual([`${id}.json`, `${id}.pbbackup`]);
	});

	test("the locations that were added join the shared list, and keep what signs in to them and what goes there", async () => {
		const dir = dataDir();
		const file = path.join(dir, "backups", "destinations.json");
		const settings = { endpoint: s3.url, region: "us-east-1", bucket: "bucket", prefix: "", accessKeyId: "AKID", pathStyle: true };
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, JSON.stringify({ version: 1, destinations: [{ id: "local", kind: "local", label: "This computer" }, { id: "d-0123456789ab", kind: "s3", label: "Old bucket", s3: settings }], panels: { "test.cloud": "d-0123456789ab" } }));
		const engine = new PaperCraneEngine(dir);
		engine.setSecret("d-0123456789ab.secret-key", "s3cret", "shell-backups");
		const { locations } = new BackupService(engine);
		const peers = peersAlone();
		locations.usePeers(peers);
		locations.start();
		await waitFor("the location to be shared", async () => readBackupConfig(file).added.length === 0);
		locations.stop();
		expect(peers.locations()).toEqual([{ id: "d-0123456789ab", kind: "s3", label: "Old bucket", rev: "", s3: settings }]);
		expect(readBackupConfig(file)).toMatchObject({ panels: { "test.cloud": "d-0123456789ab" }, held: { "d-0123456789ab": "" } });
		expect(locations.list().map(({ label }) => label)).toEqual(["This computer", "Old bucket"]);
		expect(await (await locations.shelfAt("d-0123456789ab")).store.list("")).toEqual([]);
	});
});
