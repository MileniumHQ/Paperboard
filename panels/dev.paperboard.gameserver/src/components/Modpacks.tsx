import { createSignal, Show } from "solid-js";
import { PaperFlex, PaperProgress, PaperQuote, PaperText } from "@mileniumhq/paperui";
import RecoveryNotice from "./RecoveryNotice";
import { useServer } from "../lib/server";
import { loaderName, modpacksKind } from "../lib/addons/modpacks";
import { versionLabel } from "../lib/addons/presentation";
import type { ModpackInstallOutcome } from "../service/contract";
import AddonBrowser from "./addons/AddonBrowser";
import type { InstallExtrasProps } from "./addons/AddonModals";
import { createAddonBrowser } from "./addons/state";
import { t } from "../lang";

// what the service's install stage is called
function stageLabel(stage: "preparing" | "downloading" | "installing-server" | "placing" | "completed" | "error"): string {
    switch (stage) {
        case "preparing":
            return t("modpacks.stage.preparing");
        case "downloading":
            return t("modpacks.stage.downloading");
        case "installing-server":
            return t("modpacks.stage.installingServer");
        case "placing":
            return t("modpacks.stage.placing");
        case "completed":
            return t("modpacks.stage.completed");
        case "error":
            return t("modpacks.stage.error");
    }
}

// where an install is, from the service's progress
function InstallStages() {
    const { modpackProgress } = useServer();
    return (
        <Show when={modpackProgress()}>
            {(p) => (
                <PaperFlex direction="column" gap="half">
                    <PaperText size={2} color="text-subtle">
                        {stageLabel(p().stage)}
                        {p().stage === "downloading" ? ` ${t("modpacks.downloadProgress", { done: p().done, total: p().total })}` : ""}
                    </PaperText>
                    <PaperProgress
                        value={p().stage === "downloading" ? p().done : undefined}
                        max={Math.max(1, p().total)}
                        aria-label={stageLabel(p().stage)}
                    />
                </PaperFlex>
            )}
        </Show>
    );
}

// Installing a pack replaces the mod set and may move the server to the
// pack's Minecraft version, so the dialog says so and shows the stages.
function ModpackInstallNotes(props: InstallExtrasProps) {
    const { serverVersion } = useServer();
    const switches = () => {
        const versions = props.version?.gameVersions;
        return !!versions && versions.length > 0 && !versions.includes(serverVersion());
    };
    return (
        <>
            <PaperQuote variant="warning" icon="warning" title={t("modpacks.replacesTitle")}>
                {t("modpacks.replacesBody")}
                <Show when={switches()}>
                    {" "}
                    {t("modpacks.switchesVersion", { versions: props.version!.gameVersions!.join(", ") })}
                </Show>
            </PaperQuote>
            <Show when={props.installing}>
                <InstallStages />
            </Show>
        </>
    );
}

// Modpacks: one Modrinth pack for the server's loader, in the shared add-on
// browser, with the server-must-be-stopped rule, the recovery notice and
// the outcome of the last install.
export default function Modpacks(props: { active: boolean }) {
    const server = useServer();
    const { serverStatus } = server;
    const [outcome, setOutcome] = createSignal<ModpackInstallOutcome | null>(null);
    const browser = createAddonBrowser({
        kind: modpacksKind(server),
        active: () => props.active,
        installed: (result) => setOutcome(result as ModpackInstallOutcome),
        removed: () => setOutcome(null),
    });

    return (
        <AddonBrowser
            browser={browser}
            installExtras={ModpackInstallNotes}
            notices={
                <>
                    <RecoveryNotice />
                    <Show when={browser.uploading()}>
                        <PaperQuote icon="info" title={t("modpacks.uploadingTitle")}>
                            <InstallStages />
                        </PaperQuote>
                    </Show>
                    <Show when={serverStatus() !== "offline"}>
                        <PaperQuote icon="info" title={t("modpacks.runningTitle")}>
                            {t("modpacks.runningBody")}
                        </PaperQuote>
                    </Show>
                    <Show when={outcome()}>
                        {(done) => (
                            <PaperQuote
                                variant={done().warning ? "warning" : "success"}
                                icon={done().warning ? "warning" : "check_circle"}
                                title={t("modpacks.installedTitle", { title: done().title, version: versionLabel(done().versionNumber) })}
                            >
                                <PaperFlex direction="column" gap="half">
                                    <span>
                                        <Show when={done().switchedServer}>
                                            {t("modpacks.switchedServer", {
                                                loader: loaderName(server.serverSoftware()),
                                                loaderVersion: done().loaderVersion,
                                                mcVersion: done().mcVersion,
                                            })}{" "}
                                        </Show>
                                        {t("modpacks.replacedInTrash")}
                                    </span>
                                    <Show when={done().kept.length > 0}>
                                        <span>
                                            {done().kept.length > 3
                                                ? t("modpacks.keptMore", { names: done().kept.slice(0, 3).join(", "), more: done().kept.length - 3 })
                                                : t("modpacks.keptSome", { names: done().kept.join(", ") })}
                                        </span>
                                    </Show>
                                    <Show when={done().warning}>
                                        <span>{done().warning}</span>
                                    </Show>
                                </PaperFlex>
                            </PaperQuote>
                        )}
                    </Show>
                </>
            }
        />
    );
}
