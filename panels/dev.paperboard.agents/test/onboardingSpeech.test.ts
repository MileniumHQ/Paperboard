// Onboarding's lines are stage-directed text; the name the user typed goes
// into one, and is said as typed, whatever it holds.
import { describe, expect, test } from "bun:test";
import { parse } from "../src/onboarding/speech";
import { scriptFor } from "../src/onboarding/script";

const said = (line: string) =>
    parse(line)
        .map((beat) => (beat.kind === "text" ? beat.text : ""))
        .join("");

describe("onboarding's lines", () => {
    test("a typed name is said as it is, brackets, stars and backslashes included", () => {
        for (const name of ["[bot]", "[happy]", "**Bold**", "a\\b", "[pause 9", "Sam"]) {
            const [line] = scriptFor(name).named(name);
            expect(said(line!)).toStartWith(`${name} it is!`);
            // the script's own directions still are directions
            expect(parse(line!).filter((beat) => beat.kind === "face" || beat.kind === "bounce")).toHaveLength(3);
        }
    });

    test("every line of every script parses", () => {
        for (const name of ["Sam", "Verity"]) {
            const script = scriptFor(name);
            for (const line of [...script.named(name), script.place, ...script.signIn, ...script.computer, ...script.later, ...script.install]) {
                expect(() => parse(line)).not.toThrow();
            }
        }
    });
});
