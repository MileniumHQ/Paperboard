// The panel's service on every paired computer. Nothing here means one
// computer by default: a call is made on the computer it names (panelOn), or
// on the open server's own (useServer).
import type { Accessor } from "solid-js";
import { everywhere, onComputer, type ComputerApis, type ServiceCalls } from "@mileniumhq/paperapi";
import { scopedFiles } from "../scopedFiles";
import { gameServerContract } from "../service/contract";
import type { ServerSummary } from "../service";

/** The service on every paired computer, with its saved servers as this window mirrors them. */
export const panelEverywhere = () => everywhere(gameServerContract);
/** The service on one computer, as no one server reaches it: making a server, and the pictures a page shows. */
export const panelOn = (computer: string) => onComputer(computer).service(gameServerContract);
/** The service on one computer, for one of its servers. */
export const serverOn = (computer: string, server: string) => onComputer(computer).service(gameServerContract, { server });

/** The calls about one server. */
export type ServerCalls = ServiceCalls<typeof gameServerContract>;
/** The calls about no one server. */
export type PanelCalls = ReturnType<typeof panelOn>["calls"];
export type FileApi = ComputerApis["files"];

/** The server's files: every path is inside its folder. */
export const filesFor = (files: FileApi, summary: Accessor<ServerSummary>): FileApi => scopedFiles(files, () => summary().directory);
