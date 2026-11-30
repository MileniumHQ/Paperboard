import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type Component } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { haptic, motionTiming, PaperButton, PaperError, PaperFlex, PaperIcon, PaperLayeredIcon, PaperLoader, PaperStagger, PaperText } from "@mileniumhq/paperui";
import type { InvalidPanel, PanelItem } from "@mileniumhq/paperapi";
import { logToMain, shellApi, type ComputerInfo } from "../../lib/shell";
import { setPanelLaunch } from "../../lib/panelLaunch";
import { versionLabel as formatVersionLabel } from "../../lib/versionLabel";
import PanelTile from "../computer/PanelTile";
import ShellControls, { type ShellControlsProps } from "../layout/ShellControls";
import { createTitlebarInsets } from "../layout/titlebar";
import { launcherPanels, type LauncherPanel } from "./launcherPanels";
import PaperboardLogo from "./PaperboardLogo";
import styles from "./Launcher.module.css";

export interface LauncherProps {
    computers: ComputerInfo[];
    /** the computers are known; until then `computers` is a placeholder */
    computersLoaded: boolean;
    computersLoadFailed: boolean;
    onRetryComputers: () => void;
    panelsByComputer: Record<string, PanelItem[]>;
    invalidPanelsByComputer: Record<string, InvalidPanel[]>;
    /** why a computer's panels couldn't be listed, by computer ("" once they are) */
    panelsLoadError: Record<string, string>;
    onRefreshPanels: (computerId: string) => void;
    /** `computerId::panelId` of the panels whose new release is installing; they can't be opened */
    updatingPanels: Set<string>;
    onOpenPanel: (computerId: string, panelId: string) => void;
    onPanelContextMenu: (computerId: string, panel: PanelItem, event: MouseEvent) => void;
    /** the computer the library installs to */
    libraryComputerId: string;
    onLibraryContextMenu: (event: MouseEvent) => void;
    onOpenSettings: () => void;
    controls: ShellControlsProps;
    mobile: boolean;
    /** something it opened covers it */
    away: boolean;
}

const LIBRARY = "library";

// Paperboard's home: the logo, and every panel once, whichever computers it
// is on. Opening something clears the rest away, leaving the opened icon to
// fly to the middle (LoadingOverlay). The wide layout then leaves the page,
// and comes back with its entrance; a phone's stays under the page it opened.
const Launcher: Component<LauncherProps> = (props) => {
    const insets = createTitlebarInsets();
    let root: HTMLDivElement | undefined;
    const [versionLabel, setVersionLabel] = createSignal<string | null>(null);
    onMount(() => {
        shellApi.getAppVersion().then(
            (raw) => setVersionLabel(`Version ${formatVersionLabel(raw)}`),
            (err) => {
                // the label says so instead of going missing; the log says why
                logToMain("error", "Couldn't read Paperboard's version:", err);
                setVersionLabel("Version unknown");
            },
        );
    });

    const computerIds = createMemo(() => props.computers.map((computer) => computer.id), undefined, {
        equals: (before, after) => before.join("\u0000") === after.join("\u0000"),
    });
    createEffect(on([computerIds, () => props.computersLoaded], ([ids, loaded]) => {
        if (!loaded) return;
        for (const id of ids) if (!props.panelsByComputer[id]) props.onRefreshPanels(id);
    }));

    const [panels, setPanels] = createStore<LauncherPanel[]>([]);
    createEffect(() => setPanels(reconcile(launcherPanels(computerIds(), props.panelsByComputer), { key: "id" })));

    const answered = (id: string) => props.panelsByComputer[id] !== undefined || props.panelsLoadError[id] !== undefined;
    const loading = () => panels.length === 0 && !props.computersLoadFailed && (!props.computersLoaded || !computerIds().every(answered));
    const failed = () => props.computers.filter((computer) => props.panelsLoadError[computer.id]);
    // installed panels a computer refuses, each with why
    const refused = () => props.computers
        .flatMap((computer) => (props.invalidPanelsByComputer[computer.id] ?? []).map((broken) => `${broken.id} on ${computer.name}: ${broken.error}`))
        .join("\n");
    const updating = (panel: LauncherPanel) => props.updatingPanels.has(`${panel.computerId}::${panel.id}`);

    // "leaving" draws over what opened while it fades
    const [phase, setPhase] = createSignal<"home" | "leaving" | "away">("home");
    // the tile whose icon is flying: hidden here at once
    const [launched, setLaunched] = createSignal<string | null>(null);
    createEffect(on(() => props.away, (away) => {
        if (!away) {
            setPhase("home");
            setLaunched(null);
            return;
        }
        setPhase("leaving");
        const timer = setTimeout(() => {
            setPhase("away");
            setLaunched(null);
        }, motionTiming(root!, { speed: "short" }).duration);
        onCleanup(() => clearTimeout(timer));
    }, { defer: true }));

    const open = (id: string, computerId: string, event: MouseEvent) => {
        haptic("paper");
        const icon = (event.currentTarget as HTMLElement).querySelector("[data-paper-layered-icon]");
        if (!icon) throw new Error(`The launcher's ${id} tile has no icon.`);
        setPanelLaunch(`${computerId}::${id}`, icon.getBoundingClientRect());
        setLaunched(id);
        props.onOpenPanel(computerId, id);
    };

    return (
        <div
            ref={root}
            class={styles.launcher}
            classList={{ [styles.leaving]: phase() === "leaving", [styles.wide]: !props.mobile }}
            inert={props.away}
            hidden={phase() === "away" && !props.mobile}
        >
            <div class={styles.drag} aria-hidden="true" />
            <div class={styles.controls} style={{ left: `${insets.left()}px` }}>
                <ShellControls {...props.controls} />
            </div>
            <div class={styles.scroll}>
                <PaperboardLogo class={styles.logo} />
                <div class={styles.content}>
                    <Show when={!loading()} fallback={<PaperLoader loaderStatus="indeterminate" label="Loading panels…" />}>
                        <PaperStagger class={styles.grid} delay={80}>
                            <For each={panels}>
                                {(panel) => (
                                    <button
                                        type="button"
                                        class={styles.tile}
                                        classList={{ [styles.launched]: launched() === panel.id }}
                                        disabled={updating(panel)}
                                        title={updating(panel) ? `${panel.name} is updating` : undefined}
                                        onClick={(event) => open(panel.id, panel.computerId, event)}
                                        onContextMenu={(event) => {
                                            event.preventDefault();
                                            props.onPanelContextMenu(panel.computerId, panel.panel, event);
                                        }}
                                    >
                                        <PanelTile computerId={panel.computerId} panel={panel.panel} />
                                        <PaperText weight={700} breakWord>{panel.name}</PaperText>
                                    </button>
                                )}
                            </For>
                            <button
                                type="button"
                                class={styles.tile}
                                classList={{ [styles.launched]: launched() === LIBRARY }}
                                title="Panel Library"
                                aria-label="Panel Library"
                                onClick={(event) => open(LIBRARY, props.libraryComputerId, event)}
                                onContextMenu={(event) => {
                                    event.preventDefault();
                                    props.onLibraryContextMenu(event);
                                }}
                            >
                                <PaperLayeredIcon dotted>add</PaperLayeredIcon>
                            </button>
                        </PaperStagger>
                    </Show>
                    <PaperFlex direction="column" gap="half" class={styles.errors}>
                        <Show when={props.computersLoadFailed}>
                            <PaperError title="Couldn't load your computers" error="Paperboard couldn't read its list of computers." action={{ label: "Try again", onClick: () => props.onRetryComputers() }} />
                        </Show>
                        <For each={failed()}>
                            {(computer) => (
                                <PaperError
                                    title={`Couldn't list the panels on ${computer.name}`}
                                    error={props.panelsLoadError[computer.id]}
                                    action={{ label: "Try again", onClick: () => props.onRefreshPanels(computer.id) }}
                                />
                            )}
                        </For>
                        <Show when={refused()}>{(why) => <PaperError title="Couldn't load some panels" error={why()} />}</Show>
                    </PaperFlex>
                </div>
            </div>
            <PaperText preset="hint" class={styles.version}>{versionLabel()}</PaperText>
            <PaperButton size="tiny" variant="text" class={styles.settings} onClick={() => props.onOpenSettings()}>
                <PaperIcon>settings</PaperIcon>
                Settings
            </PaperButton>
        </div>
    );
};

export default Launcher;
