// Throwaway directories for the daemon suite. Every directory lives under
// os.tmpdir() and is removed once every test file has run, so a run never
// leaves anything behind and never reaches the developer's ~/.paperboard.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { removeUnlocked } from "./removable";

const created: string[] = [];

// Runs after every test file (testkit/setup); bun test fires no exit handlers.
export function registerTestCleanup(cleanup: () => void | Promise<void>): void {
	const cleanups = (globalThis as { __paperboardTestCleanup?: Array<() => void | Promise<void>> }).__paperboardTestCleanup;
	if (!cleanups) throw new Error("testkit/setup is not preloaded: add it to the suite's bunfig.toml [test] preload");
	cleanups.push(cleanup);
}

registerTestCleanup(async () => {
	for (const dir of created.splice(0)) await removeUnlocked(dir);
});

// A fresh, empty temp directory. Its real path is returned, so paths the
// daemon resolves through realpath compare equal on macOS (/var -> /private/var).
export function tempDir(prefix = "pb-daemon-"): string {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
	created.push(dir);
	return dir;
}

// A data directory laid out like a real PAPERBOARD_DIR.
export function dataDir(): string {
	const dir = tempDir("pb-data-");
	for (const sub of ["packages", "panels", "configs", "files", "local", "logs", "sockets"]) {
		fs.mkdirSync(path.join(dir, sub), { recursive: true });
	}
	return dir;
}

// Puts an environment variable back as it was. An unset one is deleted:
// assigning undefined to process.env stores the text "undefined".
export function restoreEnv(name: string, previous: string | undefined): void {
	if (previous === undefined) delete process.env[name];
	else process.env[name] = previous;
}

export function removeDir(dir: string): void {
	fs.rmSync(dir, { recursive: true, force: true });
}

// Every file under dir, relative and with forward slashes, sorted.
export function listTree(dir: string): string[] {
	const out: string[] = [];
	const walk = (rel: string) => {
		for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
			const child = rel ? `${rel}/${entry.name}` : entry.name;
			out.push(child);
			if (entry.isDirectory()) walk(child);
		}
	};
	if (fs.existsSync(dir)) walk("");
	return out.sort();
}

// The permission bits of a file (POSIX only; callers branch on platform).
export function modeOf(file: string): number {
	return fs.statSync(file).mode & 0o777;
}
