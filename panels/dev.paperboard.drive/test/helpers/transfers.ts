// Transfers between two throwaway drives, and a drive as another computer's service answers.
import { onTestFinished } from "bun:test";
import type { BackupRef, DriveTransfer } from "../../src/lib/contract";
import { Transfers, type RemoteDrive } from "../../src/lib/transfers";
import { openDrive, type TestDrive } from "./drive";

export async function setUpTransfers(copyBackup: (backup: BackupRef, into: string, onBytes: (done: number, total: number) => void) => Promise<string[]> = async () => []) {
    const a = await openDrive();
    const b = await openDrive();
    const drives: Record<string, TestDrive> = { a, b };
    let shown: DriveTransfer[] = [];
    const arrived: string[][] = [];
    const linksLeft: number[] = [];
    const changed: string[] = [];
    let ended: (() => void)[] = [];
    const transfers = new Transfers({
        drive: async (place) => drives[place].drive,
        onChange: (list) => {
            shown = list;
            if (list.some((t) => t.error !== undefined)) for (const done of ended.splice(0)) done();
        },
        onArrived: (_t, paths, left) => {
            arrived.push(paths);
            linksLeft.push(left);
            for (const done of ended.splice(0)) done();
        },
        changed: (place, folders) => changed.push(...folders.map((f) => `${place}:${f}`)),
        copyBackup,
    });
    onTestFinished(() => transfers.close());
    const over = () => new Promise<void>((resolve) => ended.push(resolve));
    const bring = async (options: Partial<Parameters<Transfers["bring"]>[0]> & { paths: string[] }) => {
        const done = over();
        const answer = await transfers.bring({ place: "b", folder: "", effect: "copy", from: { drive: a.drive, place: "a" }, ...options });
        if (answer.id) await done;
        return answer;
    };
    // another computer's Drive, as its service answers
    const remote: RemoteDrive = {
        part: (rel) => a.drive.part(rel),
        parts: (folder) => a.drive.parts(folder),
        read: async (rel, offset) => {
            const piece = await a.drive.read(rel, offset);
            return { ...piece, data: piece.data.toString("base64") };
        },
        delete: (paths) => a.drive.delete(paths),
    };
    return { a, b, bring, remote, transfers, over, arrived, linksLeft, changed, shown: () => shown };
}
