import {
    type Component,
    createEffect,
    createMemo,
    createSignal,
    on,
    onCleanup,
    onMount,
    Show,
} from "solid-js";
import {
    PaperFlex,
    PaperLayeredIcon,
    PaperPresence,
    type ThemeMode,
} from "@mileniumhq/paperui";
import {
    PANEL_LIBRARY_URL,
    type PanelItem,
    errorMessage,
} from "@mileniumhq/paperapi";
import type { InstalledPanelMedia } from "@mileniumhq/paperapi/internal";
import { logToMain } from "../../lib/shell";
import {
    libraryFramePhase,
    libraryFrameSrc,
    parseLibraryMessage,
    shellToLibrary,
} from "../../lib/libraryFrame";
import { takePanelLaunch } from "../../lib/panelLaunch";
import LoadingOverlay from "./LoadingOverlay";
import styles from "./frame.module.css";

// Bounded retry window: an embedded library answers the hello in
// milliseconds. Silence means the page never loaded (offline, blocked), and
// the shell shows a reload action instead of a blank frame.
const LIBRARY_CONNECT_TIMEOUT_MS = 10_000;
// Connected is not loaded: the library then reads its registry (bounded at
// 10s), any installed-panel media (bounded at 15s), and paints. This bound
// sits beyond that sum so a slow-but-live library is not mistaken for dead.
const LIBRARY_READY_TIMEOUT_MS = 30_000;

// a library still opening after this long gets its bar, and the way back on it
const SLOW_OPEN_MS = 2_000;

export interface LibraryFrameProps {
    /** the computer it installs to */
    computerId: string;
    /** it is opening and nothing else should show; not for long, however slow it is */
    onOpening: (opening: boolean) => void;
    /** Library tab is the selected tab; mounting is lazy on first activation. */
    active: boolean;
    theme: ThemeMode;
    /** Installed panels for the active computer (daemon facts, not registry). */
    installed: PanelItem[];
    onInstall: (panelId: string) => Promise<void>;
    onOpen: (panelId: string) => void;
    /** Reads an installed panel's icon and store listing from its own files. */
    loadMedia: (panelId: string, full: boolean) => Promise<InstalledPanelMedia>;
    /**
     * Bumped by the shell (the sidebar's Reload Library action) to fetch a
     * fresh library document. The iframe src carries it, so a bump reloads
     * through Solid instead of a DOM mutation that bypasses the framework.
     */
    reloadToken: number;
    /** Requests a fresh reload; the failure overlay's retry uses this too. */
    onReload: () => void;
    /** Overridable for tests/dev; defaults to the registry origin's /library/. */
    libraryUrl?: string;
}

const LibraryFrame: Component<LibraryFrameProps> = (props) => {
    const [mounted, setMounted] = createSignal(false);
    const [connected, setConnected] = createSignal(false);
    const [ready, setReady] = createSignal(false);
    const [readyCapable, setReadyCapable] = createSignal(false);
    const [failure, setFailure] = createSignal(false);
    let frame: HTMLIFrameElement | undefined;

    const phase = () =>
        libraryFramePhase({
            connected: connected(),
            ready: ready(),
            readyCapable: readyCapable(),
            failure: failure(),
        });

    // the icon has flown to the middle; a library that loads faster waits for it
    const [arrived, setArrived] = createSignal(false);
    const covered = () => phase() !== "ready" || !arrived();
    const [slow, setSlow] = createSignal(false);
    const opening = createMemo(() => props.active && covered() && phase() !== "failed" && !slow());
    createEffect(on(opening, (now) => {
        props.onOpening(now);
        if (!now) return;
        const timer = setTimeout(() => setSlow(true), SLOW_OPEN_MS);
        onCleanup(() => clearTimeout(timer));
    }));

    // VITE_PANEL_LIBRARY_URL lets `bun run dev` point at the library's own
    // dev server; production builds without it use the registry origin.
    const libraryUrl = () => {
        const url =
            props.libraryUrl ??
            import.meta.env.VITE_PANEL_LIBRARY_URL ??
            PANEL_LIBRARY_URL;
        return url.endsWith("/") ? url : `${url}/`;
    };
    const libraryOrigin = () =>
        new URL(libraryUrl(), window.location.href).origin;

    // What the library is told is installed, as plain data: posted only
    // when the list itself changed, not each time the shell's panel lists
    // are touched (another computer's refresh, the same list read again).
    const installedJson = createMemo(() => JSON.stringify(props.installed));
    const installed = createMemo((): PanelItem[] => JSON.parse(installedJson()));

    const reply = (message: unknown) => {
        frame?.contentWindow?.postMessage(message, libraryOrigin());
    };

    const handleInstall = async (requestId: string, panelId: string) => {
        try {
            await props.onInstall(panelId);
            reply(shellToLibrary.installResult({ requestId, panelId, ok: true }));
        } catch (err) {
            logToMain("error", `Panel library install failed for ${panelId}:`, err);
            reply(
                shellToLibrary.installResult({
                    requestId,
                    panelId,
                    ok: false,
                    error: errorMessage(err),
                }),
            );
        }
    };

    // Only installed panels on the active computer can be read: the library
    // names a panel id, never a path, and the files come from its manifest.
    const handleMedia = async (requestId: string, panelId: string, full: boolean) => {
        if (!props.installed.some((panel) => panel.id === panelId)) {
            reply(shellToLibrary.mediaResult({ requestId, panelId, ok: false, error: "not installed" }));
            return;
        }
        try {
            const media = await props.loadMedia(panelId, full);
            reply(shellToLibrary.mediaResult({ requestId, panelId, ok: true, media }));
        } catch (err) {
            logToMain("warn", `Panel library media unavailable for ${panelId}:`, err);
            reply(
                shellToLibrary.mediaResult({
                    requestId,
                    panelId,
                    ok: false,
                    error: errorMessage(err),
                }),
            );
        }
    };

    const receive = (event: MessageEvent) => {
        if (!frame?.contentWindow) return;
        const message = parseLibraryMessage(event, {
            sourceWindow: frame.contentWindow,
            origin: libraryOrigin(),
        });
        if (!message) return;
        if (message.type === "paperboard:library-hello") {
            setReadyCapable(message.ready);
            setConnected(true);
            setFailure(false);
            reply(shellToLibrary.connected(props.theme, installed()));
        } else if (message.type === "paperboard:library-ready") {
            // a late ready still clears a connect-then-silent failure
            setReady(true);
            setFailure(false);
        } else if (message.type === "paperboard:library-install") {
            void handleInstall(message.requestId, message.panelId);
        } else if (message.type === "paperboard:library-media") {
            void handleMedia(message.requestId, message.panelId, message.full);
        } else if (message.type === "paperboard:library-open") {
            props.onOpen(message.panelId);
        }
    };

    // Lazy mount: launching Paperboard must not load remote content the
    // user never opened. Once mounted the frame stays alive so library
    // state survives tab switches.
    createEffect(on(() => props.active, (active) => {
        if (active) setMounted(true);
    }));

    // A reload is a fresh document: drop the previous page's connection and
    // readiness so the loader covers the frame until the new library reports
    // in, instead of revealing a blank reloading page.
    createEffect(on(() => props.reloadToken, () => {
        setConnected(false);
        setReady(false);
        setReadyCapable(false);
        setFailure(false);
    }, { defer: true }));

    const active = () => mounted() && props.active;
    createEffect(on([active, connected, failure], ([shown, isConnected, failed]) => {
        if (!shown || isConnected || failed) return;
        const timer = setTimeout(
            () => setFailure(true),
            LIBRARY_CONNECT_TIMEOUT_MS,
        );
        onCleanup(() => clearTimeout(timer));
    }));

    // only a library that promised the ready signal can fail to send it;
    // a legacy library is revealed on connect and has nothing to wait on
    createEffect(on([active, connected, readyCapable, ready, failure], ([shown, isConnected, promised, isReady, failed]) => {
        if (!shown || !isConnected || !promised || isReady || failed) return;
        const timer = setTimeout(
            () => setFailure(true),
            LIBRARY_READY_TIMEOUT_MS,
        );
        onCleanup(() => clearTimeout(timer));
    }));

    // Installed facts are the daemon's; push every change so the library's
    // cards cannot go stale after an install/uninstall elsewhere. The theme
    // rides along so a settings change reaches the embedded page too.
    createEffect(on([installed, () => props.theme, connected], ([list, theme, isConnected]) => {
        if (!isConnected || !frame?.contentWindow) return;
        reply(shellToLibrary.installed(theme, list));
    }));

    onMount(() => {
        window.addEventListener("message", receive);
        onCleanup(() => window.removeEventListener("message", receive));
    });

    return (
        <PaperFlex
            direction="column"
            fullWidth
            fullHeight
            flex={1}
            overflow="hidden"
            class={styles.area}
        >
            <Show when={mounted()}>
                <iframe
                    ref={frame}
                    title="Panel Library"
                    src={libraryFrameSrc(libraryUrl(), props.reloadToken)}
                    sandbox="allow-scripts allow-same-origin allow-downloads"
                    class={styles.frame}
                    classList={{
                        [styles.away]: !props.active,
                        [styles.unpainted]: covered(),
                    }}
                />
            </Show>
            <Show when={mounted()}>
                <PaperPresence when={covered()} enterClass="" exitClass={styles.overlayLeave}>
                    <LoadingOverlay
                        icon={<PaperLayeredIcon dotted>add</PaperLayeredIcon>}
                        from={takePanelLaunch(`${props.computerId}::library`)}
                        onArrived={() => setArrived(true)}
                        label="Loading panel library…"
                        errorTitle="Couldn't load the panel library"
                        error={phase() === "failed" ? "The panel library didn't answer." : undefined}
                        retryLabel="Reload library"
                        onRetry={props.onReload}
                    />
                </PaperPresence>
            </Show>
        </PaperFlex>
    );
};

export default LibraryFrame;
