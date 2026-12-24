import "@mileniumhq/paperui/style.css";
import "@mileniumhq/paperui/panel.css";
import "./main.css";
import {
    PaperBadge,
    PaperButton,
    PaperEmptyState,
    PaperFlex,
    PaperIcon,
    PaperLoader,
    PaperProvider,
    PaperText,
    copyText,
    showToast,
} from "@mileniumhq/paperui";
import { createSignal, For, Match, onCleanup, Show, Switch } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { render } from "solid-js/web";
import logo from "../../app/assets/logo.svg?raw";
import { connect, SETTINGS, type Control, type Loss, type PanelInfo } from "./link";
import { tidy, type Node } from "./tree";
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
    const [lost, setLost] = createSignal<Loss>();
    const [refused, setRefused] = createSignal<Extract<Control, { is: "refused" }>>();
    const [version, setVersion] = createSignal("");
    /** Those that were closed while something is being saved or fetched by them. */
    const leaving = new Map<number, View>();
    let base = 0;
    let views = 0;

    const link = connect(`${location.origin.replace("http", "ws")}/connect`, takePass(), { control: onControl, frame: onFrame });

    function onControl(message: Control) {
        if (message.is === "welcome") {
            setVersion(message.version.replace(".0-", "-"));
            const back = message.views === base;
            base = message.views;
            if (back) return [open()?.view, ...leaving.values()].forEach((view) => view?.reconnected());
            for (const id of leaving.keys()) end(id);
            views = base;
            const was = open();
            if (was) show(was.panel);
        } else if (message.is === "panels") {
            for (const { id, icon } of message.panels) if (icon && !icons[icon]) link.say({ is: "askIcon", panel: id });
            setPanels(message.panels);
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
        const view = leaving.get(frame.view) ?? (frame.view === open()?.id ? open()?.view : undefined);
        if (!view) return;
        if (frame.kind === STREAM) return view.stream(...streamOf(frame));
        const message = readPanel(textOf(frame));
        if (view.files.hear(message)) return letGo();
        if (message.is === "show") leaving.has(frame.view) || setShown("root", reconcile(tidy(message.root), { key: "id" }));
        else if (message.is === "screen") view.screen(message.stream).size(message.cols, message.rows, message.past);
        else if (message.is === "toast") showToast({ title: message.title, message: message.message || undefined, variant: message.variant });
        else if (message.is === "picture") view.pictured(message.name, message.data);
        else if (message.is === "save") void view.save(message.file).then(letGo);
        else if (message.is === "copy") copyText(message.text);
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

    function close() {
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
    const icon = (panel: PanelInfo) => panel.id === SETTINGS ? <PaperIcon symbol="settings" /> : <Show when={icons[panel.icon]}>{(picture) => <img src={picture()} alt="" />}</Show>;
    const detail = (why: Loss) => (why.is === "failed" ? why.detail : undefined);
    const waiting = <PaperLoader loaderStatus="indeterminate" size="large" centered delay={400} />;
    return (
        <Switch fallback={<Home />}>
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
            <Match when={open()} keyed>
                {(open) => (
                    <PaperFlex fullWidth fullHeight>
                        <header class="bar">
                            <PaperButton size="tiny" icon title={say("app", "back")} aria-label={say("app", "back")} onClick={close}>
                                <PaperIcon symbol="arrow_back" />
                            </PaperButton>
                            {icon(open.panel)}
                            <PaperText size={2} weight={700}>
                                {nameOf(open.panel)}
                            </PaperText>
                            <Show when={link.state() === "away"}>
                                <PaperBadge variant="warning">{say("app", "reconnecting")}</PaperBadge>
                            </Show>
                        </header>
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

    function Home() {
        return (
            <main class="home">
                <div class="logo" innerHTML={logo} />
                <div class="panels">
                    <For each={panels().filter((panel) => panel.id !== SETTINGS)}>
                        {(panel) => (
                            <button type="button" class="panel" onClick={() => show(panel)}>
                                {icon(panel)}
                                {panel.name}
                            </button>
                        )}
                    </For>
                </div>
                <footer>
                    <Show when={link.state() === "away"} fallback={<PaperText size={2} color="text-subtle">{say("app", "version", { version: version() })}</PaperText>}>
                        <PaperBadge variant="warning">{say("app", "reconnecting")}</PaperBadge>
                    </Show>
                    <Show when={panels().find((panel) => panel.id === SETTINGS)}>
                        {(settings) => (
                            <PaperButton size="tiny" variant="text" onClick={() => show(settings())}>
                                <PaperIcon symbol="settings" />
                                {say("app", "settings")}
                            </PaperButton>
                        )}
                    </Show>
                </footer>
            </main>
        );
    }
}

const root = document.getElementById("app");
if (!root) throw new Error("the page has no #app");
document.documentElement.lang = lang;
render(
    () => (
        <PaperProvider fullWidth fullHeight>
            <Shell />
        </PaperProvider>
    ),
    root,
);
