// PaperUI's base styles, then the shell's own, before any module with a CSS
// module of its own: the shell's CSS modules override PaperUI's base rules at
// equal specificity, so they must come later in the cascade. Here, every
// entry that imports App gets that order.
import "@mileniumhq/paperui/style.css";
import "./shell.css";

import { type Component, createEffect, createMemo, createRenderEffect, createSignal, on, onCleanup, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { getVarCss, PaperProvider, PaperFlex, PaperModal, showError } from "@mileniumhq/paperui";
import { computersApi, isBrowserShell, quitApi } from "./lib/shell";
import { setFrameLook, setMobileMode } from "./lib/frameLook";
import { showsNoComputers } from "./lib/hostComputers";
import { unsavedPanels } from "./lib/unsavedPanels";
import SettingsModal, { type SettingsPlace } from "./components/settings/SettingsModal";
import type { HostSettingsGroup } from "./components/settings/GeneralSettings";
import QuestionModal from "./components/QuestionModal";
import PanelPermissionPrompt from "./components/panels/PanelPermissionPrompt";
import type { UninstallTarget } from "./components/panels/UninstallPanelModal";
import { createPanelDialogs } from "./components/panels/panelDialogs";
import ComputerSetupWizard from "./components/wizard/ComputerSetupWizard";
import ComputerArea from "./components/computer/ComputerArea";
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
import LibraryModal from "./components/library/LibraryModal";
import styles from "./App.module.css";
import { useAppSettings } from "./hooks/useAppSettings";
import { useComputers } from "./hooks/useComputers";
import { useComputerSelection } from "./hooks/useComputerSelection";
import { usePanels } from "./hooks/usePanels";
import { usePanelRestarts } from "./hooks/usePanelRestarts";
import { useShellNavigation } from "./hooks/useShellNavigation";
import { useStartUp } from "./hooks/useStartUp";

/** what the shell is placed in: the desktop app's window by default */
export interface AppProps {
    /** "phone": the rail and panel list fill the screen, and what's opened
     * from them slides in over them as its own page. It may change while the
     * App runs (a foldable opening); what's open carries over. */
    layout?: "desktop" | "phone";
    /** shown instead of the rail and Home while the host lists no computers.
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
}

const App: Component<AppProps> = (props) => {
    // mobile mode is the host's to say; set before any frame is told
    setMobileMode(props.mobileMode ?? false);
    createEffect(on(() => props.mobileMode ?? false, setMobileMode, { defer: true }));
    const appUpdate = useAppUpdate();
    const updateQueue = useUpdateQueue();
    const computerState = useComputers();
    const { computers, activeComputerId, offlineTarget, setOfflineTarget, refreshComputers, computersLoadFailed, computersLoaded } = computerState;
    const panelState = usePanels();
    const { panelsByComputer, openedPanels, setOpenedPanels, getSelectedTab, setComputerTab, refreshPanelsForComputer } = panelState;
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
            showError("Couldn't add a computer", err);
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
    const panelName = (compId: string, panelId: string) =>
        panelsByComputer()[compId]?.find((p) => p.id === panelId)?.name || panelId;
    const settings = useAppSettings(() => props.appearance === "system");
    const { appSettings, graphics, handleAppSettingsChange, loadError, retryLoadAppSettings } = settings;
    const selection = useComputerSelection({
        computers: computerState,
        panels: panelState,
        appSettings,
        onAppSettingsChange: handleAppSettingsChange,
    });
    const nav = useShellNavigation({ computers: computerState, panels: panelState, selection, panelName, layout: () => props.layout ?? "desktop", hidesThisComputer: () => props.hidesThisComputer ?? false });
    const { mobile, listedComputers } = nav;
    const theme = () => (props.appearance === "system" ? "system" : appSettings().darkMode);
    // panels look like the shell; set before any frame is told
    createRenderEffect(on(() => ({ theme: theme(), reducedMotion: settings.reducedMotion(), blurOff: settings.blurOff() }), setFrameLook));
    const noComputers = () => showsNoComputers(Boolean(props.noComputers), computersLoaded(), listedComputers().length);
    // the last computer forgotten: Home is what's left
    createEffect(on(noComputers, (none) => { if (none && nav.railMode() === "computer") nav.selectRail("__home"); }, { defer: true }));

    // The status strip steps aside while the phone layout's computer page
    // covers the screen (that page draws its own bar, and sits in the computer
    // area's own stacking layer, under the strip): from its opening until the
    // page reports it has slid away or the computer area goes.
    const [pageSliding, setPageSliding] = createSignal(false);
    createEffect(on(nav.mobilePageOpen, (open) => { if (open) setPageSliding(true); }));
    // the wide layout's page never slides, so it never reports a close
    createEffect(on(mobile, (phone) => { if (!phone) setPageSliding(false); }));
    const pageCovers = () => mobile() && (nav.mobilePageOpen() || pageSliding());
    useStartUp({ computers: computerState, panels: panelState, settings, navigation: nav });

    // a quit asks this window's pages with unsaved work first (main's quitGate.ts)
    if (!isBrowserShell()) {
        const holdsUnsaved = createMemo(() => unsavedPanels().size > 0);
        createEffect(on(holdsUnsaved, (unsaved) => {
            quitApi.setUnsaved(unsaved).catch((err) =>
                showError("Quitting won't ask about unsaved changes", err));
        }));
        onCleanup(quitApi.onAsk(async ({ askId }) => {
            const quit = await nav.mayClosePanels([...unsavedPanels()]);
            await quitApi.answer(askId, quit).catch((err) =>
                showError("Paperboard couldn't quit", err));
        }));
    }

    const restarts = usePanelRestarts({
        updateQueue,
        setReloadTokens: panelState.setReloadTokens,
        setComputerTab,
        mayClosePanels: nav.mayClosePanels,
        refreshPanelsForComputer,
    });

    const panelDialogs = createPanelDialogs({
        restartPanel: restarts.restartPanel,
        mayClosePanel: (key) => nav.mayClosePanels([key]),
        // the panel is gone: its frame closes, and its tab with it
        onUninstalled: async (target: UninstallTarget) => {
            const key = `${target.compId}::${target.panel.id}`;
            setOpenedPanels((prev) => prev.filter((k) => k !== key));
            restarts.setRestartState(key, null);
            if (getSelectedTab(target.compId) === target.panel.id) {
                setComputerTab(target.compId, "landing");
                if (nav.railMode() === "computer") nav.selectRail("__home");
                // the phone layout's landing is the panel list underneath
                nav.setMobilePageOpen(false);
            }
            await refreshPanelsForComputer(target.compId);
        },
    });

    const [settingsOpen, setSettingsOpen] = createSignal(false);
    const [settingsPlace, setSettingsPlace] = createSignal<SettingsPlace>({ section: "general" });
    const openSettings = (place: SettingsPlace) => {
        setSettingsPlace(place);
        setSettingsOpen(true);
    };

    const computerDialogs = createComputerDialogs({
        computers,
        mayLeaveComputer: (compId) => nav.mayClosePanels(openedPanels().filter((key) => key.startsWith(`${compId}::`))),
        openComputerInfo: (compId) => openSettings({ section: "computers", computerId: compId }),
        forgetComputer: selection.forgetComputer,
    });

    const frame = createShellFrame();
    const library = createLibrary({
        computerIds: () => listedComputers().map((computer) => computer.id),
        panelsByComputer,
        installTo: activeComputerId,
        refreshPanels: refreshPanelsForComputer,
    });
    const [libraryOpen, setLibraryOpen] = createSignal(false);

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
                    whatever is below: the rail, a list or Home */}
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
                        away={mobile() ? nav.mobilePageOpen() : nav.railMode() !== "home"}
                        computers={listedComputers()}
                        computersLoaded={computersLoaded()}
                        computersLoadFailed={computersLoadFailed()}
                        onRetryComputers={() => void refreshComputers()}
                        panelsByComputer={panelsByComputer()}
                        invalidPanelsByComputer={panelState.invalidPanelsByComputer()}
                        panelsLoadError={panelState.panelsLoadError()}
                        onRefreshPanels={(compId) => void refreshPanelsForComputer(compId)}
                        updatingPanels={restarts.updatingPanels()}
                        onOpenPanel={nav.openComputerTab}
                        onPanelContextMenu={panelDialogs.openPanelMenu}
                        onOpenLibrary={() => setLibraryOpen(true)}
                        onOpenSettings={() => setSettingsOpen(true)}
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
                            getComputerId={activeComputerId}
                            getTab={() => (nav.railMode() === "computer" ? getSelectedTab(activeComputerId()) : undefined)}
                            opensFolders={!mobile() && (props.opensFolders ?? true)}
                        />
                    </div>

                    <ComputerArea
                        computers={computerState}
                        panels={panelState}
                        selection={selection}
                        navigation={nav}
                        restarts={restarts}
                        computerDialogs={computerDialogs}
                        panelName={panelName}
                        onPageClosed={() => setPageSliding(false)}
                        frame={frame}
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
                open={!!offlineTarget()}
                computer={offlineTarget() ?? undefined}
                onClose={() => setOfflineTarget(null)}
                onForget={() => {
                    const comp = offlineTarget();
                    if (!comp) return;
                    setOfflineTarget(null);
                    void computerDialogs.openForget(comp.id);
                }}
                onReconnectSuccess={() => {
                    const comp = offlineTarget();
                    if (!comp) return;
                    setOfflineTarget(null);
                    void selection.reconnected(comp.id);
                }}
            />

            <OpenToNetworkModal open={askingToOpen()} onClose={() => answerOpen(false)} onAllow={() => answerOpen(true)} />

            <Show
                when={props.addComputer}
                fallback={
                    <PaperModal
                        open={isSetupOpen()}
                        aria-label="Connect a computer"
                        onClose={() => setIsSetupOpen(false)}
                        noHeader
                        noPadding
                        size="large"
                    >
                        <Show when={setupShown()} keyed>
                            <ComputerSetupWizard
                                onClose={() => setIsSetupOpen(false)}
                                onComplete={nav.openAddedComputer}
                            />
                        </Show>
                    </PaperModal>
                }
            >
                <Dynamic component={props.addComputer} open={isSetupOpen()} onClose={() => setIsSetupOpen(false)} />
            </Show>

            <LibraryModal library={library} open={libraryOpen()} onClose={() => setLibraryOpen(false)} onOpenPanel={nav.openComputerTab} />
            <SettingsModal
                open={settingsOpen()}
                onClose={() => setSettingsOpen(false)}
                place={settingsPlace()}
                onPlace={setSettingsPlace}
                general={{
                    get compact() { return mobile(); },
                    get settings() { return appSettings(); },
                    onChange: handleAppSettingsChange,
                    get host() { return props.hostSettings; },
                    get appearance() { return props.appearance; },
                    get computers() { return listedComputers(); },
                    get loadError() { return loadError(); },
                    get gpu() { return graphics().gpu; },
                    onRetryLoad: retryLoadAppSettings,
                }}
                compact={mobile()}
                computers={listedComputers()}
                panelName={mobile() ? undefined : (panelId) => Object.values(panelsByComputer()).flat().find((p) => p.id === panelId)?.name || panelId}
                onAddComputer={() => void addComputer()}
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
