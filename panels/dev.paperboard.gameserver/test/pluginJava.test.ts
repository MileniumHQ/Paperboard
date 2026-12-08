import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { zipSync } from "fflate";
import { assertServerJavaRuns } from "../src/service/plugins";
import { readJarClassVersion } from "../src/service/jarEntries";
import { tempDir } from "./helpers/tmp";

/** a class file's header: its magic, then the class-file version (Java's version plus 44) */
const classFile = (java: number) => new Uint8Array([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, java + 44, 0, 0]);
function jar(classes: Record<string, number>): string {
    const file = path.join(tempDir(), "plugin.jar");
    fs.writeFileSync(file, zipSync({ "plugin.yml": new TextEncoder().encode("name: Test\n"), ...Object.fromEntries(Object.entries(classes).map(([name, java]) => [name, classFile(java)])) }));
    return file;
}

// a plugin built for a newer Java than the server runs would install, then be skipped at every start
describe("a plugin's Java", () => {
    test("the classes say what Java a jar needs; a multi-release jar's newer classes don't count", async () => {
        expect(await readJarClassVersion(jar({ "a/Main.class": 21, "a/Util.class": 17 }))).toBe(65);
        expect(await readJarClassVersion(jar({ "a/Main.class": 17, "META-INF/versions/25/a/Main.class": 25 }))).toBe(61);
        expect(await readJarClassVersion(jar({}))).toBeNull();
        // a Java 8 library's module-info.class is built for Java 9, and Java 8 never reads it
        expect(await readJarClassVersion(jar({ "module-info.class": 9, "a/Main.class": 8, "shaded/gson/module-info.class": 9 }))).toBe(52);
    });

    test("one built for a newer Java than the server runs is refused, naming both", async () => {
        const java25 = jar({ "com/sk89q/worldedit/bukkit/WorldEditPlugin.class": 25 });
        // 1.21.x runs on Java 21
        await expect(assertServerJavaRuns(java25, "1.21.1", "WorldEdit v7.4.6")).rejects.toThrow("WorldEdit v7.4.6 needs Java 25, and this server runs Java 21 (Minecraft 1.21.1). Choose an older version of it.");
        await expect(assertServerJavaRuns(jar({ "a/Main.class": 21 }), "1.21.1", "Built for 21")).resolves.toBeUndefined();
        await expect(assertServerJavaRuns(jar({ "a/Main.class": 8 }), "1.21.1", "Built for 8")).resolves.toBeUndefined();
        // a server on Java 25 runs it
        await expect(assertServerJavaRuns(java25, "26.1", "WorldEdit v7.4.6")).resolves.toBeUndefined();
    });
});
