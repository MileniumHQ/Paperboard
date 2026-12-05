// The page's and widgets' line to the service. A bot's calls go to the
// computer it runs on (botOn), its pictures too; the widgets ask this one.
import { createContext, useContext } from "solid-js";
import { everywhere, onComputer, serviceClient } from "@mileniumhq/paperapi";
import { botCreatorContract } from "./contract";

export const botCreator = serviceClient(botCreatorContract);

/** The service on every paired computer, with its bots as this window mirrors them. */
export const botsEverywhere = () => everywhere(botCreatorContract);
/** The service on one computer. */
export const botOn = (computer: string) => onComputer(computer).service(botCreatorContract);

/** The open bot's service, on its own computer. */
export const BotContext = createContext<ReturnType<typeof botOn>>();
export function useBot(): ReturnType<typeof botOn> {
    const bot = useContext(BotContext);
    if (!bot) throw new Error("A bot's page is outside its bot");
    return bot;
}
