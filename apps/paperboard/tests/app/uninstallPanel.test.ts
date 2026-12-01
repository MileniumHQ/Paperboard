// A panel's removal, from every computer paired with the one it was picked on.
import { expect, test } from "bun:test";
import { removePanel, removesFrom } from "../../src/renderer/src/components/panels/removePanel";

const paired = (id: string) => ({ id, sharedId: `c-${id}` });

test("it goes from the computers paired with each other, and one paired one way is left alone", () => {
    const computers = [paired("a"), paired("b"), { id: "old" }];
    expect(removesFrom("a", computers).map(({ id }) => id)).toEqual(["a", "b"]);
    expect(removesFrom("old", computers).map(({ id }) => id)).toEqual(["old"]);
    expect(removesFrom("gone", computers)).toEqual([]);
    expect(removesFrom(undefined, computers)).toEqual([]);
});

test("a computer that fails doesn't stop the others, and is named; only those it left are let go of", async () => {
    const left: string[] = [];
    const asked: string[] = [];
    const on = [{ id: "a", name: "Desk" }, { id: "b", name: "Attic" }, { id: "c", name: "Rack" }];
    const result = await removePanel(on, true, {
        uninstall: async (id) => {
            asked.push(id);
            if (id === "a") throw new Error("busy");
            return id === "c" ? { packagesWarning: "java stays" } : {};
        },
        removed: async (id) => void left.push(id),
        failed: () => undefined,
    });
    expect(asked).toEqual(["a", "b", "c"]);
    expect(left).toEqual(["b", "c"]);
    expect(result).toEqual({ failures: ["Desk: busy"], warnings: ["Rack: java stays"] });
});
