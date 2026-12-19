// The page's line to Builder's service: on every paired computer for the
// home screen, and on the open site's own computer for everything done to it.
import { createContext, useContext } from "solid-js";
import { everywhere, onComputer, type ServiceClient } from "@mileniumhq/paperapi";
import { builderContract } from "../lib/contract";

/** The service on every paired computer, with its sites as this window mirrors them. */
export const builderEverywhere = () => everywhere(builderContract);
export type BuilderService = ServiceClient<typeof builderContract>;

// one client per computer: each mirrors the service's state, so one made per card or call would pile them up
const services = new Map<string, BuilderService>();
/** The service on one computer: its calls, its sites (`state`) and each page's values (`keyed.values`). */
export function builderOn(computer: string): BuilderService {
    let service = services.get(computer);
    if (!service) services.set(computer, (service = onComputer(computer).service(builderContract)));
    return service;
}

/** The open site: which one, the computer it is on, and that computer's service. */
export interface OpenSite {
    id: string;
    computer: string;
    service: BuilderService;
}

export const SiteContext = createContext<OpenSite>();

/** The open site; only inside its editor. */
export function useSite(): OpenSite {
    const site = useContext(SiteContext);
    if (!site) throw new Error("The open site is used outside its editor");
    return site;
}
