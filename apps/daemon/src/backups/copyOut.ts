// Putting a backup's files somewhere other than where they came from: into a
// folder of this computer, as files or as one .tar.gz of them all. A file is
// written under another name first, so one that is replaced is whole at any
// moment, and nothing that isn't in the backup is touched.
import * as fs from "fs";
import * as path from "path";
import { randomUUID } from "crypto";
import { errorCode } from "@mileniumhq/paperapi/errors";
import { t } from "../lang";

/** a name nothing in the folder has: "name", else "name 2", before its ending */
export function freeName(folder: string, name: string, ending = path.extname(name)): string {
    const stem = name.slice(0, name.length - ending.length);
    for (let n = 1; ; n++) {
        const tried = n === 1 ? name : `${stem} ${n}${ending}`;
        if (!fs.lstatSync(path.join(folder, tried), { throwIfNoEntry: false })) return tried;
    }
}

async function putFile(from: string, to: string): Promise<void> {
    const part = path.join(path.dirname(to), `.${randomUUID()}.paperboard`);
    try {
        const { mode, atime, mtime } = await fs.promises.stat(from);
        await fs.promises.copyFile(from, part, fs.constants.COPYFILE_EXCL);
        await fs.promises.chmod(part, mode & 0o777);
        await fs.promises.utimes(part, atime, mtime);
        await fs.promises.rename(part, to);
    } catch (err) {
        await fs.promises.rm(part, { force: true });
        throw err;
    }
}

/** copies a staged file or folder onto `to`, over the files there that have its files' names */
export async function putOver(from: string, to: string): Promise<void> {
    const stat = await fs.promises.lstat(from);
    const there = await fs.promises.lstat(to).catch((err) => {
        if (errorCode(err) === "ENOENT") return null;
        throw err;
    });
    if (there?.isSymbolicLink()) throw new Error(t("backups.copyOut.isLink", { path: to }));
    if (there && there.isDirectory() !== stat.isDirectory()) throw new Error(there.isDirectory() ? t("backups.copyOut.folderNotFile", { path: to }) : t("backups.copyOut.fileNotFolder", { path: to }));
    if (!stat.isDirectory()) return putFile(from, to);
    await fs.promises.mkdir(to, { recursive: true });
    for (const name of await fs.promises.readdir(from)) await putOver(path.join(from, name), path.join(to, name));
}

/** the folder files are put in, checked */
export function destination(into: unknown): string {
    if (typeof into !== "string" || !path.isAbsolute(into)) throw new Error("into must be a whole path of a folder on this computer");
    if (!fs.statSync(into, { throwIfNoEntry: false })?.isDirectory()) throw new Error(t("backups.copyOut.notFolder", { path: into }));
    return into;
}
