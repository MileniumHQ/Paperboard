import GameOptions from "./components/GameOptions";
import { createEffect, createMemo, createSignal, on, onCleanup, untrack, ErrorBoundary, For, Index, Show, type Accessor } from "solid-js";
import { tabIds } from "./lib/tabIds";
import {
    PaperComputerAway, PaperComputerAwayPage, computerAway,
    PaperPanel, PaperPresence, PaperButton, PaperIcon, PaperLoader, PaperFlex, PaperText, PaperError,
    PaperSlidePage, PaperPlaceScope, createHostBars, createPlace, getVar,
    PaperList,
    PaperListItem,
    PaperListLabel,
    PaperInterfaceGroup,
    PaperInterfaceItem,
    sameData,
    createPaperCompact,
} from "@mileniumhq/paperui";
import { createServerPage, ServerContext } from "./lib/server";
import { createServers, PANEL_NAME, refOf, sameRef, type PlacedServer, type ServerRef } from "./lib/servers";
import ServersHome from "./components/ServersHome";
import RecoveryNotice from "./components/RecoveryNotice";
import { gameFor } from "./games";
import { errorMessage } from "./lib/failure";
import { t } from "./lang";
import { gameUIFor } from "./games/ui";
import Files from "./components/Files";
import Backups from "./components/Backups";
import Automation from "./components/Automation";
import Logs from "./components/Logs";
import type { PaperFileReveal } from "@mileniumhq/paperui";
import "@mileniumhq/paperui/style.css";
import "@mileniumhq/paperui/panel.css";

// the menu entry that leaves the server for the home screen
const HOME_ENTRY = "home";

/** how long PaperUI's pages take to slide, which a page waits out before the next step */
function slideMs(): number {
    const duration = getVar("mid-transition");
    const value = parseFloat(duration);
    if (!Number.isFinite(value)) throw new Error(`The page transition is not a duration: "${duration}"`);
    return duration.endsWith("ms") ? value : value * 1000;
}

/** the server the address names: a page opened, or reloaded, on a server shows it */
const serverInAddress = (): ServerRef | null => {
    const { searchParams } = new URL(window.location.href);
    const server = searchParams.get("server");
    return server ? { server, computer: searchParams.get("on") } : null;
};

export default function App() {
    const servers = createServers();
    // the page failed and stands empty: it says why, and All servers goes back to the list
    const [failed, setFailed] = createSignal<{ title: string; error: unknown } | null>(null);
    // The open server is this page's state, not its address: switching is a
    // change here, and the server's page is made again for the new server
    // (see serverPage). The address follows, so a reload opens the same one.
    const [selected, setSelected] = createSignal<ServerRef | null>(serverInAddress(), { equals: sameRef });
    createEffect(
        on(selected, (open) => {
            const url = new URL(window.location.href);
            for (const [name, value] of [["server", open?.server], ["on", open?.computer]] as const) {
                if (value) url.searchParams.set(name, value);
                else url.searchParams.delete(name);
            }
            if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url.href);
        }),
    );
    const fail = (title: string, err: unknown) => {
        console.error(`[App] ${title}:`, err);
        setFailed({ title, error: err });
    };

    // A tab holding work that leaving would lose (the Files editor's unsaved
    // edits) asks the person before it goes: every way out of the open tab
    // the panel controls waits for its answer, and staying keeps the tab.
    let leaveGuard: (() => Promise<boolean>) | null = null;
    const guardLeaving = (guard: () => Promise<boolean>) => {
        leaveGuard = guard;
        onCleanup(() => { if (leaveGuard === guard) leaveGuard = null; });
    };
    const leaveTab = (go: () => void) => {
        if (!leaveGuard) return go();
        leaveGuard().then((leave) => { if (leave) go(); }, (err) => fail(t("app.leaveTabFailed"), err));
    };

    // On a phone the server is a page that slides in over the list, and
    // going back slides it out over the list underneath before its server
    // lets go. A wide layout shows the server in place of the list.
    const compact = createPaperCompact();
    const [shown, setShown] = createSignal<ServerRef | null>(selected(), { equals: sameRef });
    const [pageOpen, setPageOpen] = createSignal(selected() !== null);
    const shownName = () => servers.find(shown())?.name ?? "";
    const openServerPage = (ref: ServerRef) => {
        setSelected(ref);
        setShown(ref);
        setPageOpen(true);
    };
    const leaveServer = () =>
        leaveTab(() => {
            setSelected(null);
            // narrowed later, it isn't open there either
            setShown(null);
            setPageOpen(false);
        });
    // a phone leaves with the page's own back button, and the app's bar has one
    const hostBars = createHostBars();
    const leave = () => (compact() || hostBars() ? undefined : { label: t("app.allServers"), onClick: leaveServer });
    const closeServerPage = () => {
        setPageOpen(false);
        const closed = shown();
        setTimeout(() => {
            if (pageOpen() || shown() !== closed) return;
            setShown(null);
            setSelected(null);
        }, slide());
    };
    // a page that can't tell how long it slides says so, instead of a tap doing nothing
    const slide = () => {
        try {
            return slideMs();
        } catch (err) {
            fail(t("app.slideFailed"), err);
            throw err;
        }
    };
    const backToServers = () => {
        setFailed(null);
        setSelected(null);
        setShown(null);
        setPageOpen(false);
    };
    // the list's server, whichever way the layout shows it
    const serverOpen = () => (compact() ? pageOpen() : selected() !== null);
    createPlace({
        open: serverOpen,
        // one that is gone, or whose computer is away, has no name here
        title: () => servers.find(compact() ? shown() : selected())?.name ?? t("app.serverTitle"),
        onBack: () => {
            if (failed()) backToServers();
            else if (compact()) leaveTab(closeServerPage);
            else leaveServer();
        },
    });
    // the open server's computer: the one its address names, or else whichever has it
    const selectedComputer = () => {
        const open = selected();
        if (open === null) return undefined;
        const id = open.computer ?? servers.find(open)?.computer;
        return id === undefined ? undefined : servers.computer(id);
    };
    // a server that isn't there: it was removed, or its computer was. One
    // whose computer hasn't answered yet, or can't, isn't said to be gone.
    const gone = createMemo(() => {
        const open = selected();
        if (open === null || servers.find(open) || !servers.loaded() || !servers.paired()) return null;
        const asked = open.computer === null ? servers.computers() : [selectedComputer()].filter((computer) => computer !== undefined);
        if (asked.some((computer) => computer.status !== "connected")) return null;
        return asked[0]?.state?.serversError ?? (asked.length > 0 ? t("app.serverRemoved") : t("app.computerUnpaired"));
    });
    createEffect(on(gone, (why) => { if (why !== null) fail(t("app.openFailed"), new Error(why)); }));

    // The open server's page: made for one server, with its own state, tabs
    // and dialogs, and dropped with everything it owns when another opens.
    const serverPage = (opened: PlacedServer) => {
        const ref = refOf(opened);
        // App leaves a removed server before its summary goes
        const summary = createMemo<PlacedServer>((prev) => servers.find(ref) ?? prev, opened);
        const server = createServerPage(summary);
        // a server left before it loaded says nothing over the next one's page
        let gone = false;
        onCleanup(() => (gone = true));
        const reachable = createMemo(() => servers.computer(opened.computer)?.status === "connected");
        createEffect(
            on(reachable, (now) => {
                if (!now || server.loaded()) return;
                server.refresh().then(
                    () => server.loadServerConfig(),
                    // its computer going away meanwhile says so itself, and this is tried again once it's back
                    (err) => { if (!gone && untrack(reachable)) fail(t("app.loadFailed"), err); },
                );
            }),
        );
        const away = createMemo(() => {
            const computer = servers.computer(opened.computer);
            return computerAway(computer, PANEL_NAME);
        }, null, { equals: sameData });
        return (
            <ServerContext.Provider value={server}>
                <PaperPlaceScope open={serverOpen()}>
                <Show when={server.loaded()} fallback={<Show when={away()} fallback={loading()}>{(why) => <PaperComputerAwayPage why={why()} leave={leave()} />}</Show>}>
                    <PaperComputerAway why={away()} leave={leave()}>{untrack(() => serverView(server, summary))}</PaperComputerAway>
                </Show>
                </PaperPlaceScope>
            </ServerContext.Provider>
        );
    };

    const serverView = (server: ReturnType<typeof createServerPage>, summary: Accessor<PlacedServer>) => {
        const [activeTab, setActiveTab] = createSignal("overview");
        // a wizard on screen stays until its Finish Setup, even when an
        // install marks the server set up underneath it
        const [configured, setConfigured] = createSignal(summary().configured);
        createEffect(on(() => summary().configured, (now) => setConfigured((shown) => (shown === false ? false : now)), { defer: true }));
        // Finish Setup fades the server's page in; opening a set-up server shows it at once
        const [setUpHere, setSetUpHere] = createSignal(false);
        // set when a plugin's Configure button asks the Files tab to open its settings
        const [filesReveal, setFilesReveal] = createSignal<PaperFileReveal | null>(null);
        const game = gameFor(summary().game);
        const features = createMemo(() => game.describe({ software: server.serverSoftware(), version: server.serverVersion(), settings: server.gameSettings() }));
        const shownTabs = tabIds(() => features().tabs);
        const hasTab = (tab: string) => features().tabs.some((entry) => entry.id === tab);
        const openTab = (tab: string) => {
            if (tab !== activeTab()) leaveTab(() => setActiveTab(tab));
        };
        const gameUI = gameUIFor(game.id).create({
            active: activeTab,
            hasTab,
            openTab,
            revealFiles: (reveal: PaperFileReveal) => { setActiveTab("files"); setFilesReveal({ ...reveal }); },
        });
        const renderTab = (tab: string, owner: "shared" | "game") => {
            if (owner === "game") return gameUI.tab(tab);
            switch (tab) {
                case "files": return <Files reveal={filesReveal()} guardLeaving={guardLeaving} />;
                case "logs": return <Logs />;
                case "backups": return <Backups active={activeTab() === tab} whileRunning={features().backupWhileRunning} />;
                case "automation": return <Automation />;
                default: {
                    // any other shared tab lists the game's options placed on it
                    if (!features().options.some((option) => (option.tab ?? "options") === tab)) throw new Error(`Shared tab has no renderer: ${tab}`);
                    return <GameOptions tab={features().tabs.find((entry) => entry.id === tab)!} fields={features().options} whileRunning={features().optionsWhileRunning} />;
                }
            }
        };
        // a version without the open tab falls back to the overview
        createEffect(
            on([features, activeTab], ([, tab]) => {
                if (!hasTab(tab)) setActiveTab("overview");
            }),
        );

        return (
            <Show
                when={configured()}
                fallback={
                    // the wizard has no menu, so a wide layout with no bar over it keeps a way back to the servers
                    <PaperFlex direction="column" fullWidth fullHeight>
                        <Show when={!compact() && !hostBars()}>
                            <PaperFlex direction="row" align="center" gap="half" padding="half">
                                <PaperButton icon variant="text" title={t("app.backToServers")} aria-label={t("app.backToServers")} onClick={leaveServer}>
                                    <PaperIcon>arrow_back</PaperIcon>
                                </PaperButton>
                                <PaperText preset="title">{summary().name}</PaperText>
                            </PaperFlex>
                        </Show>
                        {/* a server that could not be set up can't run its wizard either */}
                        <Show when={server.initFailure() ?? server.recoveryBlock()}>
                            <PaperFlex padding="full">
                                <RecoveryNotice />
                            </PaperFlex>
                        </Show>
                        <PaperFlex direction="column" fullWidth fullHeight>
                            {gameUI.setup({
                                get initialSoftware() { return summary().state.serverSoftware; },
                                get initialVersion() { return summary().state.serverVersion; },
                                onComplete: () => { setSetUpHere(true); setConfigured(true); },
                            })}
                        </PaperFlex>
                    </PaperFlex>
                }
            >
                <PaperPresence when appear={setUpHere()} motion="fade">
                <PaperPanel>
                    <PaperList
                        variant="menu"
                        name="serverMenu"
                        value={activeTab()}
                        onValueChange={(val) => {
                            if (val === HOME_ENTRY) leaveServer();
                            else openTab(String(val));
                        }}
                    >
                        {/* a phone leaves the server with the page's back button, under the server's name, and the app's bar has both */}
                        <Show when={!compact() && !hostBars()}>
                            <PaperListItem value={HOME_ENTRY} icon="arrow_back">
                                {t("app.allServers")}
                            </PaperListItem>
                            <PaperListLabel>{summary().name}</PaperListLabel>
                        </Show>
                        {/* by position: describe() makes new tab objects whenever the state changes */}
                        <Index each={features().tabs}>
                            {(tab, index) => <>
                                <Show when={tab().group && tab().group !== features().tabs[index - 1]?.group}>
                                    <PaperListLabel>{tab().group}</PaperListLabel>
                                </Show>
                                <PaperListItem value={tab().id} icon={tab().icon}>{tab().label}</PaperListItem>
                            </>}
                        </Index>
                    </PaperList>

                    <PaperInterfaceGroup value={activeTab()}>
                        <For each={shownTabs()}>
                            {(tabId) => {
                                const tab = () => features().tabs.find((entry) => entry.id === tabId)!;
                                const owner = untrack(() => tab().owner);
                                return <PaperInterfaceItem value={tabId} variant={(compact() && tab().compactVariant) || tab().variant} width={tab().width}>
                                    {/* a tab that can't be drawn says why, instead of standing blank */}
                                    <ErrorBoundary
                                        fallback={(err, reset) => {
                                            console.error(`[App] the ${tabId} tab could not be drawn:`, err);
                                            return (
                                                <PaperError
                                                    fill
                                                    title={t("app.tabFailed", { tab: untrack(tab).label })}
                                                    error={errorMessage(err)}
                                                    action={{ label: t("app.tryAgain"), onClick: reset }}
                                                />
                                            );
                                        }}
                                    >
                                        {/* made once; its props follow the features, so a state change never remounts the tab */}
                                        {untrack(() => renderTab(tabId, owner))}
                                    </ErrorBoundary>
                                </PaperInterfaceItem>;
                            }}
                        </For>
                    </PaperInterfaceGroup>
                </PaperPanel>
                </PaperPresence>
            </Show>
        );
    };

    // the server's page is made once per server and moved between the wide
    // layout and the phone's sliding page, so crossing the width keeps its
    // tab, its open player and its dialogs with what was typed in them
    const pageServer = createMemo<ServerRef | null>(() => {
        const found = servers.find(selected());
        return found ? refOf(found) : null;
    }, null, { equals: sameRef });
    const page = createMemo(() => {
        const ref = pageServer();
        return ref === null ? null : untrack(() => serverPage(servers.find(ref)!));
    });
    // the open server's computer can't be asked, and nothing was last seen of it
    const unseen = createMemo(() => {
        const computer = selectedComputer();
        return computerAway(computer, PANEL_NAME);
    }, null, { equals: sameData });
    // in place of a server's page that isn't there (yet); the phone's closed page, with no server, holds nothing
    const noPage = () => (
        <Show when={selected() !== null}>
            <Show when={unseen()} fallback={loading()}>{(why) => <PaperComputerAwayPage why={why()} leave={leave()} />}</Show>
        </Show>
    );

    const loading = () => (
        // centred, and only after a moment: most servers load at once
        <PaperFlex fullWidth fullHeight align="center" justify="center">
            <PaperLoader loaderStatus="indeterminate" delay={400} label={t("app.loading")} />
        </PaperFlex>
    );

    return (
        <Show
            when={!failed()}
            fallback={
                <Show when={failed()}>
                    {(failure) => <PaperError fill title={failure().title} error={failure().error} action={{ label: t("app.allServers"), onClick: backToServers }} />}
                </Show>
            }
        >
        <Show
            when={compact()}
            fallback={
                <Show when={servers.loaded()} fallback={loading()}>
                    <Show when={selected()} fallback={<ServersHome servers={servers} onOpen={openServerPage} />}>
                        <Show when={pageServer()} fallback={noPage()}>
                            {/* its own box: the layout that lets go of it removes this, never the page moved out of it */}
                            <PaperFlex direction="column" fullWidth fullHeight>{page()}</PaperFlex>
                        </Show>
                    </Show>
                </Show>
            }
        >
            <Show when={servers.loaded()} fallback={loading()}>
                <ServersHome servers={servers} onOpen={openServerPage} />
            </Show>
            <PaperSlidePage enabled open={pageOpen()} place={false} position="fixed" title={shownName()} onBack={() => leaveTab(closeServerPage)}>
                <Show when={shown() !== null && sameRef(shown(), pageServer())} fallback={noPage()}>
                    <PaperFlex direction="column" fullWidth fullHeight>{page()}</PaperFlex>
                </Show>
            </PaperSlidePage>
        </Show>
        </Show>
    );
}
