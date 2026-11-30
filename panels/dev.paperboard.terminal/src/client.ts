// The panel's service and the shells of every paired computer. Nothing here
// means one computer by default: a call is made on the computer it names.
import { everywhere, onComputer, sharedBy, type ServiceClient } from "@mileniumhq/paperapi";
import { terminalContract } from "./lib/contract";

/** The service on every paired computer, with its tabs as this window mirrors them. */
export const tabsEverywhere = () => everywhere(terminalContract);

/** What every paired computer holds of the panel. */
export const sharedTabs = () => sharedBy(terminalContract);

const services = new Map<string, ServiceClient<typeof terminalContract>>();
/** The service on one computer. */
export function terminalOn(computer: string): ServiceClient<typeof terminalContract> {
    let service = services.get(computer);
    if (!service) services.set(computer, (service = onComputer(computer).service(terminalContract)));
    return service;
}

/** Reads one computer's tabs again, for every mirror of them in this window. */
export async function refreshTabs(computer: string): Promise<void> {
    // let go of at once: a mirror kept past the computer's unpairing would be the dead one it pairs again with
    const { state } = onComputer(computer).service(terminalContract);
    try {
        await state.refresh();
    } finally {
        state.dispose();
    }
}

/** The shells on one computer. */
export const shellsOn = (computer: string) => onComputer(computer).terminals;
