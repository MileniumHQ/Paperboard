import { describe, expect, test } from "bun:test";
import { handOff, onHandoff, takeHandoffs, type HandoffAnswer } from "../../src/renderer/src/lib/panelHandoffs";

// What a widget hands its panel reaches that one panel frame, and the
// widget hears once whether it was taken.
describe("panel handoffs", () => {
    test("a handoff waits for its own frame, and only it takes it", () => {
        const answers: HandoffAnswer[] = [];
        let heard = 0;
        const off = onHandoff("c-a::dev.paperboard.drive", () => heard++);
        handOff("c-a::dev.paperboard.drive", { requestId: "r1", handoff: { files: [] }, answer: (result) => answers.push(result) });
        expect(heard).toBe(1);
        // the same panel on another computer is another frame
        expect(takeHandoffs("c-b::dev.paperboard.drive")).toEqual([]);
        const [held, ...rest] = takeHandoffs("c-a::dev.paperboard.drive");
        expect(rest).toEqual([]);
        expect(held?.handoff).toEqual({ files: [] });
        // taken once: nothing is left for a second frame of the panel
        expect(takeHandoffs("c-a::dev.paperboard.drive")).toEqual([]);
        held?.answer({ taken: true });
        held?.answer({ taken: false, error: "late" });
        expect(answers).toEqual([{ taken: true }]);
        off();
    });

    test("one answered before it is taken leaves the queue", () => {
        const answers: HandoffAnswer[] = [];
        handOff("c-a::dev.paperboard.blocks", { requestId: "r2", handoff: 1, answer: (result) => answers.push(result) });
        handOff("c-a::dev.paperboard.blocks", { requestId: "r3", handoff: 2, answer: (result) => answers.push(result) });
        const [first] = takeHandoffs("c-a::dev.paperboard.blocks");
        first?.answer({ taken: false, error: "The panel closed before it took it." });
        expect(answers).toEqual([{ taken: false, error: "The panel closed before it took it." }]);
    });
});
