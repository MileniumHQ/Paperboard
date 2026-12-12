import { For, Show } from "solid-js";
import {
    PaperError,
    PaperPageHeader,
    PaperSelectMenu,
    PaperSelectMenuItem,
    PaperSettingItem,
    PaperSettingList,
    PaperText,
    PaperToggle,
    createRead,
    showError,
} from "@mileniumhq/paperui";
import { errorMessage } from "../lib/failure";
import { createSaves } from "../lib/saves";
import type { AutomationView } from "../service/automation";
import { useServer } from "../lib/server";
import { t } from "../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

const OFF = "off";
const HOURS = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`);
const hourLabel = (hour: string) => new Date(2000, 0, 1, Number(hour.slice(0, 2))).toLocaleTimeString(currentLanguage(), { hour: "numeric", minute: "2-digit" });

/** What the server does on its own, for every game: restart after a crash and once a day. */
export default function Automation() {
    const { calls, summary, onChanged } = useServer();
    const read = createRead(() => calls.readAutomation(), { changed: onChanged, message: errorMessage });
    const view = read.value;

    const saves = createSaves({ failed: (err) => showError(t("automation.saveFailed"), errorMessage(err)) });
    // each switch and menu saves its own field; the answer is the whole view
    const field = <K extends "restartAfterCrash" | "dailyRestart" | "autoUpdate">(key: K) =>
        saves.setting<AutomationView[K]>(key, () => view()![key], async (value) => {
            read.set(await calls.writeAutomation({ patch: { [key]: value } }));
        });

    return (
        <>
            <PaperPageHeader icon="schedule" title={t("automation.title")} />
            <Show
                when={view()}
                fallback={
                    <Show when={read.error()} fallback={<PaperText size={2} color="text-subtle">{t("automation.loading")}</PaperText>}>
                        {(err) => (
                            <PaperError
                                fill
                                title={t("automation.loadFailed")}
                                error={err()}
                                action={{ label: t("automation.tryAgain"), disabled: read.loading(), onClick: () => void read.reload() }}
                            />
                        )}
                    </Show>
                }
            >
                {(current) => {
                    const restartAfterCrash = field("restartAfterCrash");
                    const dailyRestart = field("dailyRestart");
                    const autoUpdate = field("autoUpdate");
                    return (
                        <PaperSettingList autoHeight>
                            <PaperSettingItem
                                title={t("automation.restartAfterCrash.title")}
                                description={t("automation.restartAfterCrash.description")}
                            >
                                <PaperToggle checked={restartAfterCrash.value()} onChange={restartAfterCrash.set} />
                            </PaperSettingItem>
                            <PaperSettingItem
                                title={t("automation.dailyRestart.title")}
                                description={t("automation.dailyRestart.description", { computer: summary().computerName, timeZone: current().timeZone })}
                            >
                                <PaperSelectMenu
                                    name="dailyRestart"
                                    value={dailyRestart.value() ?? OFF}
                                    onValueChange={(value) => dailyRestart.set(value === OFF ? null : String(value))}
                                >
                                    <PaperSelectMenuItem value={OFF}>{t("automation.dailyRestart.off")}</PaperSelectMenuItem>
                                    <For each={HOURS}>{(hour) => <PaperSelectMenuItem value={hour}>{hourLabel(hour)}</PaperSelectMenuItem>}</For>
                                </PaperSelectMenu>
                            </PaperSettingItem>
                            <Show when={current().canUpdate}>
                                <PaperSettingItem
                                    title={t("automation.autoUpdate.title")}
                                    description={t("automation.autoUpdate.description")}
                                >
                                    <PaperToggle checked={autoUpdate.value()} onChange={autoUpdate.set} />
                                </PaperSettingItem>
                            </Show>
                        </PaperSettingList>
                    );
                }}
            </Show>
        </>
    );
}
