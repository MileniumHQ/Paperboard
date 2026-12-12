// What a running crane writes for its clients (local/crane.json): where it
// listens and the host token. Apart from crane.ts so what only reads it (a
// Shotkit stage, whose app runs its crane itself) needs none of a test's setup.
import * as fs from "node:fs";
import * as path from "node:path";

export interface CraneHandshake {
	port: number;
	token: string | null;
	startId: string;
	pid: number;
	listen: { host: string; port: number; secure: boolean };
}

export function readHandshake(dataDir: string): CraneHandshake | null {
	const file = path.join(dataDir, "local", "crane.json");
	if (!fs.existsSync(file)) return null;
	return JSON.parse(fs.readFileSync(file, "utf8"));
}
