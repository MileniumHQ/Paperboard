// Builder opens on its sites, like a documents app; opening one shows its
// editor: the top bar, then the library rail (with the site's pages), the
// canvas and the inspector side by side. Each region is filled by its own
// part (see README.md): src/sites/, src/shell/, src/library/, src/canvas/
// and src/inspector/. A site deleted or gone while it is open returns here.
// The editor needs a computer's screen: on a phone the panel says so instead.
import { createEffect, createMemo, createSignal, on, Show } from "solid-js";
import { PaperComputerAway, PaperDesktopOnly, PaperFlex, computerAway, sameData } from "@mileniumhq/paperui";
import "@mileniumhq/paperui/style.css";
import "@mileniumhq/paperui/panel.css";
import { Canvas } from "./canvas/Canvas";
import { builderOn, EditorProvider } from "./editor";
import { Inspector } from "./inspector/Inspector";
import { Library } from "./library/Library";
import { Preview } from "./preview/Preview";
import { Shell } from "./shell/Shell";
import { previewing } from "./shell/view";
import { SitesHome } from "./sites/SitesHome";
import { createSites, PANEL_NAME, type PlacedSite } from "./sites/state";
import { t } from "./lang";

export default function App() {
    return (
        <PaperDesktopOnly title={t("phone.title")} description={t("phone.description")}>
            <Sites />
        </PaperDesktopOnly>
    );
}

function Sites() {
    const sites = createSites();
    // the site as it was opened: one just made or copied is open before the
    // service's list, which arrives a moment later, shows it
    const [opened, setOpened] = createSignal<PlacedSite | null>(null);
    // whether the open site has been in the list, so that leaving it means
    // it was deleted rather than not announced yet
    let listed = false;
    const open = (site: PlacedSite) => {
        listed = false;
        setOpened(site);
    };
    // whether the open site is in the list: null while none is open, or
    // while its computer's service is starting and lists none of them
    const inList = () => {
        const site = opened();
        if (!site) return null;
        if (sites.find(site.key)) return true;
        const on = sites.computer(site.computer);
        return !on || on.state?.loaded ? false : null;
    };
    createEffect(
        on([opened, inList], ([site, present]) => {
            if (present) listed = true;
            // gone from the list once it was in it, or its computer is no longer paired
            else if (present === false && (listed || !sites.computer(site!.computer))) setOpened(null);
        }),
    );
    // its computer is away: the site stays as it was last seen, and nothing in it can be pressed
    const why = createMemo(() => {
        const site = opened();
        return site ? computerAway(sites.computer(site.computer), PANEL_NAME) : null;
    }, null, { equals: sameData });

    return (
        <Show when={opened()?.key} keyed fallback={<SitesHome sites={sites} onOpen={open} />}>
            {(key) => {
                const first = opened()!;
                const site = createMemo<PlacedSite>((last) => sites.find(key) ?? last, first);
                // a key is one site on one computer: neither changes while it is open
                const place = { id: first.id, computer: first.computer, service: builderOn(first.computer) };
                const home = () => setOpened(null);
                return (
                    <PaperComputerAway why={why()} leave={{ label: t("home.allSites"), onClick: home }}>
                        <EditorProvider site={place} edited={site().edited} away={why() !== null}>
                            <Shell site={site()} several={sites.several()} away={why() !== null} onRename={(name) => sites.rename(site(), name)} onHome={home}>
                                <Show when={!previewing()} fallback={<Preview />}>
                                    <PaperFlex direction="row" flex minHeight={0}>
                                        <PaperFlex role="region" aria-label={t("regions.library")} direction="column" shrink={0}>
                                            <Library />
                                        </PaperFlex>
                                        <PaperFlex role="main" aria-label={t("regions.canvas")} direction="column" flex minWidth={0}>
                                            <Canvas />
                                        </PaperFlex>
                                        <PaperFlex role="region" aria-label={t("regions.inspector")} direction="column" width="card-min" shrink={0}>
                                            <Inspector />
                                        </PaperFlex>
                                    </PaperFlex>
                                </Show>
                            </Shell>
                        </EditorProvider>
                    </PaperComputerAway>
                );
            }}
        </Show>
    );
}
