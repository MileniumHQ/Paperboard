import { PaperFlex, PaperPresence, playHaptic, swipeFromFrame } from "@mileniumhq/paperui";
import { GO_TO_PLACE_MESSAGE, PAGE_BACK_MESSAGE, type PanelPlaces } from "@mileniumhq/paperapi";
import { type Component, type JSX, createEffect, createMemo, createRenderEffect, createSignal, For, on, Show, onCleanup, onMount } from "solid-js";
import { recordUse, liveKeys, recordAway, withoutIdle, MAX_LIVE_IFRAMES, IDLE_UNLOAD_MS } from "./panelLru";
import LoadingOverlay from "./LoadingOverlay";
import motion from "../../motion/opening.module.css";
import styles from "./frame.module.css";
import { panelUrl } from "../../lib/shell";
import { FRAME_LOOK_MESSAGE, MOBILE_MODE_MESSAGE, frameLook, mobileMode, requireFrameState } from "../../lib/frameLook";
import BackupLocationChooser from "../backups/BackupLocationChooser";
import { takePanelLaunch } from "../../motion/panelLaunch";
import { unsavedPanels } from "../../lib/unsavedPanels";
import { createFrameDocument, type ChooserRequest } from "./frameMessages";
import { t } from "../../../../shared/lang";

// restarting: the panel's service restarts; updating: a new release of the panel installs
export type RestartState = { kind: "restarting" } | { kind: "updating" } | { kind: "failed"; message: string };

/** what a panel's loader shows, and why its service last failed (followed, like the rest) */
export type PanelHeading = { icon: JSX.Element; name: string; serviceError?: string };

export interface PanelViewProps {
    /** each panel's icon and name, for its loader; asked once per frame, and followed from then on */
    panelHeading: (key: string) => PanelHeading;
    /** the key of the panel on screen, or last on it */
    current: string;
    /** false while the launcher covers it */
    open: boolean;
    /** what the shell calls each computer; a panel is told its own */
    computerName: (computerId: string) => string;
    openedPanels: string[];
    reloadTokens?: Record<string, number>;
    onReloadPanel?: (key: string) => void;
    restartStates?: Record<string, RestartState>;
    onRestartPanel?: (key: string) => void;
    /** a panel's page could not load: the shell reads the panel list again, which says why its service failed */
    onPanelFailed?: (key: string) => void;
    /**
     * Where the person is in a panel, outermost first. The shell's bar names
     * it, and the panel's pages draw no bar of their own.
     */
    onPlaces: (key: string, places: PanelPlaces) => void;
    /** the color a panel reports along its bottom edge, or undefined before it does */
    onFootColor?: (key: string, color: string | undefined) => void;
    /** each live panel's way back out of its places, by key */
    backs: Map<string, PlaceBack>;
    /** a panel is opening and nothing else should show; not for long, however slow it is */
    onOpening: (key: string, opening: boolean) => void;
    /** a panel asked for the Panel Library, open on this panel's page */
    onOpenLibrary: (panelId: string) => void;
}

/** a panel that has said nothing yet; a new one each time, as a store keeps and changes what it is given */
export const noPlaces = (): PanelPlaces => ({ places: [], back: false, reachable: true });

// a panel still opening after this long gets its bar, and the way back on it
const SLOW_OPEN_MS = 2_000;
// one not connected after this long is said to be still connecting; a computer far away or busy can take a while
const STILL_CONNECTING_MS = 25_000;
// and one not connected after this long has failed
const GIVE_UP_MS = 120_000;

/** leaves a panel's innermost place, or goes back to the one at `index` (-1 is the panel itself) */
export type PlaceBack = (index?: number) => void;

interface Overlay {
    label: string;
    note?: string;
    error?: string;
    errorTitle: string;
    retryLabel: string;
    retry: () => void;
}

interface PanelFrameProps {
    panelKey: string;
    heading: PanelHeading;
    computerName: string;
    /** the frame on screen: only it swipes its page and plays haptics */
    current: boolean;
    /** the panel area shows, not the launcher */
    open: boolean;
    reload: number;
    retry: () => void;
    restart?: RestartState;
    retryRestart: () => void;
    failed: () => void;
    onPlaces: (places: PanelPlaces) => void;
    onFootColor: (color: string | undefined) => void;
    backs: Map<string, PlaceBack>;
    onOpening: (opening: boolean) => void;
    onOpenLibrary: (panelId: string) => void;
}

const PanelFrame: Component<PanelFrameProps> = (props) => {
    // the frame is keyed by its panel (PanelView's <For> over the keys), so these name one panel for its life
    const computerId = () => props.panelKey.split("::")[0];
    const panelId = () => props.panelKey.split("::")[1];
    const [ready, setReady] = createSignal(false);
    const [failure, setFailure] = createSignal("");
    // past STILL_CONNECTING_MS without an answer: a slow computer, said under the bar until it answers
    const [still, setStill] = createSignal(false);
    let frame: HTMLIFrameElement | undefined;
    let layer: HTMLDivElement | undefined;
    let generation = "";
    // the backup location window this frame's document asked for, answered on it
    const [chooser, setChooser] = createSignal<(ChooserRequest & { generation: string }) | null>(null);
    // still named while the window closes
    const choosingOn = createMemo<{ id: string; name: string }>((last) => chooser()?.computer ?? last, { id: computerId(), name: props.computerName });
    const choosingFor = createMemo<string | undefined>((last) => (chooser() ? chooser()!.target : last));
    // only this frame's own reload token reloads it: the shell keeps every
    // panel's token in one record, and any other panel's restart or update
    // must leave this document alone
    const reloadToken = createMemo(() => props.reload);
    createEffect(on(reloadToken, (reload) => {
        generation = crypto.randomUUID();
        const current = generation;
        setReady(false); setFailure(""); setStill(false);
        if (frame) frame.src = panelUrl(computerId(), panelId(), `?_r=${reload}&generation=${generation}`);
        const stillTimer = setTimeout(() => setStill(true), STILL_CONNECTING_MS);
        const timer = setTimeout(() => setFailure(t("panelView.didNotConnect")), GIVE_UP_MS);
        const settled = () => { clearTimeout(timer); clearTimeout(stillTimer); setStill(false); };
        const doc = createFrameDocument({
            computerId: computerId(),
            panelId: panelId(),
            panelKey: props.panelKey,
            generation: current,
            window: () => frame?.contentWindow,
            onReady: () => { settled(); setReady(true); setFailure(""); },
            onFailed: (message) => {
                settled();
                setFailure(message);
            },
            // the panel's list had no page to go back from: this frame's page goes back
            onSwipeBack: (data) => { if (frame && props.current) swipeFromFrame(frame, data as Parameters<typeof swipeFromFrame>[1]); },
            // frames can't vibrate; the shell plays it, if it is a kind it knows
            onHaptic: (kind) => { if (props.current) playHaptic(kind as Parameters<typeof playHaptic>[0]); },
            onPlaces: (places) => props.onPlaces(places),
            onFootColor: (color) => props.onFootColor(color),
            choosing: () => chooser() !== null,
            onChooseLocation: (request) => setChooser({ ...request, generation: current }),
            // only the panel in front of the person opens something over it
            onOpenLibrary: (id) => { if (props.current && props.open) props.onOpenLibrary(id); },
        });
        // the shell's Back leaves the panel's own places first; a new document has opened none yet
        props.backs.set(props.panelKey, (index) => {
            const message = index === undefined ? { type: PAGE_BACK_MESSAGE } : { type: GO_TO_PLACE_MESSAGE, index };
            frame?.contentWindow?.postMessage({ ...message, generation: current }, "*");
        });
        props.onPlaces(noPlaces());
        props.onFootColor(undefined);
        // a reloaded document asked nothing; its open window closes unanswered,
        // and a document that goes mid-swipe leaves its page where it was
        onCleanup(() => {
            if (frame) swipeFromFrame(frame, { phase: "cancel", dx: 0, velocity: 0 });
            settled(); setChooser(null); doc.close();
            props.backs.delete(props.panelKey); props.onPlaces(noPlaces()); props.onFootColor(undefined);
        });
    }));
    createEffect(on(failure, (message) => { if (message) props.failed(); }, { defer: true }));
    // mobile mode turning on or off reaches a frame already challenged
    createEffect(on(mobileMode, (mobile) => { if (mobile !== null) frame?.contentWindow?.postMessage({ type: MOBILE_MODE_MESSAGE, generation, mobile }, "*"); }, { defer: true }));
    // and so does a new theme, or animations or blur turned off
    createEffect(on(frameLook, (look) => { if (look !== null) frame?.contentWindow?.postMessage({ type: FRAME_LOOK_MESSAGE, generation, look }, "*"); }, { defer: true }));
    // the icon has flown to the middle; a panel that loads faster waits for it
    const [arrived, setArrived] = createSignal(false);
    const overlay = createMemo((): Overlay | null => {
        const restart = props.restart;
        if (restart) {
            return {
                label: restart.kind === "updating" ? t("panelView.updating") : t("panelView.restarting"),
                error: restart.kind === "failed" ? restart.message : undefined,
                errorTitle: t("panelView.restartFailed", { name: props.heading.name }),
                retryLabel: t("panelView.restart"),
                retry: props.retryRestart,
            };
        }
        if (ready() && arrived() && !failure()) return null;
        // a service that stopped may have been given up on: loading the page again doesn't start it
        const stopped = failure() ? props.heading.serviceError : undefined;
        return {
            label: t("panelView.connecting"),
            note: still() && !failure() ? t("panelView.stillConnecting") : undefined,
            // what the page made of its service's absence says nothing more
            error: stopped ? t("panelView.serviceStopped", { reason: stopped }) : failure() || undefined,
            errorTitle: t("panelView.loadFailed", { name: props.heading.name }),
            retryLabel: stopped ? t("panelView.restart") : t("panelView.reload"),
            retry: stopped ? props.retryRestart : props.retry,
        };
    });
    // still drawn while it leaves
    const shownOverlay = createMemo<Overlay>((last) => overlay() ?? last, { label: "" , errorTitle: "", retryLabel: "", retry: () => undefined });
    const [slow, setSlow] = createSignal(false);
    const opening = createMemo(() => overlay() !== null && !overlay()?.error && !props.restart && !slow());
    // before the icon's flight is measured: a bar drawn by then would be seen leaving
    createRenderEffect(on(opening, (now) => {
        props.onOpening(now);
        if (!now) return;
        const timer = setTimeout(() => setSlow(true), SLOW_OPEN_MS);
        onCleanup(() => clearTimeout(timer));
    }));
    onCleanup(() => props.onOpening(false));
    // What opened it is out of reach, so focus comes along: to the panel as
    // it opens, then into its page once that shows. Focus that is anywhere
    // else in view (a dialog, the bar) stays there.
    createEffect(on([() => props.current && props.open, () => overlay() === null], ([shown, painted]) => {
        if (!shown || !layer) return;
        const active = document.activeElement;
        const left = active?.closest("[data-panel-layer]");
        const free = !active || active === document.body || active === layer || active.closest("[inert], [hidden]") || (left && left !== layer);
        if (free) (painted ? frame : layer)?.focus({ preventScroll: true });
    }));
    return <div ref={layer} class={styles.panelLayer} classList={{ [styles.away]: !props.current }} data-panel-layer="" role="group" aria-label={props.heading.name} tabIndex={-1}>
        {/* data-loading: the loading screen still covers it (scripts that drive the app wait on this) */}
        <iframe ref={frame} data-panel-key={props.panelKey} data-loading={overlay() !== null ? "" : undefined} title={props.heading.name}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups" /* strings: iframe permissions */
            allow="clipboard-read; clipboard-write; microphone; camera; display-capture; publickey-credentials-get 'none'; publickey-credentials-create 'none'"
            onLoad={() => { frame?.contentWindow?.postMessage({ type: "paperboard:initialize", generation, ...requireFrameState(), pageBars: true }, "*"); }}
            class={`${styles.frame} ${motion.frame}`} classList={{ [styles.unpainted]: overlay() !== null, [motion.waiting]: overlay() !== null }} />
        <BackupLocationChooser computerId={choosingOn().id} computerName={choosingOn().name} panelId={panelId()} target={choosingFor()} panelName={props.heading.name} open={chooser() !== null} onDone={(result) => {
            const request = chooser();
            setChooser(null);
            if (request && request.generation === generation) request.answer(result);
        }} />
        <PaperPresence when={overlay()} enterClass="" exitClass={motion.leave}>
            <LoadingOverlay
                icon={props.heading.icon}
                from={takePanelLaunch(props.panelKey)}
                onArrived={() => setArrived(true)}
                label={shownOverlay().label}
                note={shownOverlay().note}
                error={shownOverlay().error}
                errorTitle={shownOverlay().errorTitle}
                retryLabel={shownOverlay().retryLabel}
                onRetry={() => shownOverlay().retry()}
            />
        </PaperPresence>
    </div>;
};

const PanelView: Component<PanelViewProps> = (props) => {
    const [usageOrder, setUsageOrder] = createSignal<string[]>([]);
    const currentKey = () => props.current;
    createEffect(on([() => props.openedPanels, currentKey], ([opened, current]) => setUsageOrder((prev) => recordUse(prev, opened, current))));
    // when each panel went out of view, and a clock to notice one has been away too long
    const [away, setAway] = createSignal<Record<string, number>>({});
    const [now, setNow] = createSignal(Date.now());
    createEffect(on([() => props.openedPanels, currentKey], ([opened, current]) => setAway((prev) => recordAway(prev, opened, current, Date.now()))));
    onMount(() => {
        const clock = setInterval(() => setNow(Date.now()), 60_000);
        onCleanup(() => clearInterval(clock));
    });
    // a page holding unsaved work stays loaded, however long it has been away
    const live = createMemo(() => {
        const kept = withoutIdle(liveKeys(props.openedPanels, usageOrder(), currentKey(), MAX_LIVE_IFRAMES), away(), currentKey(), now(), IDLE_UNLOAD_MS);
        for (const key of unsavedPanels()) if (props.openedPanels.includes(key)) kept.add(key);
        return kept;
    });
    return <PaperFlex fullWidth fullHeight background="surface-raised" flex={1} overflow="hidden" class={styles.area}>
        <For each={props.openedPanels}>{(key) => {
            const heading = props.panelHeading(key);
            return <Show when={live().has(key)}>
                <PanelFrame panelKey={key} heading={heading} computerName={props.computerName(key.split("::")[0])} current={key === currentKey()} open={props.open} reload={props.reloadTokens?.[key] || 0} retry={() => props.onReloadPanel?.(key)}
                    restart={props.restartStates?.[key]} retryRestart={() => props.onRestartPanel?.(key)} failed={() => props.onPanelFailed?.(key)}
                    onPlaces={(places) => props.onPlaces(key, places)} onFootColor={(color) => props.onFootColor?.(key, color)} backs={props.backs} onOpening={(opening) => props.onOpening(key, opening)}
                    onOpenLibrary={props.onOpenLibrary} />
            </Show>;
        }}</For>
    </PaperFlex>;
};
export default PanelView;
