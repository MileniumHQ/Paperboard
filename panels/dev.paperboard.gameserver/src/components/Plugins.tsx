import { batch, createEffect, createSignal, For, on, Show } from "solid-js";
import {
    PaperButton,
    PaperCheckbox,
    PaperEffect,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperModal,
    PaperQuote,
    PaperText,
    type PaperFileReveal,
    createLatest,
    showError,
} from "@mileniumhq/paperui";
import { useServer } from "../lib/server";
import { errorMessage } from "../lib/failure";
import {
    checkPluginUpdates,
    pluginVersionWarning,
    updatePlugin,
    type InstallPreview,
    type PluginUpdateCheck,
} from "../lib/plugins";
import { pluginsKind } from "../lib/addons/plugins";
import AddonBrowser from "./addons/AddonBrowser";
import type { DetailExtras } from "./addons/AddonDetail";
import type { InstallExtrasProps } from "./addons/AddonModals";
import { createAddonBrowser } from "./addons/state";
import { t } from "../lang";

const versionNote = (dep: { file?: unknown; versionNumber: string; gameVersions: string[]; unresolvableReason?: string }) =>
    dep.file
        ? dep.gameVersions.length > 0
            ? t("plugins.versionWithGames", { version: dep.versionNumber || t("plugins.unknownVersion"), games: dep.gameVersions.join(", ") })
            : t("plugins.version", { version: dep.versionNumber || t("plugins.unknownVersion") })
        : (dep.unresolvableReason ?? t("plugins.couldNotResolve"));

// What installing a build also installs: its required dependencies, the
// optional ones to tick, and what clashes. Nothing installs until it resolves.
function DependencyPreview(props: InstallExtrasProps) {
    const { calls, serverVersion } = useServer();
    const [preview, setPreview] = createSignal<InstallPreview | null>(null);
    const [loading, setLoading] = createSignal(false);
    const [optional, setOptional] = createSignal<string[]>([]);
    // why the plan couldn't be resolved: Install waits until it is
    const [error, setError] = createSignal("");
    // Try again asks once more for the same version
    const [attempt, setAttempt] = createSignal(0);

    // a quick reselection must not show an older answer
    const latest = createLatest();
    createEffect(
        on([() => props.version?.id, optional, attempt], ([versionId, checked]) => {
            setPreview(null);
            setError("");
            props.report({ ready: false, payload: checked });
            setLoading(!!versionId);
            const current = latest();
            if (!versionId) return;
            // what installing a build takes, resolved by the service with no writes
            calls.previewPluginInstall({ projectId: props.target.projectId, title: props.target.title, versionId, includeOptionalKeys: checked }).then(
                (next) => {
                    if (!current()) return;
                    batch(() => {
                        setPreview(next);
                        setLoading(false);
                    });
                    props.report({ ready: !!next.mainFile && next.failures.length === 0, payload: checked });
                },
                (err) => {
                    if (!current()) return;
                    batch(() => {
                        setError(errorMessage(err));
                        setLoading(false);
                    });
                },
            );
        }),
    );

    return (
        <>
            <Show when={loading()}>
                <PaperText size={2} color="text-subtle">
                    {t("plugins.resolving")}
                </PaperText>
            </Show>
            <Show when={error()}>
                {(err) => <PaperError title={t("plugins.resolveFailedTitle")} error={err()} action={{ label: t("plugins.tryAgain"), onClick: () => setAttempt((n) => n + 1) }} />}
            </Show>
            <Show when={!loading() && preview()}>
                {(plan) => (
                    <>
                        <Show when={!plan().mainFile}>
                            <PaperQuote variant="warning" icon="warning" title={t("plugins.nothingTitle")}>
                                {t("plugins.nothingBody")}
                            </PaperQuote>
                        </Show>
                        <Show when={plan().failures.length > 0}>
                            <PaperQuote variant="warning" icon="warning" title={t("plugins.cantInstallTitle")}>
                                {plan().failures.join(" ")}
                            </PaperQuote>
                        </Show>
                        <Show when={!plan().matchesServer}>
                            <PaperQuote variant="warning" icon="warning" title={t("plugins.differentVersionTitle")}>
                                {pluginVersionWarning(plan().gameVersions, serverVersion())}
                            </PaperQuote>
                        </Show>

                        <Show when={plan().required.length > 0}>
                            <PaperText size={3} weight={700}>
                                {t("plugins.alsoInstalls")}
                            </PaperText>
                            <For each={plan().required}>
                                {(dep) => (
                                    <PaperFlex direction="row" justify="space-between" align="center" gap="half" fullWidth>
                                        <PaperText size={3}>{dep.name}</PaperText>
                                        <PaperText size={2} color="text-subtle">
                                            {versionNote(dep)}
                                        </PaperText>
                                    </PaperFlex>
                                )}
                            </For>
                        </Show>

                        <Show when={plan().optional.length > 0}>
                            <PaperText size={3} weight={700}>
                                {t("plugins.optional")}
                            </PaperText>
                            <For each={plan().optional}>
                                {(dep) => (
                                    <PaperCheckbox
                                        checked={optional().includes(dep.key)}
                                        disabled={!dep.file || props.installing}
                                        onChange={(checked) =>
                                            setOptional((prev) => (checked ? [...prev, dep.key] : prev.filter((k) => k !== dep.key)))
                                        }
                                        label={dep.name}
                                        description={versionNote(dep)}
                                    />
                                )}
                            </For>
                        </Show>

                        <Show when={plan().transitive.length > 0}>
                            <PaperText size={2} color="text-subtle">
                                {t("plugins.alsoPullsIn", { names: plan().transitive.map((dep) => dep.name).join(", ") })}
                            </PaperText>
                        </Show>

                        <Show when={plan().incompatible.length > 0}>
                            <PaperQuote variant="warning" icon="warning" title={t("plugins.incompatibleTitle")}>
                                {t("plugins.incompatibleBody", { names: plan().incompatible.map((dep) => dep.name).join(", ") })}
                            </PaperQuote>
                        </Show>

                        <Show when={plan().embedded.length > 0}>
                            <PaperText size={2} color="text-subtle">
                                {t("plugins.bundled", { names: plan().embedded.map((dep) => dep.name).join(", ") })}
                            </PaperText>
                        </Show>
                    </>
                )}
            </Show>
        </>
    );
}

// Plugins (Mods on a mod loader): the shared add-on browser, plus the
// update check the Versions tab can ask for and the Configure button that
// opens an add-on's settings in the Files tab.
export default function Plugins(props: {
    /** the Versions tab asked, after switching the server jar, for every add-on to be updated */
    updateRequested?: boolean;
    /** the request was taken: it runs once, however often the tab opens */
    onUpdateRequestTaken?: () => void;
    /** opens the Files tab at an add-on's settings */
    onConfigure?: (reveal: PaperFileReveal) => void;
}) {
    const server = useServer();
    const kind = pluginsKind(server);
    const browser = createAddonBrowser({ kind });
    const unit = () => kind.noun;
    const units = () => `${kind.noun}s`;

    const [updating, setUpdating] = createSignal(false);
    const [failures, setFailures] = createSignal<PluginUpdateCheck[] | null>(null);
    const [uninstallingFailure, setUninstallingFailure] = createSignal<string | null>(null);
    // what an update that left nothing to report did
    const [updated, setUpdated] = createSignal<{ title: string; message: string } | null>(null);

    const runUpdateCheck = async () => {
        if (updating()) return;
        setUpdating(true);
        setUpdated(null);
        try {
            const checks = await checkPluginUpdates(server);
            // nothing that was not updated is dropped silently: no compatible
            // build, a lookup or update that failed, and one with nothing to look up
            const failed: PluginUpdateCheck[] = checks.filter((c) => c.status === "incompatible" || c.status === "error" || c.status === "unchecked");
            const available = checks.filter((c) => c.status === "update-available");
            for (const check of available) {
                try {
                    await updatePlugin(server, check);
                } catch (err) {
                    failed.push({ ...check, status: "error", error: errorMessage(err) });
                }
            }
            await browser.reload();
            if (failed.length > 0) {
                setFailures(failed);
            } else {
                const count = available.length;
                if (checks.length === 0) setUpdated({ title: t("plugins.nothingToUpdateTitle"), message: t("plugins.nothingToUpdateBody", { units: units() }) });
                else if (count === 0) setUpdated({ title: t("plugins.upToDateTitle"), message: t("plugins.upToDateBody", { unit: unit() }) });
                else setUpdated({ title: t("plugins.updatedTitle"), message: t("plugins.updatedBody", { count, unit: unit(), units: units() }) });
            }
        } catch (err) {
            showError(t("plugins.updateFailedTitle", { units: units() }), errorMessage(err));
        } finally {
            setUpdating(false);
        }
    };

    const uninstallFailure = async (filename: string) => {
        setUninstallingFailure(filename);
        try {
            // service-owned: trash-first delete, never a bare fileApi.delete
            await server.calls.deletePlugin({ filename });
            setFailures((prev) => (prev ?? []).filter((f) => f.filename !== filename));
            await browser.reload();
        } catch (err) {
            // the result's dialog stays open: the toast shows over it
            showError(t("plugins.uninstallFailedTitle", { unit: unit() }), errorMessage(err));
        } finally {
            setUninstallingFailure(null);
        }
    };

    const withStatus = (status: PluginUpdateCheck["status"]) => (failures() ?? []).filter((f) => f.status === status);
    const incompatible = () => withStatus("incompatible");
    const notUpdated = () => withStatus("error");
    const unchecked = () => withStatus("unchecked");
    const resultTitle = () => {
        if (incompatible().length > 0 || notUpdated().length > 0) return t("plugins.resultFailedTitle", { unit: unit() });
        return t("plugins.notChecked", { count: unchecked().length, unit: unit(), units: units() });
    };

    // only what is known to have no build for this server is offered to be removed
    const uninstallIncompatible = async () => {
        for (const failure of incompatible()) await uninstallFailure(failure.filename);
    };

    // the Versions tab hands off here after switching the server jar; a
    // request made while an update runs waits for it, then runs once
    createEffect(
        on([() => props.updateRequested, updating], ([requested, busy]) => {
            if (!requested || busy) return;
            props.onUpdateRequestTaken?.();
            void runUpdateCheck();
        }),
    );

    // made per opened add-on, so a message about one never shows on the next
    const configure: DetailExtras = (entry, close) => {
        const [configuring, setConfiguring] = createSignal(false);
        const open = async () => {
            setConfiguring(true);
            try {
                const location = await server.calls.locateAddonConfig({ filename: entry.id });
                if (!location.reveal) throw new Error(location.message ?? t("plugins.settingsNotFound"));
                close();
                props.onConfigure?.(location.reveal);
            } catch (err) {
                showError(t("plugins.settingsFailedTitle"), errorMessage(err));
            } finally {
                setConfiguring(false);
            }
        };
        return {
            actions: (
                <PaperButton disabled={browser.busy() || configuring()} onClick={() => void open()}>
                    <PaperIcon>{configuring() ? "hourglass_top" : "settings"}</PaperIcon>
                    {t("plugins.configure")}
                </PaperButton>
            ),
            notice: null,
        };
    };

    return (
        <AddonBrowser
            browser={browser}
            installExtras={DependencyPreview}
            detailExtras={configure}
            actions={
                <PaperEffect variant="primary">
                    <PaperButton busy={updating()} onClick={() => void runUpdateCheck()}>
                        <PaperIcon>sync</PaperIcon>
                        {t("plugins.updateButton", { units: units() })}
                    </PaperButton>
                </PaperEffect>
            }
            notices={
                <Show when={updated()}>
                    {(done) => (
                        <PaperQuote variant="success" icon="check_circle" title={done().title} onDismiss={() => setUpdated(null)}>
                            {done().message}
                        </PaperQuote>
                    )}
                </Show>
            }
        >
            <PaperModal
                open={failures() !== null && failures()!.length > 0}
                onClose={() => setFailures(null)}
                title={resultTitle()}
                size="medium"
                footer={
                    <>
                        <Show when={incompatible().length > 1}>
                            <PaperButton variant="danger" disabled={uninstallingFailure() !== null} onClick={() => void uninstallIncompatible()}>
                                {t("plugins.uninstallIncompatible")}
                            </PaperButton>
                        </Show>
                        <PaperButton onClick={() => setFailures(null)}>{t("common.close")}</PaperButton>
                    </>
                }
            >
                <PaperFlex direction="column" gap="full">
                    <Show when={incompatible().length > 0}>
                        <PaperFlex direction="column" gap="half">
                            <PaperText preset="heading">{t("plugins.noBuildTitle")}</PaperText>
                            <PaperText preset="body">
                                {t("plugins.noBuildBody", { units: units() })}
                            </PaperText>
                            <For each={incompatible()}>
                                {(failure) => (
                                    <PaperFlex direction="row" justify="space-between" align="center" gap="half" fullWidth>
                                        <PaperFlex direction="column" gap="onefourth" minWidth={0}>
                                            <PaperText size={3} weight={600} breakWord>
                                                {failure.title}
                                            </PaperText>
                                            <PaperText size={2} color="text-subtle">
                                                {t("plugins.latestTargets", { versions: failure.latest?.gameVersions.join(", ") || t("plugins.anotherVersion") })}
                                            </PaperText>
                                        </PaperFlex>
                                        <PaperButton
                                            variant="danger"
                                            disabled={uninstallingFailure() === failure.filename}
                                            onClick={() => void uninstallFailure(failure.filename)}
                                        >
                                            <PaperIcon>delete</PaperIcon>
                                            {t("common.uninstall")}
                                        </PaperButton>
                                    </PaperFlex>
                                )}
                            </For>
                        </PaperFlex>
                    </Show>
                    <Show when={notUpdated().length > 0}>
                        <PaperFlex direction="column" gap="half">
                            <PaperText preset="heading">{t("plugins.notUpdatedTitle")}</PaperText>
                            <For each={notUpdated()}>
                                {(failure) => (
                                    <PaperFlex direction="column" gap="onefourth" minWidth={0}>
                                        <PaperText size={3} weight={600} breakWord>
                                            {failure.title}
                                        </PaperText>
                                        <PaperText preset="body" color="text-subtle" breakWord>
                                            {failure.error ?? t("plugins.updateFailedWithoutWhy")}
                                        </PaperText>
                                    </PaperFlex>
                                )}
                            </For>
                        </PaperFlex>
                    </Show>
                    <Show when={unchecked().length > 0}>
                        <PaperFlex direction="column" gap="half">
                            <PaperText preset="heading">{t("plugins.notCheckedTitle")}</PaperText>
                            <PaperText preset="body">
                                {t("plugins.notCheckedBody", { units: units() })}
                            </PaperText>
                            <For each={unchecked()}>
                                {(failure) => (
                                    <PaperText size={3} weight={600} breakWord>
                                        {failure.title}
                                    </PaperText>
                                )}
                            </For>
                        </PaperFlex>
                    </Show>
                </PaperFlex>
            </PaperModal>
        </AddonBrowser>
    );
}
