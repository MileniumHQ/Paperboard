import { isSymbol, type PaperSymbol } from "./symbol";

// One DNS-SD TXT string has a one-byte length, including the five bytes of "icon=".
// Bound the input before segmenting it: a single grapheme can be arbitrarily long.
export function isComputerIcon(value: unknown): value is PaperSymbol {
    return typeof value === "string" && value.length <= 250 && new TextEncoder().encode(value).length <= 250 && isSymbol(value);
}

export function computerIcon(value: unknown): PaperSymbol {
    if (!isComputerIcon(value)) throw new Error("Invalid computer icon");
    return value;
}
