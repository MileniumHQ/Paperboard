import { createComputed, createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import {
    PAPER_PANEL_COMPACT_WIDTH,
    PaperFlex,
    PaperButton,
    PaperEffect,
    PaperEmptyState,
    PaperIcon,
    PaperQuote,
    useContextMenuState,
    copyText,
    createPaperMobile,
    showError,
    showToast,
    createPaperCompact,
    createPlace,
    computerAway,
} from "@mileniumhq/paperui";
import "@mileniumhq/paperui/style.css";
import "@mileniumhq/paperui/panel.css";
import "@xterm/xterm/css/xterm.css";
import "./style.css";
import TerminalComponent, { activeTerminals, copySelection, pasteClipboard } from "./Terminal";
import styles from "./Terminal.module.css";
import { type TerminalShell, errorMessage } from "@mileniumhq/paperapi";
import { refreshTabs, shellsOn, terminalOn } from "./client";
import SavedCommands from "./SavedCommands";
import SoftKeys from "./SoftKeys";
import { createKeyRow } from "./lib/keyRow";
import { createAttention } from "./lib/attention";
import { createFind } from "./FindBar";
import { createPasteConfirm } from "./PasteConfirm";
import { createCloseConfirm } from "./CloseConfirm";
import { createRenameTab } from "./RenameTab";
import { ScreenMenu, ShellMenu, SplitMenu, TabMenu } from "./Menus";
import { TabBar, Toolbar, type TabPlace } from "./TabBar";
import { createPlaces } from "./lib/places";
import { placeOf, sessionKey, type PlacedTab } from "./lib/placed";
import { SESSION_ERROR_TITLES, tabSessions, tabTitle } from "./lib/tabs";
import type { SessionErrorKind, SplitDirection, TabLayout, TerminalState } from "./lib/contract";

// how long a window's first tab waits on other computers that haven't answered
const FIRST_TAB_WAIT_MS = 2_000;

export default function App() {
    const [activeTab, setActiveTab] = createSignal("");
    const [contextTabId, setContextTabId] = createSignal<string | null>(null);
    // a tab action the service refused, said as a toast
    const report = (title: string, after = "") => (err: unknown) => showError(title, after ? errorMessage(err).replace(/\.$/, "") + after : errorMessage(err));
    // the tab list is each computer's service's: every window on every
    // computer mirrors it, so a tab opened, renamed, moved or closed anywhere
    // shows up here. Keyed, so a tab keeps its object (and its live terminal)
    // across updates instead of remounting. Which tab is shown stays per window.
    const places = createPlaces();
    const { tabs, live, own, connected } = places;
    // with one computer, nothing says which one anything is on
    const several = createMemo(() => places.computers().length > 1);
    const nameOf = (computer: string) => places.computer(computer)?.name ?? "";
    const tabPlace = (computer: string): TabPlace => {
        const it = places.computer(computer);
        const alike = places.computers().filter((other) => !other.isThis && other.icon === it?.icon).length > 1;
        return { name: it?.name ?? "", isThis: it?.isThis ?? false, icon: it?.icon ?? "indeterminate_question_box", alike, home: it?.state?.home ?? "", connected: it?.status === "connected" };
    };
    // unavailable is not empty, and unreadable tabs are not empty either:
    // no fresh tab opens over a service that did not answer, or over saved ones
    const ownTabsError = () => own().state?.tabsError || null;
    // where a tab can be opened: this computer, or else the first that answers
    const able = createMemo(() => places.computers().find((computer) => computer.status === "connected" && !computer.state?.tabsError)?.id);
    const failed = () => {
        if (tabs().length > 0 || able() !== undefined) return null;
        return ownTabsError() ?? computerAway(own(), "Terminal")?.message ?? null;
    };
    const tryAgain = () => {
        places.ready().catch(() => undefined); // quiet: the page says why, until it works
    };
    const opened = createMemo(() => own().status === "connected" && !ownTabsError());
    // this computer said what it has, or why it can't: a window opens on a tab
    const settled = createMemo(() => places.last() !== undefined && (opened() || ownTabsError() !== null || computerAway(own(), "Terminal") !== null));
    // on a phone the tabs are always along the top: a side list would take
    // most of the width, and split shells share the one screen
    const compact = createPaperCompact();
    const mobile = createPaperMobile();
    // the tabs go down the side only where that leaves a split's two shells
    // room to work: a phone's width and a half. Narrower, they go along the top
    const sideQuery = window.matchMedia(`(min-width: ${PAPER_PANEL_COMPACT_WIDTH * 1.5}px)`);
    const [sideRoom, setSideRoom] = createSignal(sideQuery.matches);
    const sideChange = () => setSideRoom(sideQuery.matches);
    sideQuery.addEventListener("change", sideChange);
    onCleanup(() => sideQuery.removeEventListener("change", sideChange));
    // shown at once when it is changed; this computer's service has the layout that stays
    const [wantedLayout, setWantedLayout] = createSignal<TabLayout | null>(null);
    const layout = () => wantedLayout() ?? own().state?.layout ?? "horizontal";
    const vertical = () => layout() === "vertical" && sideRoom();

    // which of a split tab's two shells has the keyboard, per tab
    const [focusedPane, setFocusedPane] = createStore<Record<string, string>>({});
    const focusedOf = (tab: PlacedTab) => {
        const chosen = focusedPane[tab.id];
        return tabSessions(tab).some((s) => s.id === chosen) ? chosen : tab.id;
    };
    const shownTab = () => tabs().find((t) => t.id === activeTab());
    // the shell the toolbar and menus act on: the focused one of the shown tab
    const currentSession = () => {
        const tab = shownTab();
        return tab ? focusedOf(tab) : "";
    };
    // the computer of the shell in front, or this one when none is
    const currentComputer = () => shownTab()?.computer ?? own().id;
    // the tab in front: a place among the others, left by picking another
    createPlace({
        open: () => shownTab() !== undefined,
        title: () => {
            const tab = shownTab();
            return tab ? tabTitle(tab, live(), focusedOf(tab)) : "";
        },
    });
    const currentScreen = () => activeTerminals.get(currentSession());
    const keys = createKeyRow(mobile, currentScreen);
    const attention = createAttention(tabs, activeTab);
    const find = createFind(currentSession);
    const pasteConfirm = createPasteConfirm();
    const closeConfirm = createCloseConfirm();
    // the command each shell marked as running now, by session: what closing it would stop
    const [running, setRunning] = createStore<Record<string, string | null>>({});
    /** the commands running in these shells, as typed (or the program, when the shell didn't say the line) */
    const runningIn = (sessions: string[]) =>
        sessions.filter((id) => typeof running[id] === "string").map((id) => running[id] || live()[id]?.program || id);
    const rename = createRenameTab();

    // the shell in front can't be used: its computer is away
    const awayShown = createMemo(() => {
        return shownTab() ? computerAway(places.computer(currentComputer()), "Terminal") : null;
    });
    // computers whose tabs couldn't be read, while another's are listed
    const unreadable = createMemo(() => (failed() !== null ? [] : places.computers().filter((computer) => computer.state?.tabsError).map((computer) => computer.id)), undefined, {
        equals: (a, b) => a.join("\n") === b.join("\n"),
    });
    // the saved commands, the same on every computer; they run on the one in front,
    // and this one's service lists them, or the front one's while it is away, or another's that answers
    const lister = () => [own(), places.computer(currentComputer()), ...places.computers()].find((one) => one?.status === "connected") ?? own();
    const [saved, setSaved] = createStore<Pick<TerminalState, "savedCommands" | "commandRuns" | "savedCommandsError">>({ savedCommands: [], commandRuns: {}, savedCommandsError: "" });
    createComputed(
        on([() => lister().state, () => places.computer(currentComputer())?.state], ([list, front]) => {
            const { savedCommands = [], savedCommandsError = "" } = list ?? {};
            // copied: the store changes its rows in place, and the mirrored state is everyone's
            setSaved(reconcile(structuredClone({ savedCommands, commandRuns: front?.commandRuns ?? {}, savedCommandsError }), { key: "id" }));
        }),
    );

    // what went wrong for the shell in front where no one was waiting on it;
    // each stands while it is true, and this window can put it away. Keyed
    // by session, kind and message, so a row keeps its identity while it stands.
    const [putAway, setPutAway] = createStore<Record<string, true | undefined>>({});
    // every shell's, keyed: read entry by entry, so it changes whenever one does
    const standing = createMemo(() =>
        Object.entries(places.sessionErrors()).flatMap(([session, kinds]) =>
            Object.entries(kinds).map(([kind, message]) => [session, kind, message].join("\n")),
        ),
    );
    // one that stops standing is forgotten, so it shows again if it comes back
    createEffect(
        on(standing, (keys) => {
            for (const key of Object.keys(putAway)) if (!keys.includes(key)) setPutAway(key, undefined);
        }),
    );
    const sessionErrors = () => standing().filter((key) => key.startsWith(`${currentSession()}\n`) && !putAway[key]);
    const describeSessionError = (key: string) => {
        const [, kind, ...message] = key.split("\n");
        return { title: SESSION_ERROR_TITLES[kind as SessionErrorKind], message: message.join("\n") };
    };

    // Show Tab (a block) switches every open window; a window follows each
    // request once, and one made before it heard the computer is past
    const followed = new Map<string, string>();
    // a computer may say the last used tab is there only now: until something
    // is done in this window, that tab is still the one to open on
    let opening = true;
    // what each computer's shells said, and what its blocks asked for
    const heard = createMemo(() => places.computers().filter((computer) => computer.status === "connected").map(({ id, state }) => ({ id, live: state!.live, show: state!.showTab })));
    createEffect(
        on(heard, (computers) => {
            const answering = new Set(computers.map((computer) => computer.id));
            for (const id of [...followed.keys()]) if (!answering.has(id)) followed.delete(id);
            for (const { id, live: said, show } of computers) {
                attention.live(id, said);
                const before = followed.get(id);
                followed.set(id, show.request);
                if (before === undefined || before === show.request || !show.request) continue;
                const key = sessionKey(id, show.id);
                if (!tabs().some((t) => t.id === key)) continue;
                opening = false;
                setActiveTab(key);
            }
        }),
    );

    // the shells each computer has, for a new tab's menu
    const [shells, setShells] = createStore<Record<string, TerminalShell[] | undefined>>({});
    const answering = createMemo(() => places.computers().filter((computer) => computer.status === "connected").map((computer) => computer.id), undefined, {
        equals: (a, b) => a.join("\n") === b.join("\n"),
    });
    createEffect(
        on(answering, (ids, before = []) => {
            for (const id of ids) {
                if (before.includes(id)) continue;
                shellsOn(id)
                    .shells()
                    .then((list) => setShells(id, reconcile(list, { key: "path" })))
                    .catch(report(several() ? `Couldn't list the shells on ${nameOf(id)}` : "Couldn't list the shells", ". New tabs use the default shell."));
            }
        }),
    );
    const shellPlaces = () =>
        places.computers().map((computer) => ({
            id: computer.id,
            name: computer.name,
            icon: computer.icon,
            shells: shells[computer.id] ?? [],
            status: computer.status,
        }));

    // this computer answered, or said why it can't: this window opens on the
    // tab last shown on any computer, and starts a shell when every tab is closed
    const lastShown = () => {
        const key = places.last();
        const tab = key ? tabs().find((t) => t.id === key) : undefined;
        const status = tab && places.computer(tab.computer)?.status;
        return status === "connected" || status === "connecting" ? tab!.id : null;
    };
    createEffect(
        on(settled, (now) => {
            if (!now) return;
            if (!activeTab()) {
                const own = sessionKey(places.own().id, places.own().state?.activeTabId ?? "");
                setActiveTab(lastShown() ?? (tabs().some((t) => t.id === own) ? own : tabs()[0]?.id ?? ""));
            }
        }),
    );
    // a computer not heard yet may have tabs: none is opened before it is, or is known to be away
    const asking = createMemo(() => !places.listed() || places.computers().some((computer) => computer.status === "connecting" && computer.error === undefined));
    // one that's off says so only when its whole dial runs out: once this computer answered, the others get a moment
    const [waited, setWaited] = createSignal(false);
    createEffect(
        on(settled, (ready) => {
            if (!ready) return;
            const timer = setTimeout(() => setWaited(true), FIRST_TAB_WAIT_MS);
            onCleanup(() => clearTimeout(timer));
        }),
    );
    let started = false;
    createEffect(
        on([settled, asking, waited, opened], ([ready, waiting, enough, here]) => {
            if (!ready || (waiting && !enough) || !here || started) return;
            started = true;
            if (tabs().length === 0) void addTab();
        }),
    );
    createEffect(
        on([settled, lastShown], ([ready, last]) => {
            if (!ready || !opening || !last) return;
            opening = false;
            setActiveTab(last);
        }),
    );

    // a tab closed in another window takes this window to a remaining one
    createEffect(
        on([settled, tabs, activeTab], ([ready, list, active]) => {
            if (!ready) return;
            if (!list.some((t) => t.id === active)) setActiveTab(list[0]?.id ?? "");
        }),
    );

    // a tab's or session's calls, on the computer it is on
    const callsOf = (key: string) => terminalOn(placeOf(key).computer).calls;

    // a tab whose computer is away can't be asked: refused at once, with why
    const reachable = (tab: PlacedTab, refused: string) => {
        if (connected(tab.computer)) return true;
        const why = computerAway(places.computer(tab.computer), "Terminal");
        showError(refused, why ? `${why.title}. ${why.message}` : `${nameOf(tab.computer)} is still connecting.`);
        return false;
    };

    // a screen takes the keyboard once it is mounted and shown
    const focusSession = (id: string) => queueMicrotask(() => activeTerminals.get(id)?.focus());

    // a tab with a command running is closed only once its closing is agreed to
    const handleCloseTab = async (closedId: string) => {
        const closing = tabs().find((item) => item.id === closedId);
        if (!closing || !reachable(closing, "Couldn't close the tab")) return;
        const busy = runningIn(tabSessions(closing).map((s) => s.id));
        if (busy.length > 0 && !(await closeConfirm.confirm("tab", busy))) return;
        const current = tabs();
        const closedIndex = current.findIndex((item) => item.id === closedId);
        if (closedIndex < 0) return;
        if (activeTab() === closedId) {
            const next = closedIndex > 0 ? current[closedIndex - 1] : current[1];
            if (next) {
                handleSwitchTab(next.id);
                // the tab that comes forward has the keyboard, so typing goes on where it left off
                focusSession(focusedOf(next));
            }
        }
        // the tab leaves when the service says it closed; a failed close
        // leaves it in place, where closing it again retries
        callsOf(closedId).closeTab({ id: placeOf(closedId).session }).catch(report("Couldn't close the tab"));
    };
    // where a new tab opens when no computer is named: beside the shell in
    // front, or where one can be while that one is away
    const nextComputer = () => (connected(currentComputer()) ? currentComputer() : able() ?? own().id);
    // a new tab opens where you are: in the folder of the shell in front, on its computer
    const addTab = async (computer = nextComputer(), shell?: string) => {
        opening = false;
        try {
            const besides = currentSession();
            const id = await terminalOn(computer).calls.createTab({ besides: besides && currentComputer() === computer ? placeOf(besides).session : undefined, shell });
            // the state push travels beside this answer; pull it so the new
            // tab is listed before it is shown
            await refreshTabs(computer);
            const key = sessionKey(computer, id);
            setActiveTab(key);
            focusSession(key);
        } catch (err) {
            report(several() ? `Couldn't open a tab on ${nameOf(computer)}` : "Couldn't open a tab")(err);
        }
    };
    const handleSwitchTab = (id: string) => {
        opening = false;
        setActiveTab(id);
        // the last used tab is what the next window opens on
        if (!connected(placeOf(id).computer)) return;
        callsOf(id)
            .touchTab({ id: placeOf(id).session })
            .catch(report("Couldn't remember the tab", ". The next window may open on another tab."));
    };
    // a shell picked in the tab list: its tab is shown, and it has the keyboard
    const chooseSession = (id: string) => {
        opening = false; // one already in front too
        const owner = attention.ownerOf(id);
        if (!owner) return;
        setFocusedPane(owner.id, id);
        if (owner.id !== activeTab()) handleSwitchTab(owner.id);
        queueMicrotask(() => activeTerminals.get(id)?.focus());
    };
    const reorder = (ids: string[]) => {
        // a split's second shell is listed but moves with its tab
        const order = ids.filter((id) => tabs().some((t) => t.id === id));
        if (order.every((id, i) => id === tabs()[i]?.id)) return;
        places.arrange(order).catch(report("Couldn't save the tab order", ". The tabs are back in their saved order."));
    };
    const split = (tabId: string, direction: SplitDirection) => {
        const tab = tabs().find((t) => t.id === tabId);
        if (!tab || !reachable(tab, "Couldn't split the tab")) return;
        const { computer, session } = placeOf(tabId);
        terminalOn(computer).calls
            .splitTab({ id: session, direction })
            .then(async (pane) => {
                // the new shell is listed before it is shown
                await refreshTabs(computer);
                const key = sessionKey(computer, pane);
                setFocusedPane(tabId, key);
                focusSession(key);
            })
            .catch(report("Couldn't split the tab"));
    };
    const unsplit = async (tabId: string) => {
        const tab = tabs().find((t) => t.id === tabId);
        if (!tab || !reachable(tab, "Couldn't close the split")) return;
        const pane = tab.split?.session.id;
        const busy = pane ? runningIn([pane]) : [];
        if (busy.length > 0 && !(await closeConfirm.confirm("split", busy))) return;
        callsOf(tabId).unsplitTab({ id: placeOf(tabId).session }).catch(report("Couldn't close the split"));
    };
    const toggleLayout = () => {
        const next: TabLayout = vertical() ? "horizontal" : "vertical";
        setWantedLayout(next);
        const computer = own().id;
        terminalOn(computer).calls
            .setTabLayout({ layout: next })
            .then(() => refreshTabs(computer))
            .catch(report("Couldn't save the layout"))
            .finally(() => setWantedLayout((wanted) => (wanted === next ? null : wanted)));
    };
    // the phone shows no pointer or selection handles, so a copy says it happened
    const copied = (what: string) => mobile() && showToast({ title: `${what} copied`, variant: "success", duration: 1500 });
    const copy = () => {
        copySelection(currentSession()).then(() => copied("Selection"), report("Couldn't copy"));
    };
    const paste = () => {
        pasteClipboard(currentSession()).catch(report("Couldn't paste"));
    };
    const copyLastOutput = () => {
        const output = currentScreen()?.lastOutput();
        if (output === null || output === undefined) {
            showError("Couldn't copy the last output", "No command has finished in this shell yet. bash, zsh, fish and PowerShell mark their commands; sh and cmd don't.");
            return;
        }
        copyText(output)
            .then((ok) => {
                if (!ok) throw new Error("The clipboard refused the output.");
                copied("Last output");
            })
            .catch(report("Couldn't copy the last output"));
    };
    // the phone can't select text on the screen, so its Copy copies what is
    // selected or, with nothing selected, the last command's output
    const copyForKeyRow = () => {
        if (currentScreen()?.term.hasSelection()) copy();
        else copyLastOutput();
        keys.keepKeyboard();
    };
    const pasteForKeyRow = () => {
        paste();
        keys.keepKeyboard();
    };

    const terminalMenu = useContextMenuState();
    const tabMenu = useContextMenuState();
    const savedMenu = useContextMenuState();
    const shellMenu = useContextMenuState();
    const splitMenu = useContextMenuState();
    const openTabMenu = (e: MouseEvent, tabId: string) => {
        e.preventDefault();
        e.stopPropagation();
        setContextTabId(tabId);
        tabMenu.openAtMouse(e);
    };
    const contextTab = () => tabs().find((t) => t.id === contextTabId());
    const renameContextTab = () => {
        const tab = contextTab();
        setContextTabId(null);
        // what the tab shows: a tab that was never named is called by its program, and that is the name to start from
        if (tab) rename.open(tab.id, tab.named ? tab.label : tabTitle(tab, live()));
    };

    // a split's shells sit side by side, or stack when asked to or when the
    // panel is too narrow to share its width
    const directionOf = (tab: PlacedTab) => (compact() || tab.split?.direction === "down" ? "column" : "row");
    // the screen of one shell in a tab; a split's second shell keeps a floor
    // so dragging the line can't close it
    const Pane = (paneProps: { tab: PlacedTab; session: string; class?: string; floor?: boolean }) => (
        <PaperFlex
            flex
            minWidth={paneProps.floor ? "field" : 0}
            minHeight={paneProps.floor ? "field" : 0}
            direction="column"
            class={paneProps.class}
        >
            <TerminalComponent
                id={paneProps.session}
                connected={connected(paneProps.tab.computer)}
                focused={activeTab() === paneProps.tab.id && focusedOf(paneProps.tab) === paneProps.session}
                onFocus={() => {
                    opening = false;
                    setFocusedPane(paneProps.tab.id, paneProps.session);
                }}
                onContextMenu={terminalMenu.openAtMouse}
                onActivity={() => attention.output(paneProps.session)}
                onBell={() => attention.bell(paneProps.session)}
                onRunning={(command) => setRunning(paneProps.session, command)}
                onKeyAction={(action) => action === "find" && find.open()}
                modifiers={keys.modifiers}
                onModifiersUsed={keys.used}
                confirmPaste={pasteConfirm.confirm}
            />
        </PaperFlex>
    );

    return (
        <>
            {/* the keyboard covers the bottom of the panel: lift everything above it */}
            <PaperFlex
                class={`paperui-root unselectable ${styles.keyboardAvoid}`}
                style={{ "--terminal-keyboard-inset": `${keys.keyboardInset()}px` }}
                fullWidth
                fullHeight
                direction={vertical() ? "row" : "column"}
            >
                <Show when={tabs().length > 0}>
                    {/* the buttons after the tabs stay where they are while the tabs scroll,
                        on the tab strip's own surface so the bar reads as one */}
                    <PaperFlex direction={vertical() ? "column" : "row"} align={vertical() ? undefined : "center"} fullHeight={vertical()} minWidth={0} minHeight={0} background="surface-inset">
                        <PaperFlex flex minWidth={0} minHeight={0}>
                            <TabBar
                                tabs={tabs()}
                                live={live()}
                                place={tabPlace}
                                several={several()}
                                vertical={vertical()}
                                value={currentSession()}
                                status={attention.status}
                                rang={attention.rang}
                                onChoose={chooseSession}
                                onReorder={reorder}
                                onCloseTab={handleCloseTab}
                                onUnsplit={unsplit}
                                onMenu={openTabMenu}
                            />
                        </PaperFlex>
                        <Toolbar
                            vertical={vertical()}
                            compact={compact()}
                            sideRoom={sideRoom()}
                            shown={shownTab()}
                            connected={connected(currentComputer())}
                            manyShells={(shells[currentComputer()]?.length ?? 0) > 1}
                            several={several()}
                            shellMenu={shellMenu}
                            splitMenu={splitMenu}
                            savedMenu={savedMenu}
                            onNewTab={() => void addTab()}
                            onUnsplit={() => unsplit(activeTab())}
                            onToggleLayout={toggleLayout}
                        />
                    </PaperFlex>
                </Show>
                <PaperFlex direction="column" flex minWidth={0} minHeight={0} fullHeight={vertical()}>
                    <Show when={sessionErrors().length > 0 || awayShown() || unreadable().length > 0}>
                        <PaperFlex direction="column" gap="half" fullWidth padding="half">
                            {/* the screen under it stays as it was; its computer is tried again by itself */}
                            <Show when={awayShown()}>
                                {(why) => (
                                    <PaperQuote variant="warning" icon="cloud_off" title={why().title} role="status">
                                        {why().message}
                                    </PaperQuote>
                                )}
                            </Show>
                            <For each={unreadable()}>
                                {(computer) => (
                                    <PaperQuote variant="warning" icon="error" title={`The tabs on ${nameOf(computer)} couldn't be read`} role="alert">
                                        {places.computer(computer)?.state?.tabsError}
                                    </PaperQuote>
                                )}
                            </For>
                            <For each={sessionErrors()}>
                                {(key) => (
                                    <PaperQuote variant="warning" icon="warning" title={describeSessionError(key).title} role="alert" onDismiss={() => setPutAway(key, true)}>
                                        {describeSessionError(key).message}
                                    </PaperQuote>
                                )}
                            </For>
                        </PaperFlex>
                    </Show>
                    {find.bar}
                    <PaperFlex fullWidth flex minHeight={0} overflow="hidden" class={styles.stack}>
                        <Show when={failed()}>
                            <PaperFlex fullWidth fullHeight align="center" justify="center">
                                <PaperEmptyState
                                    icon={ownTabsError() ? "error" : "cloud_off"}
                                    title={ownTabsError() ? "Your tabs couldn't be read" : "The terminal service is not answering"}
                                    description={failed()!}
                                >
                                    <Show when={!ownTabsError()}>
                                        <PaperButton variant="primary" onClick={tryAgain}>
                                            <PaperIcon>refresh</PaperIcon> Try again
                                        </PaperButton>
                                    </Show>
                                </PaperEmptyState>
                            </PaperFlex>
                        </Show>
                        <Show when={able() !== undefined && tabs().length === 0}>
                            <PaperFlex fullWidth fullHeight align="center" justify="center">
                                <PaperEmptyState
                                    icon="terminal"
                                    title="No terminals open"
                                    description="Open a new tab to start a shell."
                                >
                                    <PaperEffect variant="primary">
                                        <PaperButton variant="primary" onClick={() => void addTab()}>
                                            <PaperIcon>add</PaperIcon> New Tab
                                        </PaperButton>
                                    </PaperEffect>
                                </PaperEmptyState>
                            </PaperFlex>
                        </Show>
                        <For each={tabs()}>
                            {(tab) => (
                                <div classList={{ [styles.layer]: true, [styles.hidden]: activeTab() !== tab.id }}>
                                    <PaperFlex direction={directionOf(tab)} fullWidth fullHeight minHeight={0}>
                                        {/* the first shell is one pane whether or not a split sits beside it, so
                                            splitting never rebuilds its screen; the line between the two shells
                                            drags and each keeps a floor */}
                                        <PaperFlex
                                            direction={directionOf(tab)}
                                            resizable={!!tab.split}
                                            flex
                                            minWidth={tab.split ? "field" : 0}
                                            minHeight={tab.split ? "field" : 0}
                                        >
                                            <Pane tab={tab} session={tab.id} />
                                        </PaperFlex>
                                        {/* keyed: another session is another split, made while this window wasn't told */}
                                        <Show when={tab.split?.session.id} keyed>
                                            {(session) => (
                                                <Pane
                                                    tab={tab}
                                                    session={session}
                                                    floor
                                                    class={directionOf(tab) === "column" ? styles.splitDown : styles.splitRight}
                                                />
                                            )}
                                        </Show>
                                    </PaperFlex>
                                </div>
                            )}
                        </For>
                    </PaperFlex>
                    <Show when={keys.shown()}>
                        <SoftKeys
                            ctrl={keys.modifiers().ctrl}
                            alt={keys.modifiers().alt}
                            onToggle={keys.toggle}
                            onKey={keys.press}
                            onType={keys.type}
                            onCopy={copyForKeyRow}
                            onPaste={pasteForKeyRow}
                            onHideKeyboard={keys.hideKeyboard}
                        />
                    </Show>
                </PaperFlex>
            </PaperFlex>
            <TabMenu
                state={tabMenu}
                split={Boolean(contextTab()?.split)}
                connected={connected(contextTab()?.computer ?? "")}
                compact={compact()}
                onClose={() => {
                    tabMenu.close();
                    setContextTabId(null);
                }}
                onRename={renameContextTab}
                onSplit={(direction) => split(contextTabId() ?? "", direction)}
                onUnsplit={() => unsplit(contextTabId() ?? "")}
                onCloseTab={() => handleCloseTab(contextTabId() ?? "")}
            />
            <ScreenMenu
                state={terminalMenu}
                split={Boolean(shownTab()?.split)}
                connected={connected(currentComputer())}
                compact={compact()}
                onCopy={copy}
                onPaste={paste}
                onCopyLastOutput={copyLastOutput}
                onFind={find.open}
                onJump={(direction) => currentScreen()?.jumpToPrompt(direction)}
                onSplit={(direction) => split(activeTab(), direction)}
                onUnsplit={() => unsplit(activeTab())}
            />
            <SplitMenu state={splitMenu} onSplit={(direction) => split(activeTab(), direction)} />
            <ShellMenu state={shellMenu} places={shellPlaces()} current={currentComputer()} onPick={(computer, shell) => void addTab(computer, shell)} />
            <SavedCommands
                menu={savedMenu}
                lister={lister().id}
                computer={currentComputer()}
                on={several() ? nameOf(currentComputer()) : undefined}
                connected={connected(currentComputer())}
                commands={saved.savedCommands}
                runs={saved.commandRuns}
                loadError={saved.savedCommandsError}
            />
            {pasteConfirm.modal}
            {closeConfirm.modal}
            {rename.modal}
        </>
    );
}
