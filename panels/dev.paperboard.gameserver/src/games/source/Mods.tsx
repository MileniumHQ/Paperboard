import { createMemo, createSignal, For, Show } from "solid-js";
import {
    PaperButton,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperModal,
    PaperPageHeader,
    PaperQuote,
    PaperSettingItem,
    PaperSettingList,
    PaperText,
    PaperToggle,
    sameData,
    createRead,
    showError,
} from "@mileniumhq/paperui";
import { useServer } from "../../lib/server";
import { errorMessage } from "../../lib/failure";
import { createSaves } from "../../lib/saves";
import { discardUpload, listAdded, newStage, pickFiles, stageFolder } from "../../lib/addons/upload";
import { type SourceGameSpec, type SourceModView } from "./index";
import type { SourcePlugin } from "./sourcemod";
import { t } from "../../lang";

const SOURCEMOD = "sourcemod";

// SourceMod on a Source server: one switch for it, then its plugins, each
// turned on or off where SourceMod keeps them. There is no catalog that
// checks what it lists, so plugins come as .smx files the user uploads.
export default function SourceMods(props: { spec: SourceGameSpec; active: boolean }) {
    const { calls, files, serverStatus, onChanged } = useServer();
    const upload = pickFiles(files, t("games.source.mods.uploadPlugins"), t("games.source.mods.plugins"), ["smx"]);
    const discard = discardUpload(calls);
    // read while the tab is open, and again as the server starts or stops; a save's answer wins over a read sent before it
    const mods = createRead((): Promise<SourceModView> => calls.sourceSourcemod(), {
        source: () => props.active && serverStatus(),
        changed: onChanged,
        message: errorMessage,
    });
    const view = mods.value;
    const [working, setWorking] = createSignal<string | null>(null);
    const [notice, setNotice] = createSignal("");
    const [removing, setRemoving] = createSignal<SourcePlugin | null>(null);
    // the plugin stays named while its dialog closes
    const shownRemoving = createMemo<SourcePlugin | null>((prev) => removing() ?? prev, null);

    // SourceMod's switch and each plugin's flip at once; their saves, the
    // removals and the uploads run one at a time, so none races another
    const saves = createSaves({
        failed: (err, key, on) => {
            const what = key === SOURCEMOD ? "SourceMod" : (view()?.plugins.find((plugin) => plugin.file === key)?.title ?? key);
            showError(on ? t("games.source.mods.turnOnFailed", { what }) : t("games.source.mods.turnOffFailed", { what }), errorMessage(err));
        },
        changed: () => setNotice(""),
    });
    /** saves through `work`, and on a failure shows whatever did land */
    const answer = async (work: () => Promise<SourceModView>) => {
        try {
            mods.set(await work());
        } catch (err) {
            await mods.reload();
            throw err;
        }
    };
    // turning SourceMod on the first time downloads it, which can take a while
    const sourcemod = saves.setting(SOURCEMOD, () => view()?.on ?? false, (on) =>
        answer(() => calls.sourceSourcemodSet({ on })),
    );
    const pluginSetting = (file: string, enabled: () => boolean) =>
        saves.setting(file, enabled, (on) => answer(() => calls.sourcePlugin({ file, on })));

    const remove = async (plugin: SourcePlugin) => {
        setWorking(plugin.file);
        setNotice("");
        try {
            await saves.run(() => answer(() => calls.sourcePluginRemove({ file: plugin.file })));
            setRemoving(null);
        } catch (err) {
            // the dialog stays open
            showError(t("games.source.mods.removeFailed", { plugin: plugin.title }), errorMessage(err));
        } finally {
            setWorking(null);
        }
    };
    const uploadPlugins = async () => {
        const stage = newStage();
        setWorking("upload");
        setNotice("");
        try {
            const picked = await upload.pick(stageFolder(stage));
            if (picked.status === "canceled") {
                await discard(stage);
                return;
            }
            const { added, view: next } = await saves.run(() =>
                calls.sourcePluginUpload({ stage }),
            );
            mods.set(next);
            setNotice(t("games.source.mods.addedOn", { count: added.length, plugins: listAdded(added) }));
        } catch (err) {
            showError(t("games.source.mods.addFailed"), errorMessage(err));
            // quiet: the upload's own failure is on screen; a stage left behind holds no user data
            await discard(stage).catch((cleanup) => console.error(`[Mods] Failed to discard upload ${stage}:`, cleanup));
            await mods.reload();
        } finally {
            setWorking(null);
        }
    };
    // a plugin is the row of its file: a save's answer brings new objects, and the rows stay
    const pluginFiles = createMemo(() => (view()?.plugins ?? []).map((plugin) => plugin.file), undefined, { equals: sameData });
    const pluginOf = (file: string) => view()?.plugins.find((plugin) => plugin.file === file);

    const restart = () => {
        const current = view();
        return !!current && serverStatus() !== "offline" && current.on !== current.active;
    };
    const live = () => !!view()?.active;
    const status = () => {
        if (sourcemod.saving()) return sourcemod.value() ? t("games.source.mods.downloading") : t("games.source.mods.turningOff");
        return view()?.on ? t("games.source.mods.loadWithServer") : t("games.source.mods.adminCommands");
    };

    return (
        <>
            <PaperPageHeader icon="extension" title={t("games.shared.tabs.mods")}>
                <Show when={view()?.on && !view()?.missing}>
                    <PaperButton disabled={working() !== null || sourcemod.saving()} onClick={() => void uploadPlugins()}>
                        <PaperIcon aria-hidden="true">{working() === "upload" ? "hourglass_top" : upload.icon}</PaperIcon>
                        {upload.label}
                    </PaperButton>
                </Show>
            </PaperPageHeader>

            {/* above SourceMod as it was read before, or in its place */}
            <Show when={mods.error()}>
                {(err) => (
                    <PaperError
                        fill={!view()}
                        title={t("games.source.mods.pageLoadFailed")}
                        error={err()}
                        action={{ label: t("games.shared.tryAgain"), disabled: mods.loading(), onClick: () => void mods.reload() }}
                    />
                )}
            </Show>
            <Show when={view()}>
                {(current) => (
                    <PaperFlex direction="column" gap="full">
                        <PaperSettingList autoHeight>
                            <PaperSettingItem title="SourceMod" /* strings: brand name */ description={status()}>
                                <PaperToggle checked={sourcemod.value()} onChange={sourcemod.set} />
                            </PaperSettingItem>
                        </PaperSettingList>

                        <Show when={notice()}>
                            <PaperQuote variant="success" icon="check_circle" title={t("games.source.mods.addedTitle")} onDismiss={() => setNotice("")}>
                                {notice()}
                                {live() ? ` ${t("games.source.mods.runningNow")}` : ""}
                            </PaperQuote>
                        </Show>
                        <Show when={restart()}>
                            <PaperQuote variant="warning" icon="info" title={t("games.source.mods.restartTitle")}>
                                {current().on ? t("games.source.mods.restartLoad") : t("games.source.mods.restartRuns")}
                            </PaperQuote>
                        </Show>

                        <Show when={current().on && current().missing}>
                            <PaperQuote variant="warning" icon="warning" title={t("games.source.mods.missingTitle")}>
                                {t("games.source.mods.missingBody")}
                            </PaperQuote>
                        </Show>
                        {/* the plugins go with SourceMod the moment its switch turns off */}
                        <Show when={current().on && sourcemod.value() && !current().missing}>
                            <PaperText size={2} weight={700} color="text-subtle">{t("games.source.mods.plugins")}</PaperText>
                            <PaperSettingList autoHeight>
                                <For each={pluginFiles()}>
                                    {(file) => {
                                        const plugin = () => pluginOf(file)!;
                                        const enabled = pluginSetting(file, () => plugin().enabled);
                                        return (
                                            <PaperSettingItem title={plugin().title} description={plugin().bundled ? plugin().description : `${file} · ${plugin().description}`}>
                                                <PaperFlex direction="row" gap="half" align="center">
                                                    <Show when={!plugin().bundled}>
                                                        <PaperButton variant="text" disabled={working() !== null} onClick={() => setRemoving(plugin())}>
                                                            {t("common.remove")}
                                                        </PaperButton>
                                                    </Show>
                                                    <PaperToggle checked={enabled.value()} aria-label={t("games.source.mods.pluginOn", { plugin: plugin().title })} onChange={enabled.set} />
                                                </PaperFlex>
                                            </PaperSettingItem>
                                        );
                                    }}
                                </For>
                            </PaperSettingList>
                            <PaperText size={2} color="text-subtle">
                                {live() ? t("games.source.mods.changesLive") : t("games.source.mods.changesNextStart")}
                            </PaperText>
                        </Show>
                    </PaperFlex>
                )}
            </Show>

            <PaperModal
                open={removing() !== null}
                onClose={() => setRemoving(null)}
                title={t("games.source.mods.removeTitle", { plugin: shownRemoving()?.title ?? "" })}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setRemoving(null)}>{t("common.cancel")}</PaperButton>
                        <PaperButton variant="danger" disabled={working() !== null} onClick={() => { const plugin = removing(); if (plugin) void remove(plugin); }}>
                            {t("common.remove")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">
                    {t("games.source.mods.removeBody", { file: shownRemoving()?.file ?? "" })}
                </PaperText>
            </PaperModal>
        </>
    );
}
