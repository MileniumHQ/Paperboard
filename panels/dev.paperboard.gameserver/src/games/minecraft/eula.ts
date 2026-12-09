import type { GameEula } from "../types";

const URL = "https://aka.ms/MinecraftEULA";
const HEADER = `#By changing the setting below to TRUE you are indicating your agreement to our EULA (${URL}).\n`;
// eula.txt is a java.util.Properties file: the key is case-sensitive, ends at
// "=", ":" or whitespace, and its value runs to the line's end with only the
// leading whitespace dropped. The last "eula" line wins, read through
// Boolean.parseBoolean ("true" in any case, nothing around it).
const ANSWER = /^[ \t\f]*eula(?=[ \t\f=:]|$)[ \t\f]*(?:[=:][ \t\f]*)?([^\r\n]*)/gm;

/** Mojang's agreement, in the eula.txt the server writes on its first start. */
export const minecraftEula: GameEula = {
    name: "Minecraft End User License Agreement",
    holder: "Mojang",
    url: URL,
    file: "eula.txt",
    accepted: (text) => [...(text ?? "").matchAll(ANSWER)].at(-1)?.[1].toLowerCase() === "true",
    // the server's own comments stay; each answer becomes true
    accept: (text) => {
        if (text !== null && [...text.matchAll(ANSWER)].length > 0) return text.replace(ANSWER, "eula=true");
        const before = text ?? HEADER;
        return `${before}${before && !before.endsWith("\n") ? "\n" : ""}eula=true\n`;
    },
};
