// Drive on a stage: its own service, with two things standing in.
// - The video a scene copies to another computer stops being read part-way
//   (shots/data.ts COPIED), so the copy is caught moving; the computer it
//   goes to reads it from this one a piece at a time.
// - Every computer of the stage is a folder on this computer's disk: each
//   says its own disk is as full as data.ts has it.
import fs from "node:fs";
import { otherComputer } from "shotkit/standIn";
import { COMPUTERS, COPIED, STAGE_DISK } from "./data";

export { default } from "../src/service";

const open = fs.promises.open;
fs.promises.open = (async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    if (String(args[0]).endsWith(`/${COPIED.path}`)) {
        const read = handle.read.bind(handle);
        // past where it holds, a piece is never read
        handle.read = ((buffer: Buffer, offset: number, length: number, position: number) =>
            position >= COPIED.holdsAt ? new Promise(() => {}) : read(buffer, offset, length, position)) as typeof handle.read;
    }
    return handle;
}) as typeof open;

const statfs = fs.promises.statfs;
const other = otherComputer();
const own = other === null ? STAGE_DISK : COMPUTERS.find((computer) => computer.name === other);
if (!own) throw new Error(`Drive's shots have no disk for the computer ${other}`);
fs.promises.statfs = (async (...args: Parameters<typeof statfs>) => {
    // Drive asks for numbers, not bigints
    const st = await statfs(args[0]);
    return { ...st, bavail: Math.round(own.free / st.bsize), bfree: Math.round(own.free / st.bsize), blocks: Math.round(own.total / st.bsize) };
}) as typeof statfs;
