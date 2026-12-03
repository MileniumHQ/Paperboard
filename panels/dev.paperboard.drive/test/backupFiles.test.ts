// Every panel's backups as files, and which computer a location's id means.
import { describe, expect, test } from "bun:test";
import type { BackupRecord, BackupsAtLocation } from "@mileniumhq/paperapi";
import { backupRef, backupsAt, locationAsSeen, panelBackups } from "../src/lib/backupFiles";

const record = (id: string, over: Partial<BackupRecord> = {}): BackupRecord => ({
    format: 3,
    id,
    panelId: "games",
    target: "s1",
    createdAt: "2026-12-01T10:00:00.000Z",
    size: 1,
    sha256: "",
    panelVersion: null,
    label: null,
    root: null,
    paths: [""],
    exclude: [],
    added: 1,
    needs: [],
    computer: null,
    name: "Survival: 1/2",
    ...over,
});
const at = (id: string, kind: "local" | "computer" | "s3", backups: BackupRecord[]): BackupsAtLocation => ({ location: { id, kind, label: id, detail: "", removable: false, usable: true }, backups, error: null });
const A = "c-aaaaaaaaaaaaaaaa";
const B = "c-bbbbbbbbbbbbbbbb";

describe("backups as files", () => {
    const panels = panelBackups(
        [at("local", "local", [record("1"), record("2", { createdAt: "2026-12-01T10:00:30.000Z" })]), at("s3", "s3", [record("3", { panelId: "bots", target: null, name: null })])],
        (id) => ({ games: "Game Server", bots: "Bot Creator" })[id] ?? id,
    );

    test("each thing a panel backs up is a folder, newest first, under a name files can have", () => {
        expect(panels.map((p) => p.panelId)).toEqual(["bots", "games"]);
        const [server] = panels[1].items;
        expect(server).toMatchObject({ folder: "s1", name: "Survival  1 2" });
        expect(server.backups.map((b) => b.record.id)).toEqual(["2", "1"]);
        // two of one minute: the older keeps the plain name
        expect(server.backups[0].name).toBe(server.backups[1].name.replace(".tar.gz", " 2.tar.gz"));
        // a panel that backs itself up whole has no folder
        expect(panels[0].items[0].folder).toBe("");
        expect(panels[0].items[0].backups[0].name).toStartWith("Bot Creator ");
    });

    test("a chosen folder is every backup in it", () => {
        const games = panels[1];
        expect(backupsAt(games, ["s1"]).length).toBe(2);
        expect(backupsAt(games, [games.items[0].backups[1].path]).map((b) => b.record.id)).toEqual(["1"]);
    });

    test("a computer's own folder is another's by its id, and the other way round", () => {
        expect(locationAsSeen({ id: "local" }, A, B)).toBe(A);
        expect(locationAsSeen({ id: B }, A, B)).toBe("local");
        expect(locationAsSeen({ id: "local" }, A, A)).toBe("local");
        expect(locationAsSeen({ id: "d-000000000000" }, A, B)).toBe("d-000000000000");
        expect(backupRef(panels[1].items[0].backups[1], A, B)).toMatchObject({ locationId: A, target: "s1", backupId: "1" });
    });
});
