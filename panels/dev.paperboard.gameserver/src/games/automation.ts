import type { GameTab } from "./types";
import { t } from "../lang";
import type { CallName } from "../service/contract";

/** Every game's Automation tab: restart after a crash and the daily restart. */
export const AUTOMATION_TAB: GameTab = { id: "automation", get label() { return t("games.shared.tabs.automation"); }, icon: "schedule", get group() { return t("games.shared.tabGroups.server"); }, owner: "shared" };
export const AUTOMATION_CALLS: readonly CallName[] = ["readAutomation", "writeAutomation"];
