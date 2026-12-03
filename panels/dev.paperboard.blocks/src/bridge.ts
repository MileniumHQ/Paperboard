// The page's line to the service on every paired computer. A project's calls
// go to the computer it is on.
import { everywhere, onComputer } from "@mileniumhq/paperapi";
import { blocksContract } from "./panel";

/** The service on every paired computer, with its projects as this window mirrors them. */
export const blocksEverywhere = () => everywhere(blocksContract);
/** The service on one computer. */
export const blocksOn = (computer: string) => onComputer(computer).service(blocksContract);

/** What finished or failed: a title naming the operation, and what happened. */
export interface Notice {
    kind: "done" | "failed";
    title: string;
    text: string;
}
