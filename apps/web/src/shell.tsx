import "@mileniumhq/paperui/style.css";
import "@mileniumhq/paperui/panel.css";
import "./main.css";
import {
    PaperBadge,
    PaperButton,
    PaperEmptyState,
    PaperFlex,
    PaperIcon,
    PaperLayeredIcon,
    PaperLoader,
    PaperPageBar,
    PaperProvider,
    PaperText,
    GO_TO_PLACE_EVENT,
    HOST_BARS_ATTRIBUTE,
    copyText,
    createPaperCompact,
    setPaperMobile,
    showError,
    showToast,
} from "@mileniumhq/paperui";
import { type Accessor, createMemo, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { render } from "solid-js/web";
import logo from "../../paperboard/assets/logo.svg?raw";
import { createHomeGesture } from "./home/gesture";
import { onEscape, Rising } from "./home/grid";
import { connect, HOME, SETTINGS, type Control, type Loss, type Opens, type PanelInfo, type Preferences } from "./link";
import { followProblems, PanelProblems } from "./problems";
import { changed, tidy, type Node, type Sent } from "./tree";
import { Turn } from "./turn";
import { View, ViewRoot } from "./view";
import { bytesOf, CONTROL, pack, packStream, STREAM, streamOf, textOf, VIEW, type Frame } from "./wire";
import { inWords, lang, readPanel, say } from "./words";

/** What's open again after the page was loaded in another language. */
const AGAIN = "again";

/** The page comes with the look it had when it was loaded. */
function look(preferences: Preferences) {
    const say = (name: string, value: string | false) => {
        if (value) document.documentElement.setAttribute(`data-paperui-${name}`, value);
        else document.documentElement.removeAttribute(`data-paperui-${name}`);
    };
    say("theme", preferences.darkMode !== "system" && preferences.darkMode);
    say("motion", !!preferences.disableAnimations && "reduced");
    say("blur", !!preferences.disableBlur && "off");
}

/** The versions before 1.0 are betas that go by their second number: 0.6.0 is "Beta 6", and 0.6.0-exp is "Beta 6 Exp". */
function versionLabel(version: string): string {
    const [, major, minor, patch, tags = ""] = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(version) ?? [];
    if (!major) return version;
    const number = [major === "0" ? "" : major, minor, patch === "0" ? "" : patch].filter(Boolean).join(".");
    const words = tags.split(/[-.]/).filter(Boolean).map((word) => (/\d/.test(word) ? word : word[0].toUpperCase() + word.slice(1)));
    return [major === "0" ? say("app", "beta", { version: number }) : number, ...words].join(" ");
}

interface Open {
    panel: PanelInfo;
    id: number;
    view: View;
    shown: { root?: Node };
    /** With what a panel sent, or why there won't be any more. */
    show: (root: Node | undefined) => void;
    lost: Accessor<Loss | undefined>;
    lose: (why: Loss) => void;
    /** What it shows, the same as it was sent. */
    sent?: unknown;
}

function Shell(way: Way) {
    const [panels, setPanels] = createStore<{ all: PanelInfo[] }>({ all: [] });
    const [icons, setIcons] = createStore<Record<string, string>>({});
    const [open, setOpen] = createSignal<Open>();
    /** Home's widgets, which are there whatever is open over them. */
    const [home, setHome] = createSignal<Open>();
    const [raised, setRaised] = createSignal(false);
    const [refused, setRefused] = createSignal<Extract<Control, { is: "refused" }>>();
    const [version, setVersion] = createSignal("");
    /** Those that were closed while something is being saved or fetched by them. */
    const leaving = new Map<number, Open>();
    const phone = createPaperCompact();
    /** The language that was chosen when this last heard of it. */
    let chosen: string | null | undefined;
    let base = 0;
    let views = 0;

    const link = connect(way.opens, way.pass, { control: onControl, frame: onFrame });
    const problems = followProblems(link, () => views++);

    function onControl(message: Control) {
        if (problems.control(message)) return;
        if (message.is === "welcome") {
            setVersion(versionLabel(message.version));
            const back = message.views === base;
            problems.restart(back);
            base = message.views;
            if (back) return all().forEach((own) => own.view.reconnected());
            for (const id of leaving.keys()) end(id);
            views = base;
            const was = open();
            if (was) show(was.panel);
            home()?.view.dispose();
            setHome();
        } else if (message.is === "preferences") {
            look(message.preferences);
            const language = message.preferences.language ?? null;
            if (chosen !== undefined && chosen !== language) {
                const id = open()?.panel.id;
                if (id) sessionStorage.setItem(AGAIN, id);
                location.reload();
            }
            chosen = language;
        } else if (message.is === "panels") {
            for (const { id, icon } of message.panels) if (icon && !icons[icon]) link.say({ is: "askIcon", panel: id });
            setPanels("all", reconcile(message.panels, { key: "id" }));
            const own = message.panels.find((panel) => panel.id === HOME);
            if (own && !home()) setHome(make(own));
            const again = message.panels.find((panel) => panel.id === sessionStorage.getItem(AGAIN));
            sessionStorage.removeItem(AGAIN);
            if (again && !open()) show(again);
        } else if (message.is === "icon") {
            const icon = panels.all.find((panel) => panel.id === message.panel)?.icon;
            if (icon) setIcons(icon, `data:image/png;base64,${message.data}`);
        } else if (message.is === "viewLost") {
            end(message.view);
            const own = all().find((own) => own.id === message.view);
            if (!own) return;
            own.lose(message.why);
            // The launcher works without its widgets
            if (own === home()) showError(say("app", `lost.${message.why.is}`, { panel: nameOf(own.panel) }), detail(message.why));
        } else if (message.is === "refused") {
            console.error(message.why);
            setRefused(message);
        }
    }

    function onFrame(frame: Frame) {
        if (problems.frame(frame)) return;
        const own = all().find((own) => own.id === frame.view);
        if (!own) return;
        const { view } = own;
        if (frame.kind === STREAM) return view.stream(...streamOf(frame));
        const message = readPanel(textOf(frame));
        if (view.files.hear(message)) return letGo();
        if (message.is === "show" || message.is === "change") {
            if (leaving.has(frame.view)) return;
            own.sent = message.is === "show" ? message.root : changed(own.sent, message.at, message.to);
            // The store writes in what it's given
            own.show(tidy(structuredClone(own.sent) as Sent));
        }
        else if (message.is === "screen") view.screen(message.stream).size(message.cols, message.rows, message.past);
        else if (message.is === "toast" && message.variant === "danger" && message.message) showError(message.title, message.message);
        else if (message.is === "toast") showToast({
                title: message.title,
                message: message.message || undefined,
                variant: message.variant,
                icon: message.icon || undefined,
                action: message.action ? { label: message.action[0], onClick: () => view.act(message.action[1], null) } : undefined,
            });
        else if (message.is === "picture") view.pictured(message.name, message.data);
        else if (message.is === "save") void view.save(message.file).then(letGo);
        else if (message.is === "leave") {
            way.leave();
        }
        else if (message.is === "copy") copyText(message.text);
        else if (message.is === "close") void close();
        else if (message.is === "open") {
            const panel = panels.all.find((panel) => panel.id === message.panel);
            const [on, offered] = message.with ?? [];
            const files = offered && view.files.takeBack(offered);
            if (!panel) return;
            const { view: opened } = show(panel, message.at);
            if (files) opened.act(on, opened.files.offer(files));
        }
        else if (message.is === "browse" && message.address.startsWith("https:")) window.open(message.address, "_blank", "noopener");
    }

    /** All that something may still come for. */
    const all = () => [open(), home(), ...leaving.values()].filter((own) => own !== undefined);

    /** `at` is a page of it. */
    function make(panel: PanelInfo, at = ""): Open {
        const id = views++;
        const view = new View({
            message: (message) => link.send(pack(VIEW, id, bytesOf(JSON.stringify(message)))),
            stream: (stream, bytes) => link.send(packStream(id, stream, bytes)),
        });
        const [shown, setShown] = createStore<{ root?: Node }>({});
        const [lost, lose] = createSignal<Loss>();
        link.send(pack(CONTROL, 0, bytesOf(JSON.stringify({ is: "openView", view: id, panel: panel.id, lang, at }))));
        return { panel, id, view, shown, show: (root) => setShown("root", reconcile(root, { key: "id" })), lost, lose };
    }

    function show(panel: PanelInfo, at?: string) {
        open()?.view.dispose();
        const made = make(panel, at);
        setOpen(made);
        return made;
    }

    /** Leaves what's open. It goes on behind until its files are where they should be. */
    function leave() {
        const now = open();
        if (!now) return;
        leaving.set(now.id, now);
        if (now.lost()) end(now.id);
        else {
            if (now.view.files.hasOffers) now.view.left();
            letGo();
        }
    }

    function letGo() {
        for (const [id, { view }] of leaving) {
            if (view.files.busy) continue;
            link.say({ is: "closeView", view: id });
            end(id);
        }
    }

    function end(id: number) {
        leaving.get(id)?.view.dispose();
        leaving.delete(id);
    }

    async function close() {
        const view = open()?.view;
        if (view?.leaving && !(await view.leaving())) return;
        if (view !== open()?.view) return;
        leave();
        setOpen();
    }

    // A closed page isn't waited for; one the browser only put aside comes back
    const gone = (event: PageTransitionEvent) => {
        if (event.persisted) return;
        for (const own of all()) if (!own.lost()) link.say({ is: "closeView", view: own.id });
    };
    // What's on its way ends with the page, so the browser asks first
    const ask = (event: BeforeUnloadEvent) => all().some(({ view }) => view.files.busy || view.files.unsaved) && event.preventDefault();
    addEventListener("pagehide", gone);
    addEventListener("beforeunload", ask);
    onCleanup(() => {
        removeEventListener("pagehide", gone);
        removeEventListener("beforeunload", ask);
    });

    const nameOf = (panel: PanelInfo) => (panel.id === SETTINGS ? say("app", "settings") : panel.id === HOME ? say("app", "home") : inWords(panel.name));
    const detail = (why: Loss) => (why.is === "failed" ? why.detail : undefined);
    // Settings is a dialog of its own, over Home
    const over = createMemo(() => open()?.panel.id === SETTINGS && !open()!.lost());
    const inPanel = createMemo(() => !!open() && !over() && !refused() && link.state() !== "connecting");
    /** A panel still comes over Home, or leaves it. */
    const [turning, setTurning] = createSignal(false);
    const isCovered = () => inPanel() && !turning();
    let launcher: HTMLElement | undefined;
    const waiting = <PaperLoader loaderStatus="indeterminate" size="large" centered delay={400} />;
    return (
        <>
            <Show when={link.state() !== "connecting" && !refused()}>
                <Home />
            </Show>
            <Turn page={inPanel() ? "panel" : undefined} depth={inPanel() ? 1 : 0} under={() => launcher} onTurning={setTurning}>
                <Show when={open()} keyed>
                    {(open) => (
                        <PaperFlex fullWidth fullHeight class={phone() ? "panel-page" : undefined}>
                            <Bar open={open} />
                            <Show
                                when={open.lost()}
                                fallback={
                                    <Show when={open.shown.root} fallback={waiting}>
                                        {(root) => <ViewRoot view={open.view} root={root()} />}
                                    </Show>
                                }
                            >
                                {(why) => (
                                    <PaperFlex flex center>
                                        <PaperEmptyState icon="error" title={say("app", `lost.${why().is}`, { panel: nameOf(open.panel) })} description={detail(why())}>
                                            <PaperButton variant="primary" onClick={() => show(open.panel)}>
                                                {say("app", "tryAgain")}
                                            </PaperButton>
                                        </PaperEmptyState>
                                    </PaperFlex>
                                )}
                            </Show>
                        </PaperFlex>
                    )}
                </Show>
            </Turn>
            <Switch>
                <Match when={refused()}>
                    {(refused) => (
                        <PaperFlex fullWidth fullHeight center>
                            <Show
                                when={refused().reason === "pass"}
                                fallback={<PaperEmptyState icon="error" title={say("app", "failed.title")} description={say("app", "failed.different")} />}
                            >
                                <PaperEmptyState icon="lock_clock" title={say("app", "expired.title")} description={say("app", "expired.body")} />
                            </Show>
                        </PaperFlex>
                    )}
                </Match>
                <Match when={link.state() === "connecting"}>{waiting}</Match>
                <Match when={over() && open()} keyed>
                    {(open) => (
                        <div class="over">
                            <Show when={open.shown.root}>{(root) => <ViewRoot view={open.view} root={root()} />}</Show>
                        </div>
                    )}
                </Match>
            </Switch>
        </>
    );

    /** Opens this place in Settings, once they're there. */
    function settings(at: string) {
        const own = panels.all.find((panel) => panel.id === SETTINGS);
        return own && show(own, at);
    }

    /** Names the panel, and where someone is in it. */
    function Bar(props: { open: Open }) {
        const all = () => (props.open.lost() ? [] : props.open.view.places[0]());
        // A first place named as the panel is (Drive's own folder) isn't said twice
        const unsaid = () => (all()[0]?.title() === nameOf(props.open.panel) && !all()[0].canBack() ? 1 : 0);
        const crumbs = createMemo(() => all().slice(unsaid()).map((place) => place.title()), [], { equals: (a, b) => a.join("\n") === b.join("\n") });
        const go = (index: number) => window.dispatchEvent(new CustomEvent(GO_TO_PLACE_EVENT, { detail: { index: unsaid() + index } }));
        const back = () => {
            // What's open in the panel hears it first
            if (props.open.lost() || window.dispatchEvent(new Event("paperboard:back", { cancelable: true }))) close();
        };
        return (
            <PaperPageBar
                class={phone() ? undefined : "bar"}
                dense={!phone()}
                slim={phone()}
                title={nameOf(props.open.panel)}
                crumbs={crumbs()}
                onSelectCrumb={go}
                canSelectCrumb={(index) => all().slice(unsaid() + index + 1).some((place) => place.canBack())}
                icon={props.open.panel.id === SETTINGS ? "settings" : <PaperIcon src={icons[props.open.panel.icon]} alt="" class="rounded" />}
                onBack={back}
            >
                <Show when={link.state() === "away"}>
                    <PaperBadge variant="warning">{say("app", "reconnecting")}</PaperBadge>
                </Show>
            </PaperPageBar>
        );
    }

    /** The panels, and Home's widgets, which rise over them. */
    function Home() {
        let front!: HTMLDivElement;
        let sheet!: HTMLDivElement;
        let start!: HTMLDivElement;
        let scroller: HTMLElement | undefined;
        const [arranged, setArranged] = createSignal(false);
        const [row, setRow] = createSignal(0);
        const isFree = () => !open() && !arranged();
        const rests = () => (problems.several() ? say("app", "disabledOn", { computer: problems.here() }) : say("app", "disabled"));
        const gesture = createHomeGesture({ raised, setRaised, enabled: isFree, launcher: () => start, home: () => scroller });
        onEscape(() => raised() && isFree(), () => setRaised(false));
        const rising = { phone, raised, seen: () => !isCovered(), setArranged, setScroller: (own: HTMLElement) => (scroller = own), setRow };
        // What the keyboard reaches is what's up
        const follow = (event: FocusEvent) => {
            if (arranged()) return;
            if (sheet.contains(event.target as HTMLElement)) setRaised(true);
            else if (front.contains(event.target as HTMLElement)) setRaised(false);
        };
        return (
            <main
                ref={launcher}
                class="home"
                classList={{ raised: raised() }}
                hidden={isCovered()}
                // Half of the first row can be seen
                style={{ "--home-peek": `calc(${row() / 2}px + env(safe-area-inset-bottom))` }}
                onFocusIn={follow}
                on:wheel={{ handleEvent: gesture.onWheel, passive: false }}
                onTouchStart={gesture.onTouchStart}
                onTouchMove={gesture.onTouchMove}
                onTouchEnd={gesture.onTouchEnd}
                onTouchCancel={gesture.onTouchEnd}
            >
                <div ref={front} class="front">
                    <div ref={start} class="start">
                        <div class="logo" innerHTML={logo} />
                        <div class="panels">
                            <For each={panels.all.filter((panel) => panel.id !== SETTINGS && panel.id !== HOME)}>
                                {(panel) => (
                                    <div class="place">
                                        <button
                                            type="button"
                                            class="panel"
                                            classList={{ resting: panel.disabled }}
                                            title={panel.disabled ? rests() : undefined}
                                            onClick={() => (panel.disabled ? settings(`enable/${panel.id}`) : show(panel))}
                                            onContextMenu={(event) => {
                                                event.preventDefault();
                                                const opened = settings(`menu/${panel.id}`);
                                                if (opened) opened.view.pointer = { x: event.clientX, y: event.clientY };
                                            }}
                                        >
                                            {/* Its picture is on its way, or it has none */}
                                            <PaperLayeredIcon src={icons[panel.icon]} class={panel.icon && !icons[panel.icon] ? "coming" : undefined}>
                                                dashboard
                                            </PaperLayeredIcon>
                                            <span class="name">
                                                <Show when={panel.disabled}>
                                                    <PaperIcon class="mark" label={say("app", "disabled")}>power_off</PaperIcon>
                                                </Show>
                                                <PaperText size={3} weight={600} breakWord>{nameOf(panel)}</PaperText>
                                            </span>
                                        </button>
                                        <span class="corner">
                                            <PanelProblems name={nameOf(panel)} problems={problems.of(panel.id)} several={problems.several()} onDismiss={problems.dismiss} onDeleteFiles={problems.deleteFiles} />
                                        </span>
                                    </div>
                                )}
                            </For>
                            <button type="button" class="panel" title={say("app", "library")} aria-label={say("app", "library")} onClick={() => settings("library")}>
                                <PaperLayeredIcon dotted>add</PaperLayeredIcon>
                            </button>
                        </div>
                    </div>
                    <div class="version">
                        <Show when={link.state() === "away"} fallback={<PaperText preset="hint">{say("app", "version", { version: version() })}</PaperText>}>
                            <PaperBadge variant="warning">{say("app", "reconnecting")}</PaperBadge>
                        </Show>
                    </div>
                    <Show when={panels.all.find((panel) => panel.id === SETTINGS)}>
                        {(settings) => (
                            <div class="settings">
                                <PanelProblems name={nameOf(settings())} problems={problems.of(SETTINGS)} several={problems.several()} onDismiss={problems.dismiss} onDeleteFiles={problems.deleteFiles} />
                                <PaperButton size="tiny" variant="text" onClick={() => show(settings())}>
                                    <PaperIcon>settings</PaperIcon>
                                    {say("app", "settings")}
                                </PaperButton>
                            </div>
                        )}
                    </Show>
                    <button type="button" class="peek" tabindex="-1" aria-hidden="true" onClick={() => setRaised(true)} />
                </div>
                <div ref={sheet} class="sheet">
                    <Rising.Provider value={rising}>
                        <Show when={home()} keyed>
                            {(home) => <Show when={!home.lost() && home.shown.root}>{(root) => <ViewRoot view={home.view} root={root()} />}</Show>}
                        </Show>
                    </Rising.Provider>
                </div>
                <div class="peek-fade" aria-hidden="true" />
            </main>
        );
    }
}

/** How the page reaches its computer. It's the same for as long as the page is there. */
export interface Way {
    opens: Opens;
    pass: string;
    /** Someone was signed out of this page. */
    leave(): void;
}

/** Paperboard, over any line to a computer: the page that a computer serves, or one of Paperboard Cloud's. */
export function show(way: Way, root: HTMLElement) {
    document.documentElement.lang = lang;
    // The bar over a panel names its pages too, so they have none of their own
    document.documentElement.setAttribute(HOST_BARS_ATTRIBUTE, "");
    // What a finger does instead of a mouse
    const touch = matchMedia("(hover: none) and (pointer: coarse)");
    setPaperMobile(touch.matches);
    touch.addEventListener("change", () => setPaperMobile(touch.matches));
    render(
        () => (
            <PaperProvider fullWidth fullHeight>
                <Shell {...way} />
            </PaperProvider>
        ),
        root,
    );
}
