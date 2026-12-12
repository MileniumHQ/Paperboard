import { batch, createEffect, createSignal, For, on, Show, untrack } from "solid-js";
import RecoveryNotice from "./RecoveryNotice";
import {
    PaperButton,
    PaperFlex,
    PaperIcon,
    PaperModal,
    PaperPageHeader,
    PaperQuote,
    PaperSelector,
    PaperSelectorItem,
    PaperText,
    PaperCard,
    createRead,
    showError,
} from "@mileniumhq/paperui";
import InstallProgressModal from "./InstallProgressModal";
import { useServer } from "../lib/server";
import { createInstallRun } from "../lib/installRun";
import {
    SOFTWARE,
    SOFTWARE_IDS,
    SOFTWARE_NAMES,
    getRequiredJavaVersion,
    type ServerSoftwareType,
} from "../lib/software";
import { isServerSoftware } from "../software/catalog";
import VersionPicker from "./VersionPicker";
import { errorMessage } from "../lib/failure";
import { t } from "../lang";

// Versions: swap the server software for a different software/version. This is a
// destructive boundary (world format and plugin compatibility can change),
// so it is offline-only and always warns before switching.
export default function Versions(props: { onRequestPluginUpdate?: () => void }) {
    const { calls, serverStatus, onChanged } = useServer();
    const [software, setSoftware] = createSignal<ServerSoftwareType>("paper");
    const [selectedVersion, setSelectedVersion] = createSignal("");
    const [installedSoftware, setInstalledSoftware] =
        createSignal<ServerSoftwareType>("paper");
    const [installedVersion, setInstalledVersion] = createSignal("");
    const [switching, setSwitching] = createSignal(false);
    const [postSwitchOpen, setPostSwitchOpen] = createSignal(false);
    const [postSwitchCount, setPostSwitchCount] = createSignal(0);
    const [uninstallingAll, setUninstallingAll] = createSignal(false);
    const [confirmSwitchOpen, setConfirmSwitchOpen] = createSignal(false);
    // blocking install modal: no onClose, so no dismiss path exists while
    // the switch runs. A footer Dismiss appears only once it failed, why.
    const [installOpen, setInstallOpen] = createSignal(false);
    const [installFailure, setInstallFailure] = createSignal("");
    const install = createInstallRun();
    const [postSwitchWarning, setPostSwitchWarning] = createSignal("");

    const online = () => serverStatus() !== "offline";

    // what is installed, read again when it was switched elsewhere; the
    // picker follows it while nothing else is picked
    const saved = createRead(() => calls.readServerConfig(), { changed: onChanged, message: errorMessage });
    createEffect(
        on(() => [saved.value()?.software, saved.value()?.version] as const, ([installed, version]) => {
            const picked = untrack(() => selectedVersion() !== installedVersion() || (selectedVersion() !== "" && software() !== installedSoftware()));
            batch(() => {
                if (isServerSoftware(installed)) {
                    setInstalledSoftware(installed);
                    if (!picked) setSoftware(installed);
                }
                if (typeof version === "string" && version) {
                    setInstalledVersion(version);
                    if (!picked) setSelectedVersion(version);
                }
            });
        }),
    );
    createEffect(on(saved.error, (err) => { if (err !== null) showError(t("versions.readFailedTitle"), err); }));

    // the version picked is the one installed: there is nothing to switch to
    const isInstalled = () => installedVersion() !== "" && software() === installedSoftware() && selectedVersion() === installedVersion();
    const canSwitch = () => !switching() && !online() && Boolean(selectedVersion()) && !isInstalled();

    const switchVersion = async () => {
        if (online()) {
            showError(t("versions.switchFailedTitle"), t("versions.stopFirst"));
            return;
        }
        if (!getRequiredJavaVersion(selectedVersion())) {
            showError(t("versions.switchFailedTitle"), t("versions.noJava", { version: selectedVersion() }));
            return;
        }
        setInstallFailure("");
        setInstallOpen(true);
        setSwitching(true);
        try {
            // count the OLD software's jars before the switch changes which
            // folder is active — that is what the uninstall prompt is about
            // nothing has changed yet when this fails, so the switch stops here
            const previousCount = await calls.listInstalledPlugins()
                .then((r) => r.plugins.length)
                .catch((err) => { throw new Error(t("versions.countFailed", { error: errorMessage(err) })); });

            const outcome = await install.run(software(), selectedVersion());

            setInstalledSoftware(software());
            setInstalledVersion(selectedVersion());
            setPostSwitchCount(previousCount);
            setPostSwitchWarning(outcome.warning ?? "");
            setInstallOpen(false);
            setPostSwitchOpen(true);
        } catch (err) {
            setInstallFailure(errorMessage(err));
        } finally {
            setSwitching(false);
        }
    };

    const uninstallAll = async () => {
        setUninstallingAll(true);
        try {
            // trash-first removal of every jar under both plugins/ and mods/, plus the install records
            await calls.uninstallAllPlugins();
            setPostSwitchCount(0);
            setPostSwitchOpen(false);
        } catch (err) {
            showError(t("versions.uninstallFailedTitle"), errorMessage(err));
        } finally {
            setUninstallingAll(false);
        }
    };

    return (
        <>
                    <PaperPageHeader icon="deployed_code" title={t("versions.title")} />

                    <RecoveryNotice />

                    <PaperCard>
                        <PaperFlex direction="column" gap="half" padding="full">
                            <PaperText size={3} weight={700}>
                                {t("versions.serverSoftware")}
                            </PaperText>
                            <PaperSelector
                                horizontal
                                name="serverSoftware"
                                value={software()}
                                onValueChange={(val) => {
                                    setSoftware(val as ServerSoftwareType);
                                    setSelectedVersion("");
                                }}
                            >
                                <For each={SOFTWARE_IDS}>
                                    {(id) => (
                                        <PaperSelectorItem value={id}>
                                            {SOFTWARE[id].name}
                                        </PaperSelectorItem>
                                    )}
                                </For>
                            </PaperSelector>
                        </PaperFlex>
                    </PaperCard>

                    <PaperCard>
                        <PaperFlex direction="column" gap="half" padding="full">
                            <PaperFlex
                                direction="row"
                                wrap
                                gap="onefourth"
                                justify="space-between"
                                align="center"
                                fullWidth
                            >
                                <PaperText size={3} weight={700}>
                                    {t("versions.minecraftVersion")}
                                </PaperText>
                                <PaperText size={2} color="text-subtle">
                                    {t("versions.installedLabel", {
                                        value: installedVersion()
                                            ? t("versions.installedValue", { software: SOFTWARE_NAMES[installedSoftware()], version: installedVersion() })
                                            : t("versions.none"),
                                    })}
                                </PaperText>
                            </PaperFlex>
                            <VersionPicker
                                software={software()}
                                selectedVersion={selectedVersion()}
                                onSelectVersion={setSelectedVersion}
                            />
                        </PaperFlex>
                    </PaperCard>

                    <PaperFlex direction="row" justify="flex-end" fullWidth>
                        <PaperButton
                            variant="success"
                            disabled={!canSwitch()}
                            onClick={() => setConfirmSwitchOpen(true)}>
                            <PaperIcon>{isInstalled() && !switching() ? "check" : "swap_vert"}</PaperIcon>
                            {switching()
                                ? t("versions.switching")
                                : isInstalled()
                                  ? t("versions.installed")
                                  : t("versions.switchTo", { software: SOFTWARE_NAMES[software()], version: selectedVersion() || "" })}
                        </PaperButton>
                    </PaperFlex>

            <PaperModal
                open={confirmSwitchOpen()}
                onClose={() => setConfirmSwitchOpen(false)}
                title={t("versions.confirmTitle")}
                size="small"
                footer={
                    <>
                        <PaperButton onClick={() => setConfirmSwitchOpen(false)}>
                            {t("common.cancel")}
                        </PaperButton>
                        <PaperButton
                            variant="danger"
                            onClick={() => {
                                setConfirmSwitchOpen(false);
                                void switchVersion();
                            }}>
                            {t("versions.switchAnyway")}
                        </PaperButton>
                    </>
                }
            >
                <PaperFlex direction="column" gap="half">
                    <PaperText preset="body">
                        {t("versions.confirmBody", { software: SOFTWARE_NAMES[software()], version: selectedVersion() })}
                    </PaperText>
                    <PaperQuote variant="warning" icon="warning" title={t("versions.backUpTitle")}>
                        {t("versions.backUpBody")}
                    </PaperQuote>
                </PaperFlex>
            </PaperModal>

            <InstallProgressModal
                open={installOpen()}
                rows={install.rows(software())}
                failure={installFailure() ? { title: t("versions.switchFailedTitle"), message: installFailure() } : undefined}
                onDismiss={() => {
                    setInstallOpen(false);
                    setInstallFailure("");
                }}
            />

            <PaperModal
                open={postSwitchOpen()}
                onClose={() => setPostSwitchOpen(false)}
                title={t("versions.switchedTitle")}
                size="small"
                footer={
                    <>
                        <Show when={SOFTWARE[software()].addons}>
                            <PaperButton
                                onClick={() => {
                                    setPostSwitchOpen(false);
                                    props.onRequestPluginUpdate?.();
                                }}>
                                {SOFTWARE[software()].addons?.kind === "mod" ? t("versions.updateMods") : t("versions.updatePlugins")}
                            </PaperButton>
                        </Show>
                        <Show when={postSwitchCount() > 0}>
                            <PaperButton
                                variant="danger"
                                disabled={uninstallingAll()}
                                onClick={() => void uninstallAll()}>
                                {uninstallingAll() ? t("versions.removing") : t("versions.uninstallAll")}
                            </PaperButton>
                        </Show>
                        <PaperButton onClick={() => setPostSwitchOpen(false)}>
                            {t("versions.done")}
                        </PaperButton>
                    </>
                }
            >
                <PaperFlex direction="column" gap="half">
                    <PaperText preset="body">
                        {SOFTWARE[software()].addons
                            ? t("versions.installedBody", { software: SOFTWARE_NAMES[software()], version: selectedVersion() })
                            : t("versions.noAddonSystem", { software: SOFTWARE_NAMES[software()] })}
                    </PaperText>
                    <Show when={postSwitchWarning()}>
                        <PaperQuote variant="warning" icon="warning" title={t("versions.cleanupTitle")}>
                            {postSwitchWarning()}
                        </PaperQuote>
                    </Show>
                    <Show when={postSwitchCount() > 0}>
                        <PaperQuote variant="warning" icon="warning" title={t("versions.existingJarsTitle")}>
                            {t("versions.existingJars", { count: postSwitchCount() })}
                        </PaperQuote>
                    </Show>
                </PaperFlex>
            </PaperModal>
        </>
    );
}
