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
    showError,
    showToast,
} from "@mileniumhq/paperui";
import { createMemo, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { render } from "solid-js/web";
import logo from "../../app/assets/logo.svg?raw";
import { connect, SETTINGS, type Control, type Loss, type PanelInfo, type Preferences } from "./link";
import { followProblems, PanelProblems } from "./problems";
import { changed, tidy, type Node, type Sent } from "./tree";
import { View, ViewRoot } from "./view";
import { bytesOf, CONTROL, pack, packStream, STREAM, streamOf, textOf, VIEW, type Frame } from "./wire";
import { lang, readPanel, say } from "./words";

const PASS = "pass";

/** The pass comes behind the address's #, which no server sees, and is taken out of the address bar. */
function takePass(): string {
    const given = location.hash.slice(1);
    if (given) {
        sessionStorage.setItem(PASS, given);
        history.replaceState(null, "", location.pathname);
    }
    return sessionStorage.getItem(PASS) ?? "";
}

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
}

function Shell() {
    const [panels, setPanels] = createSignal<PanelInfo[]>([]);
    const [icons, setIcons] = createStore<Record<string, string>>({});
    const [open, setOpen] = createSignal<Open>();
    const [shown, setShown] = createStore<{ root?: Node }>({});
    /** The same as it was sent. */
    let sent: unknown;
    const [lost, setLost] = createSignal<Loss>();
    const [refused, setRefused] = createSignal<Extract<Control, { is: "refused" }>>();
    const [version, setVersion] = createSignal("");
    /** Those that were closed while something is being saved or fetched by them. */
    const leaving = new Map<number, View>();
    const phone = createPaperCompact();
    /** The language that was chosen when this last heard of it. */
    let chosen: string | null | undefined;
    let base = 0;
    let views = 0;

    const link = connect(`${location.origin.replace("http", "ws")}/connect`, takePass(), { control: onControl, frame: onFrame });
    const problems = followProblems(link, () => views++);

    function onControl(message: Control) {
        if (problems.control(message)) return;
        if (message.is === "welcome") {
            setVersion(versionLabel(message.version));
            const back = message.views === base;
            problems.restart(back);
            base = message.views;
            if (back) return [open()?.view, ...leaving.values()].forEach((view) => view?.reconnected());
            for (const id of leaving.keys()) end(id);
            views = base;
            const was = open();
            if (was) show(was.panel);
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
            setPanels(message.panels);
            const again = message.panels.find((panel) => panel.id === sessionStorage.getItem(AGAIN));
            sessionStorage.removeItem(AGAIN);
            if (again && !open()) show(again);
        } else if (message.is === "icon") {
            const icon = panels().find((panel) => panel.id === message.panel)?.icon;
            if (icon) setIcons(icon, `data:image/png;base64,${message.data}`);
        } else if (message.is === "viewLost") {
            end(message.view);
            if (message.view !== open()?.id) return;
            setLost(message.why);
        } else if (message.is === "refused") {
            console.error(message.why);
            setRefused(message);
        }
    }

    function onFrame(frame: Frame) {
        if (problems.frame(frame)) return;
        const view = leaving.get(frame.view) ?? (frame.view === open()?.id ? open()?.view : undefined);
        if (!view) return;
        if (frame.kind === STREAM) return view.stream(...streamOf(frame));
        const message = readPanel(textOf(frame));
        if (view.files.hear(message)) return letGo();
        if (message.is === "show" || message.is === "change") {
            if (leaving.has(frame.view)) return;
            sent = message.is === "show" ? message.root : changed(sent, message.at, message.to);
            // The store writes in what it's given
            setShown("root", reconcile(tidy(structuredClone(sent) as Sent), { key: "id" }));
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
            sessionStorage.removeItem(PASS);
            location.reload();
        }
        else if (message.is === "copy") copyText(message.text);
        else if (message.is === "close") void close();
        else if (message.is === "browse" && message.address.startsWith("https:")) window.open(message.address, "_blank", "noopener");
    }

    function show(panel: PanelInfo) {
        open()?.view.dispose();
        const id = views++;
        const view = new View({
            message: (message) => link.send(pack(VIEW, id, bytesOf(JSON.stringify(message)))),
            stream: (stream, bytes) => link.send(packStream(id, stream, bytes)),
        });
        setLost();
        setShown("root", undefined);
        setOpen({ panel, id, view });
        link.send(pack(CONTROL, 0, bytesOf(JSON.stringify({ is: "openView", view: id, panel: panel.id, lang }))));
    }

    /** Leaves what's open. It goes on behind until its files are where they should be. */
    function leave() {
        const now = open();
        if (!now) return;
        leaving.set(now.id, now.view);
        if (lost()) end(now.id);
        else letGo();
    }

    function letGo() {
        for (const [id, view] of leaving) {
            if (view.files.busy) continue;
            link.say({ is: "closeView", view: id });
            end(id);
        }
    }

    function end(id: number) {
        leaving.get(id)?.dispose();
        leaving.delete(id);
    }

    async function close() {
        const view = open()?.view;
        if (view?.leaving && !(await view.leaving())) return;
        if (view !== open()?.view) return;
        leave();
        setOpen();
        setShown("root", undefined);
    }

    // A closed page isn't waited for; one the browser only put aside comes back
    const gone = (event: PageTransitionEvent) => {
        if (event.persisted) return;
        for (const id of [lost() ? undefined : open()?.id, ...leaving.keys()]) if (id !== undefined) link.say({ is: "closeView", view: id });
    };
    // What's on its way ends with the page, so the browser asks first
    const ask = (event: BeforeUnloadEvent) => [open()?.view, ...leaving.values()].some((view) => view?.files.busy || view?.files.unsaved) && event.preventDefault();
    addEventListener("pagehide", gone);
    addEventListener("beforeunload", ask);
    onCleanup(() => {
        removeEventListener("pagehide", gone);
        removeEventListener("beforeunload", ask);
    });

    const nameOf = (panel: PanelInfo) => (panel.id === SETTINGS ? say("app", "settings") : panel.name);
    const detail = (why: Loss) => (why.is === "failed" ? why.detail : undefined);
    // Settings is a dialog of its own, over Home
    const over = createMemo(() => open()?.panel.id === SETTINGS && !lost());
    const waiting = <PaperLoader loaderStatus="indeterminate" size="large" centered delay={400} />;
    return (
        <Switch
            fallback={
                <>
                    <Home />
                    <Show when={open()} keyed>
                        {(open) => (
                            <div class="over">
                                <Show when={shown.root}>{(root) => <ViewRoot view={open.view} root={root()} />}</Show>
                            </div>
                        )}
                    </Show>
                </>
            }
        >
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
            <Match when={!over() && open()} keyed>
                {(open) => (
                    <PaperFlex fullWidth fullHeight>
                        <Bar open={open} />
                        <Show
                            when={lost()}
                            fallback={
                                <Show when={shown.root} fallback={waiting}>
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
            </Match>
        </Switch>
    );

    /** Names the panel, and where someone is in it. */
    function Bar(props: { open: Open }) {
        const all = () => (lost() ? [] : props.open.view.places[0]());
        // A first place named as the panel is (Drive's own folder) isn't said twice
        const unsaid = () => (all()[0]?.title() === nameOf(props.open.panel) && !all()[0].canBack() ? 1 : 0);
        const crumbs = createMemo(() => all().slice(unsaid()).map((place) => place.title()), [], { equals: (a, b) => a.join("\n") === b.join("\n") });
        const go = (index: number) => window.dispatchEvent(new CustomEvent(GO_TO_PLACE_EVENT, { detail: { index: unsaid() + index } }));
        const back = () => {
            // What's open in the panel hears it first
            if (lost() || window.dispatchEvent(new Event("paperboard:back", { cancelable: true }))) close();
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

    function Home() {
        return (
            <main class="home">
                <div class="start">
                    <div class="logo" innerHTML={logo} />
                    <div class="panels">
                        <For each={panels().filter((panel) => panel.id !== SETTINGS)}>
                            {(panel) => (
                                <div class="place">
                                    <button type="button" class="panel" onClick={() => show(panel)}>
                                        {/* Its picture is on its way, or it has none */}
                                        <PaperLayeredIcon src={icons[panel.icon]} class={panel.icon && !icons[panel.icon] ? "coming" : undefined}>
                                            dashboard
                                        </PaperLayeredIcon>
                                        <PaperText weight={700} breakWord class="name">{panel.name}</PaperText>
                                    </button>
                                    <span class="corner">
                                        <PanelProblems name={panel.name} problems={problems.of(panel.id)} several={problems.several()} onDismiss={problems.dismiss} />
                                    </span>
                                </div>
                            )}
                        </For>
                    </div>
                </div>
                <div class="version">
                    <Show when={link.state() === "away"} fallback={<PaperText preset="hint">{say("app", "version", { version: version() })}</PaperText>}>
                        <PaperBadge variant="warning">{say("app", "reconnecting")}</PaperBadge>
                    </Show>
                </div>
                <Show when={panels().find((panel) => panel.id === SETTINGS)}>
                    {(settings) => (
                        <div class="settings">
                            <PaperButton size="tiny" variant="text" onClick={() => show(settings())}>
                                <PaperIcon>settings</PaperIcon>
                                {say("app", "settings")}
                            </PaperButton>
                        </div>
                    )}
                </Show>
            </main>
        );
    }
}

const root = document.getElementById("app");
if (!root) throw new Error("the page has no #app");
document.documentElement.lang = lang;
// The bar over a panel names its pages too, so they have none of their own
document.documentElement.setAttribute(HOST_BARS_ATTRIBUTE, "");
render(
    () => (
        <PaperProvider fullWidth fullHeight>
            <Shell />
        </PaperProvider>
    ),
    root,
);
