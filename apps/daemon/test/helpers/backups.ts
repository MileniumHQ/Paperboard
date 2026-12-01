// What the backup tests share: a location to work with, and a backup as
// Paperboard made them before v0.5.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { tarGz } from "testkit/archive";
import type { FakeDrive } from "testkit/cloud";
import { tempDir } from "testkit/fs";
import type { Shelf } from "../../src/backups/catalog";
import type { StoredLocation } from "../../src/backups/config";
import type { LocationPeers } from "../../src/backups/locations";
import { newBackupId, type BackupStore } from "../../src/backups/types";

export function shelfOf(store: BackupStore): Shelf {
	return { store, key: {}, workDir: tempDir() };
}

export function oldBackup(panelId: string, target: string | null) {
	const file = path.join(tempDir(), "archive.pbbackup");
	const bytes = tarGz([{ name: "data.json", content: JSON.stringify({ kept: 1 }) }, { name: "files", type: "dir" }, { name: "files/world.dat", content: "old world" }]);
	fs.writeFileSync(file, bytes);
	const record = {
		format: 2 as const,
		id: newBackupId(),
		panelId,
		target,
		createdAt: new Date().toISOString(),
		size: bytes.length,
		sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
		panelVersion: "1.0.0",
		label: null,
		paths: [""],
		exclude: [],
	};
	return { record, file };
}

/** puts an old backup in the stand-in for Google Drive the way that version did */
export function seedDrive(drive: FakeDrive, folderId: string, account: string, record: ReturnType<typeof oldBackup>["record"], file: string): void {
	const panel = crypto.createHash("sha256").update(record.panelId).digest("hex").slice(0, 40);
	drive.files.set(`old-${record.id}`, {
		id: `old-${record.id}`,
		account,
		name: `${record.id}.pbbackup`,
		mimeType: "application/gzip",
		parents: [folderId],
		description: JSON.stringify(record),
		appProperties: { pbFormat: "2", pbPanel: panel, pbTarget: record.target ?? "_panel", pbBackup: record.id },
		content: fs.readFileSync(file),
		trashed: false,
	});
}

/** the paired computers of a computer that has none, sharing locations with nobody */
export function peersAlone(): LocationPeers {
	const locations = new Map<string, StoredLocation>();
	return {
		locations: () => [...locations.values()],
		knowsLocation: (id) => locations.has(id),
		putLocation: (location) => { locations.set(location.id, location); },
		removeLocation: (id) => { locations.delete(id); },
		askComputer: async () => { throw new Error("no other computer"); },
		computers: () => [{ id: "c-own", name: "This computer", isThis: true }] as ReturnType<LocationPeers["computers"]>,
		group: () => [],
		on: () => undefined as never,
	};
}
