import { Show } from "solid-js";
import {
    PaperCopyButton,
    PaperError,
    PaperFlex,
    PaperPageHeader,
    PaperQuote,
    PaperSettingItem,
    PaperSettingList,
    PaperText,
    PaperToggle,
    createRead,
    showError,
} from "@mileniumhq/paperui";
import ConfigSettings from "./ConfigSettings";
import { errorMessage } from "../lib/failure";
import { createSaves } from "../lib/saves";
import { crossplayPlatform } from "../lib/crossplay";
import { useServer } from "../lib/server";
import { BEDROCK_PORT_SETTING_ID } from "../software/crossplay";
import { t } from "../lang";

// Crossplay: one switch for Geyser and Floodgate, then their settings.
// Turning it off removes the jars and keeps their settings folders, so
// turning it back on picks up where it left off.
export default function Crossplay(props: { active: boolean }) {
    const { calls, localIp, serverSoftware, serverStatus, onChanged } = useServer();
    // read whenever the tab opens or the software changes; a view read
    // again, or answered by a save, keeps the rows it did not change
    const read = createRead(() => calls.readCrossplay(), {
        source: () => props.active && crossplayPlatform(serverSoftware()) !== null && serverSoftware(),
        changed: onChanged,
        message: errorMessage,
    });
    const view = read.value;
    const load = read.reload;

    const enabled = () => Boolean(view()?.geyser && view()?.floodgate);

    // Turning crossplay on downloads Geyser and Floodgate, which takes a
    // while; the switch shows where it is going at once, and a second press
    // waits for the first to finish instead of racing it
    const saves = createSaves({ failed: (err) => showError(t("crossplay.changeFailed"), errorMessage(err)) });
    const crossplay = saves.setting("crossplay", enabled, async (on) => {
        try {
            read.set(await calls.setCrossplay({ on }));
        } catch (err) {
            // whatever did land is what the switch shows
            await load();
            throw err;
        }
    });

    const bedrockPort = () =>
        view()
            ?.groups.flatMap((group) => group.settings)
            .find((setting) => setting.id === BEDROCK_PORT_SETTING_ID)?.value;

    const half = () => {
        const current = view();
        if (!current || enabled()) return false;
        return current.geyser || current.floodgate;
    };

    const status = () => {
        if (crossplay.saving()) return crossplay.value() ? t("crossplay.turningOn") : t("crossplay.turningOff");
        return t("crossplay.status");
    };

    return (
        <>
            <PaperPageHeader icon="devices" title={t("crossplay.title")} />
            {/* above crossplay as it was read before, or in its place */}
            <Show when={read.error()}>
                {(err) => (
                    <PaperError
                        fill={!view()}
                        title={t("crossplay.loadFailed")}
                        error={err()}
                        action={{ label: t("crossplay.tryAgain"), disabled: read.loading(), onClick: () => void load() }}
                    />
                )}
            </Show>
            <Show when={view()}>
                <PaperSettingList autoHeight>
                    <PaperSettingItem title={t("crossplay.title")} description={status()}>
                        <PaperToggle checked={crossplay.value()} onChange={crossplay.set} />
                    </PaperSettingItem>
                </PaperSettingList>
                <Show when={half()}>
                    <PaperQuote variant="warning" icon="info" title={t("crossplay.half.title")}>
                        {t("crossplay.half.message")}
                    </PaperQuote>
                </Show>
                {/* its settings belong to the installed jars: gone the moment the switch turns off */}
                <Show when={enabled() && crossplay.value()}>
                    <Show when={serverStatus() !== "offline"}>
                        <PaperQuote variant="warning" icon="info" title={t("crossplay.restart.title")}>
                            {t("crossplay.restart.message")}
                        </PaperQuote>
                    </Show>
                    {/* the port is Geyser's setting: a config it could not read says why below */}
                    <Show when={bedrockPort()}>
                        {(port) => (
                            <PaperSettingList autoHeight>
                                <PaperSettingItem
                                    title={t("crossplay.address.title")}
                                    description={t("crossplay.address.description")}
                                >
                                    <PaperFlex direction="row" gap="half" align="center">
                                        <PaperText weight={700}>
                                            {localIp()}:{port()}
                                        </PaperText>
                                        <PaperCopyButton text={`${localIp()}:${port()}`} title={t("crossplay.address.copy")} />
                                    </PaperFlex>
                                </PaperSettingItem>
                            </PaperSettingList>
                        )}
                    </Show>
                    <ConfigSettings
                        groups={view()!.groups}
                        write={(id, value) => calls.writeCrossplaySetting({ id, value })}
                        reload={load}
                        plain
                    />
                    <PaperText size={2} color="text-subtle">
                        {t("crossplay.credit")}
                    </PaperText>
                </Show>
            </Show>
        </>
    );
}
