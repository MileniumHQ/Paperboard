import { minecraftSoftware } from "../games/minecraft/index";
import { CROSSPLAY, type CrossplayPlatform } from "../software/crossplay";

// Turning crossplay on or off is the service's setCrossplay call, which the
// Crossplay tab and Blocks share; the page only asks whether it can.

export function crossplayPlatform(software: string): CrossplayPlatform | null {
    return CROSSPLAY[minecraftSoftware(software)] ?? null;
}
