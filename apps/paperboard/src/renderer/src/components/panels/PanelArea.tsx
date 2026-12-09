import { createMemo, onCleanup, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { PanelPlaces } from "@mileniumhq/paperapi";
import { PaperFlex, PaperPresence, PaperSlidePage } from "@mileniumhq/paperui";
import { isBrowserShell, type ComputerInfo } from "../../lib/shell";
import { backInShell, followBrowserBack } from "../../lib/browserBack";
import type { useComputers } from "../../hooks/useComputers";
import type { usePanelRestarts } from "../../hooks/usePanelRestarts";
import type { usePanels } from "../../hooks/usePanels";
import type { useShellNavigation } from "../../hooks/useShellNavigation";
import ConnectionLostOverlay from "../computer/ConnectionLostOverlay";
import PanelIcon from "../computer/PanelIcon";
import PanelTile from "../computer/PanelTile";
import TopBar from "../layout/TopBar";
import type { ShellFrame } from "../layout/shellFrame";
import PanelView, { noPlaces, type PanelHeading, type PlaceBack } from "./PanelView";
import styles from "./PanelArea.module.css";

// The opened panel, over the launcher (on a phone, slid in over it). It
// stays mounted while the launcher shows, so an open panel keeps its frame
// and comes back as it was left.
export default function PanelArea(props: {
    computers: ReturnType<typeof useComputers>;
    panels: ReturnType<typeof usePanels>;
    navigation: ReturnType<typeof useShellNavigation>;
    restarts: ReturnType<typeof usePanelRestarts>;
    /** its computer answers again */
    onReconnected: (computerId: string) => void;
    /** the phone layout's page has finished sliding away (PaperSlidePage's
     * onClosed), or the area went away with it */
    onPageClosed: () => void;
    /** a panel asked for the Panel Library, open on this panel's page */
    onOpenLibrary: (panelId: string) => void;
    frame: ShellFrame;
}) {
    // a page that goes with the area has closed, though it never slid away
    onCleanup(() => props.onPageClosed());
    const panelsByComputer = () => props.panels.panelsByComputer();
    const shown = () => props.navigation.panel();
    const shownKey = () => props.navigation.panelKey() ?? "";
    const computer = createMemo(() => props.computers.computers().find((c) => c.id === shown()?.computerId));

    // the bar: the open panel's icon and name
    const pageTitle = () => {
        const open = shown();
        return open ? props.panels.panelName(open.computerId, open.panelId) : "";
    };

    // where the person is in each panel, named in the bar after the panel,
    // and each live panel's way back out of it
    const [panelPlaces, setPanelPlaces] = createStore<Record<string, PanelPlaces>>({});
    const frameBacks = new Map<string, PlaceBack>();
    // a push that changes nothing notifies nothing: reconcile keeps what is equal
    const setPlaces = (key: string, said: PanelPlaces) => setPanelPlaces(key, reconcile(said, { key: null }));
    const said = () => panelPlaces[shownKey()] ?? noPlaces();
    const places = () => said().places;
    // a first place named as the panel is (Drive's own folder) isn't said twice
    const unsaid = () => (places()[0]?.title === pageTitle() && !places()[0]?.back ? 1 : 0);
    const crumbs = createMemo(() => places().slice(unsaid()).map((place) => place.title));
    // a crumb goes back to its place when there is one after it to leave
    const canGoTo = (index: number) => said().reachable && places().slice(unsaid() + index + 1).some((place) => place.back);
    const goTo = (index: number) => frameBacks.get(shownKey())?.(unsaid() + index);
    // Back: what is open in the panel first, then to the launcher
    const pageBack = () => {
        const back = said().back ? frameBacks.get(shownKey()) : undefined;
        if (back) back();
        else props.navigation.home();
    };
    // in a browser tab, its Back: a dialog first, then the panel's places, then the launcher
    if (isBrowserShell()) {
        onCleanup(
            followBrowserBack(() => {
                if (backInShell()) return true;
                if (!props.navigation.open()) return false;
                pageBack();
                return true;
            }),
        );
    }

    // what is opening, by panel key: the wide layout's bar waits for it
    const [opening, setOpening] = createStore<Record<string, boolean>>({});

    // the color along each panel's foot, which fills the strip under its frame
    const [footColors, setFootColors] = createStore<Record<string, string | undefined>>({});
    const setFootColor = (key: string, color: string | undefined) => {
        if (footColors[key] !== color) setFootColors(key, color);
    };

    // a lost computer's overlay stays drawn for its own fade once the computer is back
    const lostComputer = () => {
        const comp = computer();
        // or on another version: its panels wait for the updates to bring it level
        return comp && !comp.isLocal && (!comp.status?.connected || comp.status.versionMismatch) ? comp : undefined;
    };
    const shownLostComputer = createMemo<ComputerInfo | undefined>((last) => lostComputer() ?? last);

    // A panel's loader heads itself with the panel's icon and name. Asked
    // once per frame: the heading follows the panel from then on, and each
    // loader that shows it draws its own icon, so nothing is redrawn when
    // something else about the panels changes.
    const panelHeading = (key: string): PanelHeading => {
        const [compId, panelId] = key.split("::") as [string, string];
        const panel = createMemo(() => panelsByComputer()[compId]?.find((p) => p.id === panelId));
        return {
            get icon() {
                return <PanelTile computerId={compId} panel={panel()} />;
            },
            get name() {
                return props.panels.panelName(compId, panelId);
            },
            get serviceError() {
                return panel()?.serviceError;
            },
        };
    };

    const shownPanel = createMemo(() => panelsByComputer()[shown()?.computerId ?? ""]?.find((p) => p.id === shown()?.panelId));
    // each bar draws its own
    const PageIcon = () => <PanelIcon computerId={shown()?.computerId ?? ""} panel={shownPanel()} />;

    return (
        // hidden, not unmounted, while the launcher shows: open panels keep
        // their frames and come back as left
        <PaperFlex
            direction="column"
            fullHeight
            flex={props.navigation.mobile() ? undefined : 1}
            overflow="hidden"
            class={styles.panelArea}
            classList={{ [styles.wide]: !props.navigation.mobile(), [styles.phone]: props.navigation.mobile() }}
            hidden={!props.navigation.mobile() && !props.navigation.open()}
        >
            {/* on a phone, the whole screen */}
            <PaperPresence when={props.navigation.open() ? lostComputer() : undefined} motion="fade">
                <ConnectionLostOverlay
                    computer={shownLostComputer()!}
                    fullScreen={props.navigation.mobile()}
                    onReconnectSuccess={() => props.onReconnected(shownLostComputer()!.id)}
                />
            </PaperPresence>

            <Show when={!props.navigation.mobile()}>
                <TopBar
                    title={pageTitle()}
                    crumbs={crumbs()}
                    onSelectCrumb={goTo}
                    canSelectCrumb={canGoTo}
                    icon={<PageIcon />}
                    onBack={pageBack}
                    veiled={opening[shownKey()]}
                    frame={props.frame}
                />
            </Show>

            <PaperSlidePage
                position="fixed"
                arrival="instant"
                enabled={props.navigation.mobile()}
                open={props.navigation.open()}
                title={pageTitle()}
                crumbs={crumbs()}
                onSelectCrumb={goTo}
                canSelectCrumb={canGoTo}
                footColor={footColors[shownKey()]}
                icon={<PageIcon />}
                background="surface-app"
                onBack={pageBack}
                onClosed={props.onPageClosed}
            >
                <PaperFlex direction="column" fullHeight flex={1} overflow="hidden" class={styles.panelArea}>
                    {/* never tear down a live panel iframe on a switch */}
                    <PaperFlex direction="column" fullHeight overflow="hidden" class={styles.frameLayer}>
                        <PanelView
                            panelHeading={panelHeading}
                            current={shownKey()}
                            open={props.navigation.open()}
                            computerName={(id) => props.computers.computers().find((c) => c.id === id)?.name || "This Computer"}
                            openedPanels={props.panels.openedPanels()}
                            reloadTokens={props.panels.reloadTokens()}
                            onReloadPanel={props.restarts.bumpReloadToken}
                            restartStates={props.restarts.restartStates()}
                            onPanelFailed={(key) => void props.panels.refreshPanelsForComputer(key.split("::")[0]!)}
                            onPlaces={setPlaces}
                            onFootColor={setFootColor}
                            backs={frameBacks}
                            onOpening={setOpening}
                            onOpenLibrary={props.onOpenLibrary}
                            onRestartPanel={(key) => {
                                const [compId, panelId] = key.split("::") as [string, string];
                                void props.restarts.restartPanel(compId, panelId);
                            }}
                        />
                    </PaperFlex>
                </PaperFlex>
            </PaperSlidePage>
        </PaperFlex>
    );
}
