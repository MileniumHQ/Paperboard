import { createEffect, createSignal, For, mapArray, on, onCleanup, onMount, Show, type Component } from "solid-js";
import { getVarCss, haptic, motionTiming, prefersReducedMotion, PaperButton, PaperError, PaperFlex, PaperIcon, PaperLayeredIcon, PaperLoader, PaperStagger, PaperText } from "@mileniumhq/paperui";
import { problemsApi, type InvalidPanel, type PanelItem } from "@mileniumhq/paperapi";
import { logToMain, shellApi, type ComputerInfo } from "../../lib/shell";
import { setPanelLaunch } from "../../motion/panelLaunch";
import motion from "../../motion/launcher.module.css";
import { versionLabel as formatVersionLabel } from "../../lib/versionLabel";
import { followPanelProblems } from "../../lib/panelProblems";
import PanelTile from "../computer/PanelTile";
import HomeView from "../home/HomeView";
import { createHomeGesture } from "./homeGesture";
import { createLauncherRows, type LauncherRow } from "./launcherPanels";
import PanelProblems, { type PlacedProblem } from "./PanelProblems";
import PaperboardLogo from "./PaperboardLogo";
import LogoDrop from "./logoDrop/LogoDrop";
import styles from "./Launcher.module.css";

export interface LauncherProps {
    computers: ComputerInfo[];
    /** the computers are known; until then `computers` is a placeholder */
    computersLoaded: boolean;
    computersLoadFailed: boolean;
    onRetryComputers: () => void;
    panelsByComputer: Record<string, PanelItem[]>;
    invalidPanelsByComputer: Record<string, InvalidPanel[]>;
    /** panels Paperboard has that a computer couldn't get, with why */
    missingPanelsByComputer: Record<string, InvalidPanel[]>;
    panelName: (computerId: string, panelId: string) => string;
    /** why a computer's panels couldn't be listed, by computer ("" once they are) */
    panelsLoadError: Record<string, string>;
    onRefreshPanels: (computerId: string) => void;
    /** `computerId::panelId` of the panels whose new release is installing; they can't be opened */
    updatingPanels: Set<string>;
    /** opens the panel, or says why it can't be */
    onOpenPanel: (computerId: string, panelId: string) => void;
    onPanelContextMenu: (computerId: string, panel: PanelItem, event: MouseEvent) => void;
    onOpenLibrary: () => void;
    onOpenSettings: () => void;
    /** Settings, on a computer's page */
    onOpenComputer: (computerId: string) => void;
    /** bumped when a panel is restarted, by `computerId::panelId` */
    reloadTokens: Record<string, number>;
    mobile: boolean;
    /** something it opened covers it */
    away: boolean;
}

// Paperboard's home: the logo, and every panel once, whichever computers it
// is on, with Home's widgets peeking from below. Scrolling down raises Home a
// row at a time; scrolling up at its top lowers it (homeGesture.ts). Opening
// something clears the rest away, leaving the opened icon to fly to the
// middle (LoadingOverlay). The wide layout then leaves the page, and comes
// back with its entrance; a phone's stays under the page it opened.
const Launcher: Component<LauncherProps> = (props) => {
    let root: HTMLDivElement | undefined;
    let scroll: HTMLDivElement | undefined;
    let homeScroller: HTMLDivElement | undefined;
    let front: HTMLDivElement | undefined;
    let sheet: HTMLDivElement | undefined;
    const [raised, setRaised] = createSignal(false);
    const [arranging, setArranging] = createSignal(false);
    // Home's first row shows half its height, whatever size the window draws it at
    const [rowHeight, setRowHeight] = createSignal(0);
    const gesture = createHomeGesture({
        raised,
        setRaised,
        enabled: () => !props.away && !arranging(),
        launcher: () => scroll,
        home: () => homeScroller,
    });
    // what the keyboard reaches decides which is up: tabbing into Home raises it, and back out lowers it
    const followFocus = (target: EventTarget | null) => {
        if (!(target instanceof Node) || arranging()) return;
        if (sheet?.contains(target)) setRaised(true);
        else if (front?.contains(target)) setRaised(false);
    };
    // Escape lowers Home, wherever focus is, once whatever is open over it has had it
    createEffect(on(() => raised() && !props.away && !arranging(), (listening) => {
        if (!listening) return;
        const lower = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            const open = document.querySelectorAll('[role="dialog"][aria-modal="true"], [role="menu"], [role="listbox"]');
            // a closed menu stays mounted, hidden
            if (Array.from(open).some((el) => el.getAttribute("aria-hidden") !== "true" && el.getClientRects().length > 0)) return;
            event.preventDefault();
            setRaised(false);
        };
        // capture: what is open is seen before Escape closes it
        window.addEventListener("keydown", lower, true);
        onCleanup(() => window.removeEventListener("keydown", lower, true));
    }));
    const panelsLoadFailed = () => Object.fromEntries(Object.entries(props.panelsLoadError).map(([id, why]) => [id, why !== ""]));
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

    const panels = createLauncherRows(() => props.computers, () => props.panelsByComputer);
    const panelOf = (row: LauncherRow) => props.panelsByComputer[row.computerId]?.find((panel) => panel.id === row.id);

    const answered = (id: string) => props.panelsByComputer[id] !== undefined || props.panelsLoadError[id] !== undefined;
    const loading = () => panels.length === 0 && !props.computersLoadFailed && (!props.computersLoaded || !props.computers.every((computer) => answered(computer.id)));
    // a computer that's off isn't a failure while there are panels to show
    const failed = () => props.computers.filter((computer) => props.panelsLoadError[computer.id] && (panels.length === 0 || computer.isLocal || computer.status.connected));
    // installed panels a computer refuses, each with why
    const refused = () => props.computers
        .flatMap((computer) => (props.invalidPanelsByComputer[computer.id] ?? []).map((broken) => `${broken.id} on ${computer.name}: ${broken.error}`))
        .join("\n");
    // panels that aren't on a computer yet, each with why
    const missing = () => props.computers
        .flatMap((computer) => (props.missingPanelsByComputer[computer.id] ?? []).map(({ id, error }) => `${props.panelName(computer.id, id)} on ${computer.name}: ${error}`))
        .join("\n");

    // what went wrong with each panel, on every computer
    const followed = mapArray(() => props.computers, (computer) => {
        const problems = followPanelProblems(computer.id, () => computer.name, () => props.panelsLoadError[computer.id] === "");
        return (panelId: string): PlacedProblem[] => problems(panelId).map((problem) => ({ ...problem, computerId: computer.id, computerName: computer.name }));
    });
    const problemsOf = (panelId: string) => followed().flatMap((problems) => problems(panelId));

    const computerName = (id: string) => props.computers.find((computer) => computer.id === id)?.name ?? "its computer";
    const why = (panel: LauncherRow) =>
        panel.state === "off" ? `${computerName(panel.computerId)} can't be reached`
            : panel.state === "disabled" ? (props.computers.length > 1 ? `Disabled on ${computerName(panel.computerId)}` : "Disabled")
                : undefined;
    const updating = (panel: LauncherRow) => props.updatingPanels.has(`${panel.computerId}::${panel.id}`);

    // "leaving" draws over what opened while it fades
    const [phase, setPhase] = createSignal<"home" | "leaving" | "away">("home");
    // the tile whose icon is flying: hidden here at once
    const [launched, setLaunched] = createSignal<string | null>(null);
    // what had focus here goes back to having it; a panel that has gone leaves it to the first tile
    let lastFocused: HTMLElement | undefined;
    const returnFocus = () => {
        if (!root || props.away) return;
        const active = document.activeElement;
        // a dialog, or something else in view, has it now
        if (active && active !== document.body && !active.closest("[inert], [hidden]")) return;
        const to = lastFocused?.isConnected && !lastFocused.matches(":disabled") ? lastFocused : root.querySelector<HTMLElement>("button:not(:disabled)");
        to?.focus({ preventScroll: true });
    };
    createEffect(on(() => props.away, (away) => {
        if (!away) {
            setPhase("home");
            setLaunched(null);
            // once it is drawn again: nothing hidden takes focus
            queueMicrotask(returnFocus);
            return;
        }
        setPhase("leaving");
        const timer = setTimeout(() => {
            setPhase("away");
            setLaunched(null);
        }, motionTiming(root!, { speed: "short" }).duration);
        onCleanup(() => clearTimeout(timer));
    }, { defer: true }));

    // clicking the logo this many times running drops it (LogoDrop)
    const DROP_CLICKS = 67;
    let logo: HTMLDivElement | undefined;
    let clicks = 0;
    let lastClick = 0;
    const [drop, setDrop] = createSignal<{ from: DOMRect; floor: number; audio: AudioContext } | null>(null);
    const [logoAway, setLogoAway] = createSignal(false);
    const clickLogo = () => {
        if (drop() || prefersReducedMotion(root)) return;
        const now = performance.now();
        clicks = now - lastClick < 1000 ? clicks + 1 : 1;
        lastClick = now;
        if (clicks < DROP_CLICKS) return;
        clicks = 0;
        const drawing = logo?.querySelector("svg");
        if (!drawing) throw new Error("The launcher's logo has no drawing to drop.");
        const box = drawing.getBoundingClientRect();
        // the icon is the drawing's square left end; the sound is made here, in the click, so it may play
        setDrop({
            from: new DOMRect(box.left, box.top, box.height, box.height),
            // the camera goes down past all of Home, not just the row that peeks
            floor: sheet!.getBoundingClientRect().bottom,
            audio: new AudioContext(),
        });
        setLogoAway(true);
    };
    // the logo comes back together, as it does when the launcher shows
    const logoReturns = () => {
        setLogoAway(false);
        logo?.getAnimations({ subtree: true }).forEach((animation) => {
            animation.cancel();
            animation.play();
        });
    };

    const open = ({ id, computerId, state }: LauncherRow, event: MouseEvent) => {
        haptic("paper");
        if (state !== "ready") {
            props.onOpenPanel(computerId, id);
            return;
        }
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
            classList={{ [motion.leaving]: phase() === "leaving", [styles.wide]: !props.mobile, [styles.raised]: raised(), [styles.dropping]: logoAway() }}
            inert={props.away || drop() !== null}
            onFocusIn={(event) => {
                lastFocused = event.target as HTMLElement;
                followFocus(event.target);
            }}
            onWheel={gesture.onWheel}
            onTouchStart={gesture.onTouchStart}
            onTouchMove={gesture.onTouchMove}
            onTouchEnd={gesture.onTouchEnd}
            onTouchCancel={gesture.onTouchEnd}
            hidden={phase() === "away" && !props.mobile}
            // how much of Home's first row shows under the launcher: half of it, above the device's home indicator
            style={{ "--home-peek": `calc(${rowHeight() / 2}px + ${getVarCss("safe-area-bottom")})` }}
        >
            <div class={styles.drag} aria-hidden="true" />
            <div ref={front} class={styles.front}>
                <div ref={scroll} class={styles.scroll}>
                    <PaperboardLogo ref={(el) => (logo = el)} class={`${styles.logo} ${motion.fades}`} onClick={clickLogo} iconAway={logoAway()} />
                    <Show when={drop()} keyed>
                        {(dropping) => <LogoDrop from={dropping.from} floor={dropping.floor} audio={dropping.audio} stage={root!} onReturn={logoReturns} onDone={() => setDrop(null)} />}
                    </Show>
                    <div class={styles.content}>
                        <Show when={!loading()} fallback={<PaperLoader role="status" loaderStatus="indeterminate" label="Loading panels…" />}>
                            <PaperStagger class={styles.grid} delay={80}>
                                <For each={panels}>
                                    {(panel) => (
                                        <div class={`${styles.place} ${motion.fades}`}>
                                            <button
                                                type="button"
                                                class={styles.tile}
                                                classList={{ [motion.launched]: launched() === panel.id, [styles.resting]: panel.state !== "ready" }}
                                                disabled={updating(panel)}
                                                title={updating(panel) ? `${panel.name} is updating` : why(panel)}
                                                onClick={(event) => open(panel, event)}
                                                onContextMenu={(event) => {
                                                    event.preventDefault();
                                                    const listed = panelOf(panel);
                                                    if (listed) props.onPanelContextMenu(panel.computerId, listed, event);
                                                }}
                                            >
                                                <PanelTile computerId={panel.computerId} panel={panelOf(panel)} />
                                                <span class={styles.name}>
                                                    <Show when={panel.state !== "ready"}>
                                                        <PaperIcon class={styles.stateIcon} label={panel.state === "off" ? "Off" : "Disabled"}>{panel.state === "off" ? "cloud_off" : "power_off"}</PaperIcon>
                                                    </Show>
                                                    <PaperText weight={700} breakWord>{panel.name}</PaperText>
                                                </span>
                                            </button>
                                            <span class={styles.problems}>
                                                <PanelProblems
                                                    panelName={panel.name}
                                                    problems={problemsOf(panel.id)}
                                                    several={props.computers.length > 1}
                                                    onDismiss={(problem) => problemsApi.clear(panel.id, problem.key, problem.computerId)}
                                                />
                                            </span>
                                        </div>
                                    )}
                                </For>
                                <button
                                    type="button"
                                    class={`${styles.tile} ${motion.fades}`}
                                    title="Panel Library"
                                    aria-label="Panel Library"
                                    onClick={() => props.onOpenLibrary()}
                                >
                                    <PaperLayeredIcon dotted>add</PaperLayeredIcon>
                                </button>
                            </PaperStagger>
                        </Show>
                        <PaperFlex direction="column" gap="half" class={`${styles.errors} ${motion.fades}`}>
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
                            <Show when={missing()}>{(why) => <PaperError title="Couldn't add some panels" error={`${why()}\nPaperboard keeps trying.`} />}</Show>
                            <Show when={refused()}>{(why) => <PaperError title="Couldn't load some panels" error={why()} />}</Show>
                        </PaperFlex>
                    </div>
                </div>
                <PaperText preset="hint" class={`${styles.version} ${motion.fades}`}>{versionLabel()}</PaperText>
                <PaperButton size="tiny" variant="text" class={`${styles.settings} ${motion.fades}`} onClick={() => props.onOpenSettings()}>
                    <PaperIcon>settings</PaperIcon>
                    Settings
                </PaperButton>
                {/* the row of Home that peeks, fading into the launcher: pressing it raises Home, as scrolling does */}
                <div class={styles.peekFade} aria-hidden="true" />
                <button type="button" class={styles.peek} tabindex="-1" aria-hidden="true" onClick={() => setRaised(true)} />
            </div>
            <div ref={sheet} class={`${styles.sheet} ${motion.fades}`}>
                {/* each layout has its own Home arrangement: a layout change draws the other */}
                <Show when={props.mobile ? "phone" : "desktop"} keyed>
                    {(layout) => (
                        <HomeView
                            mobile={layout === "phone"}
                            visible={!props.away}
                            raised={raised()}
                            computers={props.computers}
                            computersLoaded={props.computersLoaded}
                            panelsByComputer={props.panelsByComputer}
                            panelsLoadFailed={panelsLoadFailed()}
                            onRefreshPanels={props.onRefreshPanels}
                            onOpenPanel={props.onOpenPanel}
                            onOpenComputer={props.onOpenComputer}
                            reloadTokens={props.reloadTokens}
                            onEditing={setArranging}
                            scrollerRef={(el) => (homeScroller = el)}
                            onRowHeight={setRowHeight}
                        />
                    )}
                </Show>
            </div>
        </div>
    );
};

export default Launcher;
