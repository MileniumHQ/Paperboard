import fs from "node:fs/promises";
import path from "node:path";
import { t } from "../lang";

/**
 * Worlds uploaded as one file each, such as a Factorio save or a Terraria
 * .wld. The page brings the file into `dir` in the server folder first, and
 * it becomes a world only once it reads as one.
 */
export function fileWorldUploads(spec: {
    dir: string;
    extension: string;
    /** what a refused upload asks for: "a save" */
    what: string;
    /** throws when the file is not a world */
    check(file: string): Promise<unknown>;
}) {
    const pattern = new RegExp(`^upload-[0-9a-f-]{36}\\${spec.extension}$`);
    const source = (root: string, file: unknown) => {
        if (typeof file !== "string" || !pattern.test(file)) throw new Error(t("service.worldUploads.choose", { what: spec.what }));
        return path.join(root, spec.dir, file);
    };
    return {
        dir: spec.dir,
        /** Reads an upload so the page can name it; one that isn't a world is removed and refused. */
        async inspect<T>(root: string, file: unknown, read: (file: string) => Promise<T>): Promise<T> {
            const upload = source(root, file);
            try {
                return await read(upload);
            } catch (err) {
                await fs.rm(upload, { force: true });
                throw err;
            }
        },
        /** Moves a checked upload to where `target` says, never over a file there whatever its case; the upload is gone either way. */
        async add(root: string, file: unknown, target: () => { file: string; name: string }): Promise<void> {
            const upload = source(root, file);
            try {
                const into = target();
                await spec.check(upload);
                const directory = path.dirname(into.file);
                await fs.mkdir(directory, { recursive: true });
                const base = path.basename(into.file).toLowerCase();
                if ((await fs.readdir(directory)).some((f) => f.toLowerCase() === base)) throw new Error(t("service.worldUploads.exists", { name: into.name }));
                // COPYFILE_EXCL: a world written meanwhile under this name is kept, not replaced
                await fs.copyFile(upload, into.file, fs.constants.COPYFILE_EXCL);
            } finally {
                await fs.rm(upload, { force: true });
            }
        },
        async discard(root: string, file: unknown): Promise<void> {
            await fs.rm(source(root, file), { force: true });
        },
    };
}
