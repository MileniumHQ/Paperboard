// PaperUI's base styles, then the shell's own, before any module with a CSS
// module of its own: the shell's CSS modules override PaperUI's base rules at
// equal specificity, so they must come later in the cascade. Here, every
// entry that imports App gets that order.
import "@mileniumhq/paperui/style.css";
import "./shell.css";

import { batch, type Component, createEffect, createMemo, createRenderEffect, createSignal, on, onCleanup, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { getVarCss, PaperProvider, PaperFlex, PaperModal, showError, showToast } from "@mileniumhq/paperui";
import { currentLanguage, type Language } from "@mileniumhq/paperapi/strings";
import { computersApi, isBrowserShell, quitApi, shellApi, type ComputerInfo } from "./lib/shell";
import { reloadShowingSettings, takeSettingsAfterReload } from "./lib/languageChange";
import { setFrameLook, setMobileMode } from "./lib/frameLook";
import { showsNoComputers } from "./lib/hostComputers";
import { shownComputers } from "./lib/phoneComputers";
import { unsavedPanels } from "./lib/unsavedPanels";
import SettingsModal, { type SettingsPlace } from "./components/settings/SettingsModal";
import type { HostSettingsGroup } from "./components/settings/HostSettings";
import QuestionModal from "./components/QuestionModal";
import PanelPermissionPrompt from "./components/panels/PanelPermissionPrompt";
import { createPanelDialogs } from "./components/panels/panelDialogs";
import ComputerSetupWizard from "./components/wizard/ComputerSetupWizard";
import PanelArea from "./components/panels/PanelArea";
import { createComputerDialogs } from "./components/computer/computerDialogs";
import { createShownWhileClosing } from "./lib/openings";
import OfflineComputerModal from "./components/computer/OfflineComputerModal";
import Launcher from "./components/launcher/Launcher";
import OpenToNetworkModal from "./components/computer/OpenToNetworkModal";
import AppUpdateModal from "./components/layout/AppUpdateModal";
import { useAppUpdate } from "./hooks/useAppUpdate";
import { useUpdateQueue } from "./hooks/useUpdateQueue";
import ShellControls from "./components/layout/ShellControls";
import { createShellFrame } from "./components/layout/shellFrame";
import { createLibrary } from "./components/library/library";
import FilesModal, { type FilesAt } from "./components/files/FilesModal";
import LibraryModal from "./components/library/LibraryModal";
import styles from "./App.module.css";
import { useAppSettings } from "./hooks/useAppSettings";
import { useComputers } from "./hooks/useComputers";
import { usePanels } from "./hooks/usePanels";
import { usePanelRestarts } from "./hooks/usePanelRestarts";
import { useShellNavigation } from "./hooks/useShellNavigation";
import { handOff, type Handoff } from "./lib/panelHandoffs";
import { useStartUp } from "./hooks/useStartUp";
import { t } from "../../shared/lang";
import { installDevNavigation } from "./lib/devNavigation";

/** what the shell is placed in: the desktop app's window by default */
export interface AppProps {
    /** "phone": what's opened slides in over the launcher as its own page. It
     * may change while the App runs (a foldable opening); what's open carries
     * over. */
    layout?: "desktop" | "phone";
    /** shown instead of the launcher while the host lists no computers.
     * The desktop app always has This Computer; a host without one passes this. */
    noComputers?: Component<{ onAdd: () => void; loadFailed: boolean; onRetryLoad: () => void }>;
    /** whether the host can open a computer's folder in a file manager beside
     * the person. The desktop app can; a host serving a browser elsewhere can't. */
    opensFolders?: boolean;
    /** what "Add Computer" opens, for a host that adds computers some other
     * way than pairing over the network: a modal of its own, shown while
     * `open`. Defaults to the pairing wizard. */
    addComputer?: Component<{ open: boolean; onClose: () => void }>;
    /** a group the host adds to the top of Settings, such as the
     * account it's signed in to */
    hostSettings?: HostSettingsGroup;
    /** "system": the shell follows the system's light and dark and its
     * motion preference, and Settings offers neither (the phone app).
     * Default "settings": the person's choices in Settings. */
    appearance?: "settings" | "system";
    /** true in the phone app: the shell and its panels take touch behavior
     * (PaperUI's mobile mode). Not the layout: a narrow browser window gets
     * the phone layout with a mouse's behavior. Default false. */
    mobileMode?: boolean;
    /** the shell lists only paired computers: the desktop app's phone mock
     * runs no panels of its own. Default false. */
    hidesThisComputer?: boolean;
    /** the launcher shows Paperboard Cloud's Account button: always on
     * app.paperboard.dev, and in the desktop app only with --cloud while Cloud
     * is in development. Default false. */
    cloud?: boolean;
    /** whether the host can rename, re-icon and remove computers. The desktop
     * app can; a browser through Paperboard Cloud can't, for a computer takes
     * those only from its own app. Default true. */
    changesComputers?: boolean;
}

const App: Component<AppProps> = (props) => {
    // mobile mode is the host's to say; set before any frame is told
    setMobileMode(props.mobileMode ?? false);
    createEffect(on(() => props.mobileMode ?? false, setMobileMode, { defer: true }));
    const appUpdate = useAppUpdate();
    const updateQueue = useUpdateQueue();
    const computerState = useComputers();
    const { computers, refreshComputers, computersLoadFailed, computersLoaded } = computerState;
    const listedComputers = () => shownComputers(computers(), props.hidesThisComputer ?? false);
    const panelState = usePanels(() => listedComputers().map((computer) => computer.id), computersLoaded);
    const { panelsByComputer, openedPanels, panelName, refreshPanelsForComputer } = panelState;
    const [isSetupOpen, setIsSetupOpen] = createSignal<boolean>(false);
    // the network dialog, and what waits for its answer
    const [askingToOpen, setAskingToOpen] = createSignal(false);
    let openAnswer: ((allowed: boolean) => void) | undefined;
    const answerOpen = (allowed: boolean) => {
        setAskingToOpen(false);
        openAnswer?.(allowed);
        openAnswer = undefined;
    };
    // other computers reach this one from its first pairing on, so the person is asked before
    const mayOpenToNetwork = async (): Promise<boolean> => {
        try {
            if (await computersApi.isOpen()) return true;
        } catch (err) {
            showError(t("app.addComputerFailed"), err);
            return false;
        }
        openAnswer?.(false);
        setAskingToOpen(true);
        return new Promise((resolve) => { openAnswer = resolve; });
    };
    const addComputer = async () => {
        // a host adds computers its own way
        if (props.addComputer || (await mayOpenToNetwork())) setIsSetupOpen(true);
    };
    // the wizard stays through the fade and starts over on the next open
    const setupShown = createShownWhileClosing(isSetupOpen);
    const settings = useAppSettings(() => props.appearance === "system");
    const { appSettings, graphics, handleAppSettingsChange, loadError, retryLoadAppSettings } = settings;
    const nav = useShellNavigation({ panels: panelState, layout: () => props.layout ?? "desktop" });
    const { mobile } = nav;
    const theme = () => (props.appearance === "system" ? "system" : appSettings().darkMode);
    // panels look like the shell; set before any frame is told
    createRenderEffect(on(() => ({ theme: theme(), reducedMotion: settings.reducedMotion(), blurOff: settings.blurOff() }), setFrameLook));
    const noComputers = () => showsNoComputers(Boolean(props.noComputers), computersLoaded(), listedComputers().length);

    // The status strip steps aside while the phone layout's page covers the
    // screen (that page draws its own bar, and sits in the panel area's own
    // stacking layer, under the strip): from its opening until the page
    // reports it has slid away or the panel area goes.
    const [pageSliding, setPageSliding] = createSignal(false);
    createEffect(on(nav.open, (open) => { if (open) setPageSliding(true); }));
    // the wide layout's page never slides, so it never reports a close
    createEffect(on(mobile, (phone) => { if (!phone) setPageSliding(false); }));
    const pageCovers = () => mobile() && (nav.open() || pageSliding());
    useStartUp({ computers: computerState, settings });

    // a quit asks this window's pages with unsaved work first (main's quitGate.ts)
    if (!isBrowserShell()) {
        const holdsUnsaved = createMemo(() => unsavedPanels().size > 0);
        createEffect(on(holdsUnsaved, (unsaved) => {
            quitApi.setUnsaved(unsaved).catch((err) =>
                showError(t("app.quitWontAsk"), err));
        }));
        onCleanup(quitApi.onAsk(async ({ askId }) => {
            const quit = await nav.mayClosePanels([...unsavedPanels()]);
            await quitApi.answer(askId, quit).catch((err) =>
                showError(t("app.quitFailed"), err));
        }));
    }

    const restarts = usePanelRestarts({
        updateQueue,
        setReloadTokens: panelState.setReloadTokens,
        showPanel: nav.show,
        mayClosePanels: nav.mayClosePanels,
        refreshPanelsForComputer,
    });

    // a panel that isn't there to show anymore: its frame closes, and the window goes back to the launcher
    const letGo = (key: string) => batch(() => {
        panelState.closePanel(key);
        restarts.setRestartState(key, null);
    });
    // removed or disabled in another window or on another computer; one that is updating or restarting comes back
    const gone = createMemo(() => openedPanels().filter((key) => {
        const [compId, panelId] = key.split("::") as [string, string];
        const panels = panelsByComputer()[compId];
        const restart = restarts.restartStates()[key];
        if (!panels || (restart && restart.kind !== "failed")) return false;
        return panels.find((panel) => panel.id === panelId)?.disabled ?? !panels.some((panel) => panel.id === panelId);
    }), [], { equals: (before, after) => before.join("\n") === after.join("\n") });
    createEffect(on(gone, (keys) => {
        for (const key of keys) {
            const [compId, panelId] = key.split("::") as [string, string];
            const disabled = panelsByComputer()[compId]?.some((panel) => panel.id === panelId);
            if (nav.open() && nav.panelKey() === key) showToast({ title: disabled ? t("app.panelDisabled", { name: panelName(compId, panelId) }) : t("app.panelRemoved", { name: panelName(compId, panelId) }) });
            letGo(key);
        }
    }));

    const openComputerId = () => (nav.open() ? nav.panel()?.computerId : undefined) ?? mainComputer()?.id ?? "local";
    const openPanelId = () => (nav.open() ? nav.panel()?.panelId : undefined);
    // in the browser there's no file manager to open a folder in: a window shows it
    const [filesAt, setFilesAt] = createSignal<FilesAt | null>(null);
    const showFiles = () => {
        const computerId = openComputerId();
        setFilesAt({
            computerId,
            computerName: computers().find((c) => c.id === computerId)?.name ?? t("common.thisComputer"),
            panelId: openPanelId(),
            panels: (panelsByComputer()[computerId] ?? []).map(({ id, name }) => ({ id, name })),
        });
    };

    // the computer asked about when what was opened is on one that's off, and what it was
    const [offline, setOffline] = createSignal<{ computer: ComputerInfo; panelId: string } | null>(null);
    // what a widget handed the panel waits for that one frame, opened now or after a question
    const openPanel = (compId: string, panelId: string, handoff?: Handoff) => {
        if (handoff) handOff(`${compId}::${panelId}`, handoff);
        const computer = computers().find((c) => c.id === compId);
        if (computer && !computer.isLocal && !computer.status.connected) setOffline({ computer: { ...computer, status: { ...computer.status } }, panelId });
        else openReached(compId, panelId);
    };
    const openReached = (compId: string, panelId: string) => {
        if (panelsByComputer()[compId]?.find((panel) => panel.id === panelId)?.disabled) panelDialogs.openEnable(compId, panelId);
        else nav.show(compId, panelId);
    };
    // a computer a dialog found answering again
    const reconnected = async (compId: string) => {
        await refreshComputers();
        await refreshPanelsForComputer(compId);
    };
    // a failed forget rejects with why; the dialog stays open
    const forgetComputer = async (compId: string) => {
        const computer = computers().find(({ id }) => id === compId);
        if (!computer) throw new Error(t("app.unknownComputer"));
        const { name } = computer;
        const { untold, unheard } = await computersApi.remove(compId);
        if (untold !== null) showToast({ title: t("app.forgetUntoldTitle", { name }), message: t("app.forgetUntoldMessage", { reason: untold }), variant: "warning", duration: 30_000 });
        if (unheard.length > 0) {
            showToast({ title: t("app.forgetUnheardTitle", { count: unheard.length }), message: t("app.forgetUnheardMessage", { name, computers: unheard.join(", ") }), variant: "warning", duration: 30_000 });
        }
        await refreshComputers();
    };

    const panelDialogs = createPanelDialogs({
        computers: listedComputers,
        panelsByComputer,
        restartPanel: restarts.restartPanel,
        mayClosePanels: nav.mayClosePanels,
        openPanel,
        onGone: (compId, panelId) => letGo(`${compId}::${panelId}`),
        refreshPanels: refreshPanelsForComputer,
    });

    // a language change reloads the window into Settings again (languageChange.ts)
    const reopened = takeSettingsAfterReload();
    const [settingsOpen, setSettingsOpen] = createSignal(reopened !== null);
    const [settingsPlace, setSettingsPlace] = createSignal<SettingsPlace>(reopened ?? { section: "general" });
    const changeLanguage = async (language: Language) => {
        // the reload closes every page: one with unsaved work is asked first
        if (!(await nav.mayClosePanels(openedPanels()))) return;
        await handleAppSettingsChange({ ...appSettings(), language });
        // main has followed the saved settings, unless saving them failed (said as a toast)
        let shown: Language;
        try {
            shown = await shellApi.getLanguage();
        } catch (err) {
            showError(t("languageFailed.title"), err);
            return;
        }
        if (shown !== currentLanguage()) reloadShowingSettings(settingsPlace());
    };

    const computerDialogs = createComputerDialogs({
        computers,
        mayLeaveComputer: (compId) => nav.mayClosePanels(openedPanels().filter((key) => key.startsWith(`${compId}::`))),
        forgetComputer,
    });

    const frame = createShellFrame();
    // what isn't said of one computer is this one's, or the first there is
    const mainComputer = () => listedComputers().find((computer) => computer.isLocal) ?? listedComputers().find((computer) => computer.status.connected) ?? listedComputers()[0];
    const library = createLibrary({
        computers: listedComputers,
        panelsByComputer,
        installTo: () => mainComputer()?.id ?? "local",
        refreshPanels: refreshPanelsForComputer,
    });
    const [libraryOpen, setLibraryOpen] = createSignal(false);
    // the panel whose page the Panel Library opens on, when a panel's link asked for one
    const [libraryPanel, setLibraryPanel] = createSignal<string>();
    const openLibrary = (panelId?: string) => batch(() => { setLibraryPanel(panelId); setLibraryOpen(true); });

    // Home's widgets up over the launcher, or peeking from below it
    const [homeRaised, setHomeRaised] = createSignal(false);

    if (import.meta.env.DEV) installDevNavigation({
        openPanel: (panelId, computerId = "local") => openPanel(computerId, panelId),
        home: (options) => batch(() => {
            setSettingsOpen(false);
            setLibraryOpen(false);
            setFilesAt(null);
            nav.home();
            setHomeRaised(options?.raised ?? false);
        }),
        openSettings: (section = "general", computerId) => batch(() => {
            setSettingsPlace({ section, computerId });
            setSettingsOpen(true);
        }),
        openLibrary,
        state: () => ({
            ready: computersLoaded() && panelsByComputer()[mainComputer()?.id ?? "local"] !== undefined,
            panel: nav.open() ? nav.panelKey() : null,
            settings: settingsOpen(),
            library: libraryOpen(),
            homeRaised: homeRaised(),
        }),
    });

    return (
        <PaperProvider
            theme={theme()}
            styleBody
            unselectable
        >
            <PaperFlex
                direction="column"
                class={styles.window}
                overflow="hidden"
            >
                {/* a device's status bar sits on one solid strip with a rule along it,
                    whatever is below */}
                <Show when={!pageCovers()}>
                    <div class={styles.statusTop} aria-hidden="true" />
                    <div class={styles.statusLeft} aria-hidden="true" />
                    <div class={styles.statusRight} aria-hidden="true" />
                </Show>
                <PaperFlex
                    direction="row"
                    flex={1}
                    overflow="hidden"
                    class={styles.main}
                >
                    <Show
                        when={!noComputers()}
                        fallback={
                            // nothing until the computers are known, so a host with some never flashes the empty state
                            <Show when={computersLoaded() || computersLoadFailed()}>
                                <Dynamic
                                    component={props.noComputers}
                                    onAdd={() => void addComputer()}
                                    loadFailed={computersLoadFailed()}
                                    onRetryLoad={() => void refreshComputers()}
                                />
                            </Show>
                        }
                    >
                    <Launcher
                        mobile={mobile()}
                        cloud={props.cloud ?? false}
                        away={nav.open()}
                        raised={homeRaised()}
                        onRaisedChange={setHomeRaised}
                        computers={listedComputers()}
                        computersLoaded={computersLoaded()}
                        computersLoadFailed={computersLoadFailed()}
                        onRetryComputers={() => void refreshComputers()}
                        panelsByComputer={panelsByComputer()}
                        invalidPanelsByComputer={panelState.invalidPanelsByComputer()}
                        missingPanelsByComputer={panelState.missingPanelsByComputer()}
                        panelName={panelName}
                        panelsLoadError={panelState.panelsLoadError()}
                        onRefreshPanels={(compId) => void refreshPanelsForComputer(compId)}
                        updatingPanels={restarts.updatingPanels()}
                        onOpenPanel={openPanel}
                        onPanelContextMenu={panelDialogs.openPanelMenu}
                        onOpenLibrary={() => openLibrary()}
                        onOpenSettings={() => setSettingsOpen(true)}
                        onOpenComputer={(computerId) => batch(() => {
                            setSettingsPlace({ section: "computers", computerId });
                            setSettingsOpen(true);
                        })}
                        reloadTokens={panelState.reloadTokens()}
                    />

                    <div
                        ref={frame.followControls}
                        class={styles.controls}
                        classList={{ [styles.wide]: !mobile() }}
                        style={{ right: `calc(${getVarCss("uigap-threefourths")} + ${frame.right()}px)` }}
                    >
                        <ShellControls
                            updateState={appUpdate.state()}
                            onOpenUpdate={() => appUpdate.setOpen(true)}
                            updateQueue={updateQueue.state()}
                            onReleaseUpdate={updateQueue.release}
                            getComputerId={openComputerId}
                            getPanelId={openPanelId}
                            opensFolders={isBrowserShell() || (!mobile() && (props.opensFolders ?? true))}
                            onShowFiles={isBrowserShell() ? showFiles : undefined}
                        />
                    </div>

                    <PanelArea
                        computers={computerState}
                        panels={panelState}
                        navigation={nav}
                        restarts={restarts}
                        onReconnected={(compId) => void reconnected(compId)}
                        onPageClosed={() => setPageSliding(false)}
                        frame={frame}
                        onOpenLibrary={openLibrary}
                    />
                    </Show>
                </PaperFlex>
            </PaperFlex>

            {/* browser mode: the browser asks itself */}
            <Show when={!isBrowserShell()}>
                <PanelPermissionPrompt
                    panelName={panelName}
                />
                <QuestionModal />
            </Show>
            <AppUpdateModal state={appUpdate.state()} open={appUpdate.open()} onClose={() => appUpdate.setOpen(false)} />

            <OfflineComputerModal
                open={offline() !== null}
                computer={offline()?.computer}
                onClose={() => setOffline(null)}
                onForget={props.changesComputers === false ? undefined : () => {
                    const asked = offline();
                    if (!asked) return;
                    setOffline(null);
                    void computerDialogs.openForget(asked.computer.id);
                }}
                onReconnectSuccess={() => {
                    const asked = offline();
                    if (!asked) return;
                    setOffline(null);
                    // something else opened while its panels were read stays
                    void reconnected(asked.computer.id).then(() => {
                        if (!nav.open()) openReached(asked.computer.id, asked.panelId);
                    });
                }}
            />

            <OpenToNetworkModal open={askingToOpen()} onClose={() => answerOpen(false)} onAllow={() => answerOpen(true)} />

            <Show
                when={props.addComputer}
                fallback={
                    <PaperModal
                        open={isSetupOpen()}
                        aria-label={t("app.connectComputer")}
                        onClose={() => setIsSetupOpen(false)}
                        noHeader
                        noPadding
                        size="large"
                    >
                        <Show when={setupShown()} keyed>
                            <ComputerSetupWizard onClose={() => setIsSetupOpen(false)} />
                        </Show>
                    </PaperModal>
                }
            >
                <Dynamic component={props.addComputer} open={isSetupOpen()} onClose={() => setIsSetupOpen(false)} />
            </Show>

            <FilesModal at={filesAt()} onClose={() => setFilesAt(null)} />
            <LibraryModal library={library} open={libraryOpen()} panelId={libraryPanel()} onClose={() => setLibraryOpen(false)} onOpenPanel={openPanel} />
            <SettingsModal
                open={settingsOpen()}
                onClose={() => setSettingsOpen(false)}
                place={settingsPlace()}
                onPlace={setSettingsPlace}
                app={{
                    get compact() { return mobile(); },
                    get settings() { return appSettings(); },
                    onChange: handleAppSettingsChange,
                    onLanguage: (language) => void changeLanguage(language),
                    get host() { return props.hostSettings; },
                    get appearance() { return props.appearance; },
                    get loadError() { return loadError(); },
                    get gpu() { return graphics().gpu; },
                    onRetryLoad: retryLoadAppSettings,
                }}
                compact={mobile()}
                computers={listedComputers()}
                panelName={mobile() ? undefined : (panelId) => Object.values(panelsByComputer()).flat().find((p) => p.id === panelId)?.name || panelId}
                endpointsComputer={mainComputer()?.id ?? "local"}
                endpointsPanel={(panelId) => panelsByComputer()[mainComputer()?.id ?? "local"]?.find((panel) => panel.id === panelId)}
                onAddComputer={() => void addComputer()}
                changesComputers={props.changesComputers !== false}
                onRemoveComputer={(id) => void computerDialogs.openForget(id)}
                onRenameComputer={computerDialogs.openRename}
                onShowCode={props.addComputer || props.hidesThisComputer ? undefined : mayOpenToNetwork}
            />
            <panelDialogs.Dialogs />
            <computerDialogs.Dialogs />
        </PaperProvider>
    );
};

export default App;
