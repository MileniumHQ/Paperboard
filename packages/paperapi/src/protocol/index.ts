// The wire protocol PaperAPI's transport and the PaperCrane daemon share:
// its version, each RPC action's params and answer (rpc.ts), and each pushed
// event's payload (events.ts). The daemon, the shell, the CLI and PaperAPI's
// own transport all read the wire through it.
export * from "./fields";
export * from "./rpc";
export * from "./events";

// The version v0.5's daemon speaks.
export const PROTOCOL_VERSION = 2;
export { computerIcon, isComputerIcon } from "../computerIcon";
