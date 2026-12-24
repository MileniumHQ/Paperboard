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
import { bytesOf, CONTROL, jsonOf, pack, packStream, STREAM, streamOf, VIEW, type Frame } from "./wire";
import { lang, say } from "./words";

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
    let base = 0;
    let views = 0;

    const link = connect(`${location.origin.replace("http", "ws")}/connect`, takePass(), { control: onControl, frame: onFrame });

    function onControl(message: Control) {
        if (message.is === "welcome") {
            setVersion(message.version.replace(".0-", "-"));
            const back = message.views === base;
            base = message.views;
            if (back) return open()?.view.reconnected();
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
            if (message.view !== open()?.id) return;
            setLost(message.why);
        } else if (message.is === "refused") {
            console.error(message.why);
            setRefused(message);
        }
    }

    function onFrame(frame: Frame) {
        const now = open();
        if (frame.view !== now?.id) return;
        if (frame.kind === STREAM) return now.view.stream(...streamOf(frame));
        const message = jsonOf(frame);
        if (now.view.files.hear(message)) return;
        if (message.is === "show") setShown("root", reconcile(tidy(message.root), { key: "id" }));
        else if (message.is === "screen") now.view.screen(message.stream).size(message.cols, message.rows, message.past);
        else if (message.is === "toast") showToast({ title: message.title, message: message.message || undefined, variant: message.variant });
        else if (message.is === "picture") now.view.pictured(message.name, message.data);
        else if (message.is === "save") void now.view.save(message.file);
        else if (message.is === "copy") copyText(message.text);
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

    function tellClosed() {
        const now = open();
        if (now && !lost()) link.say({ is: "closeView", view: now.id });
    }

    function close() {
        const now = open();
        if (!now) return;
        tellClosed();
        now.view.dispose();
        setOpen();
        setShown("root", undefined);
    }

    // A closed page isn't waited for; one the browser only put aside comes back
    const leave = (event: PageTransitionEvent) => event.persisted || tellClosed();
    addEventListener("pagehide", leave);
    onCleanup(() => removeEventListener("pagehide", leave));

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
