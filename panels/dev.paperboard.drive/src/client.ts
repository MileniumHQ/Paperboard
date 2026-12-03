// The panel's service on every paired computer, made from its contract.
// Nothing here means one computer by default: a call is made on the computer
// it names.
import { everywhere, onComputer, type ServiceClient } from "@mileniumhq/paperapi";
import { driveContract } from "./lib/contract";

/** The service on every paired computer, with its places as this window mirrors them. */
export const driveEverywhere = () => everywhere(driveContract);

const services = new Map<string, ServiceClient<typeof driveContract>>();
/** The service on one computer. */
export function driveOn(computer: string): ServiceClient<typeof driveContract> {
    let service = services.get(computer);
    if (!service) services.set(computer, (service = onComputer(computer).service(driveContract)));
    return service;
}
