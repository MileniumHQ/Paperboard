// How a saved flow names its blocks: one of another computer's panel names
// that computer, in its type and in every type it reads or gives, and a flow
// saved before computers were named reads as it did, on its project's computer.
import { describe, expect, test } from "bun:test";
import type { BlockInfo } from "@mileniumhq/paperapi";
import { fromComputer, registryDefinitions } from "../src/lib/blockDefs";
import {
    choiceBlockType,
    computerOfBlock,
    onItsComputer,
    panelOn,
    parseRegistryBlockType,
    propertyBlockType,
    registryBlockType,
    splitPanel,
    splitTypeRef,
    typeRefOn,
} from "../src/lib/names";

const GAME = "dev.test.game";
const FAR = "c-0123456789abcdef";

describe("a block of another computer's panel", () => {
    test("names that computer, and splits back into the panel and the computer", () => {
        const type = registryBlockType({ kind: "result", panelId: panelOn(GAME, FAR), entry: "s1/command.pick", key: "name", typeRef: typeRefOn(`${GAME}:player`, FAR) });
        expect(type).toBe(`pb.result|${GAME}@${FAR}|s1/command.pick|name|${GAME}@${FAR}:player`);
        const name = parseRegistryBlockType(type)!;
        expect(splitPanel(name.panelId)).toEqual({ panelId: GAME, computer: FAR });
        expect(splitTypeRef(name.typeRef!)).toEqual({ typeRef: `${GAME}:player`, computer: FAR });
        expect(computerOfBlock(type)).toBe(FAR);
        expect(computerOfBlock(propertyBlockType(typeRefOn(`${GAME}:player`, FAR), "s1"))).toBe(FAR);
        expect(computerOfBlock(choiceBlockType(typeRefOn(`list<${GAME}:player>`, FAR), "none"))).toBe(FAR);
        expect(typeRefOn("list<text>", FAR)).toBe("list<text>");
        expect(() => panelOn(panelOn(GAME, FAR), FAR)).toThrow("already names its computer");
    });

    test("is offered for its commands, values and types only, each type named with its computer", () => {
        const listed: BlockInfo[] = [
            { panelId: GAME, entry: "type.player", schema: { kind: "type", id: "player", name: "Player", base: "text", dynamicChoices: true, fields: { best: { type: `${GAME}:player`, name: "Best Friend" } } } },
            { panelId: GAME, entry: "s1/command.kick", project: "s1", schema: { kind: "command", id: "kick", name: "Kick", inputs: { player: { type: `${GAME}:player`, name: "Player" } }, output: `list<${GAME}:player>`, outputName: "Kicked" } },
            { panelId: GAME, entry: "s1/value.online", project: "s1", schema: { kind: "value", id: "online", name: "Online", type: "number", changes: true } },
            { panelId: GAME, entry: "s1/event.joined", project: "s1", schema: { kind: "event", id: "joined", name: "Joined" } },
        ] as BlockInfo[];
        const { entries, projects } = fromComputer(listed, [{ panelId: GAME, id: "s1", name: "Survival" }], FAR);
        expect(projects).toEqual([{ panelId: `${GAME}@${FAR}`, id: "s1", name: "Survival" }]);
        expect(entries.map((e) => [e.panelId, e.entry])).toEqual([
            [`${GAME}@${FAR}`, "type.player"],
            [`${GAME}@${FAR}`, "s1/command.kick"],
            [`${GAME}@${FAR}`, "s1/value.online"],
        ]);
        expect(entries[0]!.schema).toMatchObject({ fields: { best: { type: `${GAME}@${FAR}:player` } } });
        expect(entries[1]!.schema).toMatchObject({ inputs: { player: { type: `${GAME}@${FAR}:player` } }, output: `list<${GAME}@${FAR}:player>` });
        expect(entries[2]!.schema).not.toHaveProperty("changes");

        // defined beside the project's own: a player from there only fits a socket that runs there
        const defs = registryDefinitions([...listed, ...entries], projects);
        const kick = (panelId: string) => defs.blocks.find((b) => b.type === registryBlockType({ kind: "command", panelId, entry: "s1/command.kick" }))!;
        expect((kick(`${GAME}@${FAR}`).args0 as { check: string[] }[])[0]!.check).toEqual([`${GAME}@${FAR}:player`, "String"]);
        expect((kick(GAME).args0 as { check: string[] }[])[0]!.check).toEqual([`${GAME}:player`, "String"]);
        expect(defs.blocks.some((b) => b.type === registryBlockType({ kind: "changes", panelId: `${GAME}@${FAR}`, entry: "s1/value.online" }))).toBe(false);
    });
});

test("a name that isn't one a block could have is refused, not read as some other computer", () => {
    for (const bad of ["c@d", "c|d", "c:d", "c<d", "c>d", "c/d", "c d", ""]) expect(() => panelOn(GAME, bad || " ")).toThrow("doesn't name a computer");
    expect(() => splitPanel(`@${FAR}`)).toThrow("names no panel");
    expect(() => splitPanel(`${GAME}@`)).toThrow("doesn't name a computer");
    expect(() => splitPanel(`${GAME}@${FAR}@${FAR}`)).toThrow("doesn't name a computer");
    expect(() => splitTypeRef(`${GAME}@:player`)).toThrow("doesn't name a computer");
    expect(() => splitTypeRef(`${GAME}@c@d:player`)).toThrow("doesn't name a computer");
    expect(() => splitTypeRef(`list<${GAME}@${FAR}:player>@x`)).toThrow("doesn't name a computer");
    expect(() => splitTypeRef(`list<${GAME}@${FAR}:player>`.replace(">", `|dev.other@c-1:thing>`))).toThrow("names two computers");
});

test("every custom type in a type names the computer, however deep it is and whichever panel it is of", () => {
    const deep = typeRefOn(`list<list<${GAME}:player>>`, FAR);
    expect(deep).toBe(`list<list<${GAME}@${FAR}:player>>`);
    expect(splitTypeRef(deep)).toEqual({ typeRef: `list<list<${GAME}:player>>`, computer: FAR });
    // a block of one panel that takes another's type: both are that computer's
    const other = typeRefOn("dev.test.other:thing", FAR);
    expect(other).toBe(`dev.test.other@${FAR}:thing`);
    expect(splitTypeRef(other)).toEqual({ typeRef: "dev.test.other:thing", computer: FAR });
});

test("a flow made on another computer and restored or imported onto the one its blocks name has them as its own", () => {
    const named = registryBlockType({ kind: "result", panelId: panelOn(GAME, FAR), entry: "s1/command.pick", key: "name", typeRef: typeRefOn(`list<${GAME}:player>`, FAR) });
    const elsewhere = registryBlockType({ kind: "command", panelId: panelOn(GAME, "c-fedcba9876543210"), entry: "s1/command.kick" });
    const flows = {
        workspace: { blocks: { blocks: [{ type: named, next: { block: { type: elsewhere, fields: { TEXT: `mail me@${FAR}` } } } }] } },
        schemas: { [named]: { panelId: panelOn(GAME, FAR), entry: "s1/command.pick", schema: { kind: "command", output: `list<${GAME}@${FAR}:player>` } } },
    };
    const own = onItsComputer(flows, FAR);
    const plain = registryBlockType({ kind: "result", panelId: GAME, entry: "s1/command.pick", key: "name", typeRef: `list<${GAME}:player>` });
    expect(own).toEqual({
        workspace: { blocks: { blocks: [{ type: plain, next: { block: { type: elsewhere, fields: { TEXT: `mail me@${FAR}` } } } }] } },
        schemas: { [plain]: { panelId: GAME, entry: "s1/command.pick", schema: { kind: "command", output: `list<${GAME}:player>` } } },
    });
    expect(computerOfBlock(plain)).toBeUndefined();
});

test("a flow saved before computers were named runs its blocks on its project's computer", () => {
    const saved = `pb.command|${GAME}|s1/command.kick`;
    expect(parseRegistryBlockType(saved)).toEqual({ kind: "command", panelId: GAME, entry: "s1/command.kick" });
    expect(splitPanel(GAME)).toEqual({ panelId: GAME });
    expect(splitTypeRef(`list<${GAME}:player>`)).toEqual({ typeRef: `list<${GAME}:player>` });
    expect(computerOfBlock(saved)).toBeUndefined();
    expect(computerOfBlock(propertyBlockType(`${GAME}:player`))).toBeUndefined();
});
