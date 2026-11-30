import { type JSX, createMemo, onCleanup, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { PaperFlex, PaperPresence, PaperSlidePage } from "@mileniumhq/paperui";
import type { ComputerInfo } from "../../lib/shell";
import type { useComputers } from "../../hooks/useComputers";
import type { usePanelRestarts } from "../../hooks/usePanelRestarts";
import type { usePanels } from "../../hooks/usePanels";
import type { useShellNavigation } from "../../hooks/useShellNavigation";
import ConnectionLostOverlay from "../computer/ConnectionLostOverlay";
import PanelIcon from "../computer/PanelIcon";
import PanelTile from "../computer/PanelTile";
import TopBar from "../layout/TopBar";
import type { ShellFrame } from "../layout/shellFrame";
import PanelView, { type PanelHeading } from "./PanelView";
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
    frame: ShellFrame;
}) {
    // a page that goes with the area has closed, though it never slid away
    onCleanup(() => props.onPageClosed());
    const panelsByComputer = () => props.panels.panelsByComputer();
    const shown = () => props.navigation.panel();
    const shownKey = () => props.navigation.panelKey() ?? "";
    const computer = createMemo(() => props.computers.computers().find((c) => c.id === shown()?.computerId));

    // a panel's own open pages, named in the bar after the
    // panel, and each live panel's way back one of them
    const [panelCrumbs, setPanelCrumbs] = createStore<Record<string, string[]>>({});
    const frameBacks = new Map<string, () => void>();
    const setCrumbs = (key: string, titles: string[]) => {
        // a push that changes nothing notifies nothing
        if ((panelCrumbs[key] ?? []).join("\u0000") !== titles.join("\u0000")) setPanelCrumbs(key, reconcile(titles));
    };
    const openCrumbs = () => panelCrumbs[shownKey()] ?? [];
    // Back: out of the panel's own pages first, then to the launcher
    const pageBack = () => {
        const back = openCrumbs().length ? frameBacks.get(shownKey()) : undefined;
        if (back) back();
        else props.navigation.home();
    };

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
        return comp && !comp.isLocal && !comp.status?.connected ? comp : undefined;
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

    // the bar: the open panel's icon and name
    const pageHeading = createMemo((): { title: string; icon: JSX.Element } => {
        const open = shown();
        if (!open) return { title: "", icon: "dashboard" };
        const panel = panelsByComputer()[open.computerId]?.find((p) => p.id === open.panelId);
        const title = props.panels.panelName(open.computerId, open.panelId);
        return { title, icon: panel ? <PanelIcon computerId={open.computerId} panel={panel} /> : "dashboard" };
    });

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
                    title={pageHeading().title}
                    crumbs={openCrumbs()}
                    icon={pageHeading().icon}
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
                title={pageHeading().title}
                crumbs={openCrumbs()}
                footColor={footColors[shownKey()]}
                icon={pageHeading().icon}
                background="surface-app"
                onBack={pageBack}
                onClosed={props.onPageClosed}
            >
                <PaperFlex direction="column" fullHeight flex={1} overflow="hidden" class={styles.panelArea}>
                    {/* never tear down a live panel iframe on a switch */}
                    <PaperFlex direction="column" fullHeight overflow="hidden" class={styles.frameLayer}>
                        <PanelView
                            panelHeading={panelHeading}
                            mobile={props.navigation.mobile()}
                            current={shownKey()}
                            computerName={(id) => props.computers.computers().find((c) => c.id === id)?.name || "This Computer"}
                            openedPanels={props.panels.openedPanels()}
                            reloadTokens={props.panels.reloadTokens()}
                            onReloadPanel={props.restarts.bumpReloadToken}
                            restartStates={props.restarts.restartStates()}
                            onPanelFailed={(key) => void props.panels.refreshPanelsForComputer(key.split("::")[0]!)}
                            onCrumbs={setCrumbs}
                            onFootColor={setFootColor}
                            backs={frameBacks}
                            onOpening={setOpening}
                            onRestartPanel={(key) => {
                                const [compId, panelId] = key.split("::") as [string, string];
                                void props.restarts.restartPanel(compId, panelId, props.panels.panelName(compId, panelId));
                            }}
                        />
                    </PaperFlex>
                </PaperFlex>
            </PaperSlidePage>
        </PaperFlex>
    );
}
