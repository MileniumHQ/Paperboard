import { minecraftSoftware } from "../games/minecraft/index";
import { Show } from "solid-js";
import { PaperError, PaperPageHeader, PaperQuote, createRead } from "@mileniumhq/paperui";
import ConfigSettings from "./ConfigSettings";
import { useServer } from "../lib/server";
import { SOFTWARE_NAMES } from "../lib/software";
import { errorMessage } from "../lib/failure";
import { t } from "../lang";

// Loader: the installed software's own settings files (Paper's YAML,
// NeoForge/Forge TOML). The service owns reading and writing; this tab
// only shows what the files hold and sends one validated edit at a time.
export default function Loader(props: { active: boolean }) {
    const { calls, serverSoftware, serverStatus, onChanged } = useServer();
    // read whenever the tab opens or the software changes: the files
    // appear on the server's first start and differ per software. A
    // setting read again unchanged keeps its row
    const read = createRead(() => calls.readLoaderSettings(), {
        source: () => props.active && serverSoftware(),
        changed: onChanged,
        message: errorMessage,
    });
    const settings = read.value;
    const load = read.reload;

    const name = () => SOFTWARE_NAMES[minecraftSoftware(serverSoftware())];

    return (
        <>
            <PaperPageHeader icon="settings_applications" title={t("loader.title")} />
            {/* above the settings read before, or in their place */}
            <Show when={read.error()}>
                {(err) => (
                    <PaperError
                        fill={!settings()}
                        title={t("loader.loadFailed")}
                        error={err()}
                        action={{ label: t("loader.tryAgain"), disabled: read.loading(), onClick: () => void load() }}
                    />
                )}
            </Show>
            <Show when={settings()}>
                {(view) => (
                    <Show
                        when={!view().emptyMessage}
                        fallback={
                            <PaperQuote icon="info" title={t("loader.none", { software: name() })}>
                                {view().emptyMessage}
                            </PaperQuote>
                        }
                    >
                        <PaperQuote variant="warning" icon="info" title={t("loader.restart.title")}>
                            {serverStatus() !== "offline" ? t("loader.restart.messageRunning", { software: name() }) : t("loader.restart.message", { software: name() })}
                        </PaperQuote>
                        <Show when={view().missing.length > 0 && view().groups.length === 0}>
                            <PaperQuote icon="info" title={t("loader.notCreated.title")}>
                                {t("loader.notCreated.message", { software: name() })}
                            </PaperQuote>
                        </Show>
                        <ConfigSettings
                            groups={view().groups}
                            write={(id, value) => calls.writeLoaderSetting({ id, value })}
                            reload={load}
                        />
                    </Show>
                )}
            </Show>
        </>
    );
}
