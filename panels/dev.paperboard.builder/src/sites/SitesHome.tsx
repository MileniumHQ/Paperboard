// The first thing Builder shows: every site as a card, newest edit first,
// where it is, and a way to make another.
import { createSignal, For, onCleanup, Show } from "solid-js";
import {
    PaperBadge,
    PaperButton,
    PaperComputerNotes,
    PaperContextMenu,
    PaperContextMenuItem,
    PaperEffect,
    PaperEmptyState,
    PaperFlex,
    PaperIcon,
    PaperLoader,
    PaperMediaCard,
    PaperMediaCardGroup,
    PaperPage,
    PaperPageHeader,
    PaperSeparator,
    computerNotes,
    createAction,
    useContextMenuState,
    type PaperComputerNotesProps,
} from "@mileniumhq/paperui";
import { SiteBanner } from "./SiteBanner";
import { DeleteSiteModal, NewSiteModal, RenameSiteModal } from "./SiteDialogs";
import { createRunsOn, editedText, PANEL_NAME, type BuilderComputer, type PlacedSite, type SitesState } from "./state";
import { t } from "../lang";

export function SitesHome(props: { sites: SitesState; onOpen: (site: PlacedSite) => void }) {
    // what fails is a toast, which closes once the same thing goes through; one copy at a time
    const copying = createAction();
    const duplicate = (site: PlacedSite) => void copying.run(t("home.copyFailed"), async () => { await props.sites.duplicate(site); });
    const [creating, setCreating] = createSignal(false);
    const runsOn = createRunsOn(props.sites);
    const unlisted = (): PaperComputerNotesProps<BuilderComputer> => ({
        computers: props.sites.computers(),
        panel: PANEL_NAME,
        what: t("home.computerNotesWhat"),
        listed: (computer) => Boolean(computer.state?.sites.length),
    });

    const menu = useContextMenuState("below-right");
    /** the box the cards scroll in: a card is drawn as it comes near it */
    const [scroller, setScroller] = createSignal<HTMLElement>();
    const [menuFor, setMenuFor] = createSignal<PlacedSite | null>(null);
    const [renaming, setRenaming] = createSignal<PlacedSite | null>(null);
    const [deleting, setDeleting] = createSignal<PlacedSite | null>(null);
    const fromMenu = (act: (site: PlacedSite) => void) => () => {
        const site = menuFor();
        menu.close();
        if (site) act(site);
    };

    // the time each card says it was edited is read again each minute
    const [now, setNow] = createSignal(Date.now());
    const clock = setInterval(() => setNow(Date.now()), 60_000);
    onCleanup(() => clearInterval(clock));

    // a computer that hasn't answered yet may have some
    const asking = () => props.sites.computers().some((computer) => computer.status === "connecting" && !computer.error && !computer.state);
    // shown as last seen: nothing is asked of it until its computer says it is so
    const held = (site: PlacedSite) => site.away || site.unconfirmed;
    // the menu's site, held or gone
    const menuHeld = () => {
        const site = menuFor();
        return !site || held(site);
    };
    const emptyShown = () => props.sites.list().length === 0 && !asking() && runsOn.runsOn() !== undefined && computerNotes(unlisted()).length === 0;

    const newSite = () => (
        <PaperEffect variant="success">
            <PaperButton variant="success" disabled={runsOn.runsOn() === undefined} onClick={() => setCreating(true)}>
                <PaperIcon>add</PaperIcon>
                {t("home.newSite")}
            </PaperButton>
        </PaperEffect>
    );

    return (
        <PaperFlex ref={setScroller} fullWidth fullHeight overflowY="auto">
            <PaperPage width="wide">
                <PaperPageHeader icon="web" title={t("home.title")}>
                    {/* an empty page offers this in its empty state instead */}
                    <Show when={props.sites.list().length > 0 || (!asking() && !emptyShown())}>{newSite()}</Show>
                </PaperPageHeader>
                <PaperComputerNotes {...unlisted()} />
                <Show when={props.sites.loaded()} fallback={<PaperLoader loaderStatus="indeterminate" label={t("home.loading")} />}>
                    <Show
                        when={props.sites.list().length > 0}
                        fallback={
                            // an unreachable computer that may have some is not empty
                            <Show when={emptyShown()}>
                                <PaperEmptyState icon="web" title={t("home.emptyTitle")} description={t("home.emptyDescription")}>
                                    {newSite()}
                                </PaperEmptyState>
                            </Show>
                        }
                    >
                        <PaperMediaCardGroup minCardWidth="card-min">
                            <For each={props.sites.list()}>
                                {(site) => (
                                    <PaperMediaCard
                                        effect={false}
                                        // a broken site can't be drawn: it says so with its icon instead
                                        banner={site.error === undefined ? <SiteBanner site={site} held={held(site)} scroller={scroller()} /> : undefined}
                                        icon={site.error === undefined ? undefined : "error"}
                                        // with one computer, nothing says which one anything is on
                                        overline={props.sites.several() ? site.computerName : undefined}
                                        overlineIcon={<PaperIcon symbol={site.computerIcon} />}
                                        // as it was last seen: nothing can be asked of it until its computer is back
                                        disabled={held(site)}
                                        interactive={!held(site) && site.error === undefined}
                                        title={site.name}
                                        subtitle={editedText(site.edited, now())}
                                        description={site.error}
                                        badge={
                                            <Show when={!held(site)} fallback={<PaperBadge>{site.away ? t("home.unreachable") : t("home.connecting")}</PaperBadge>}>
                                                {site.error === undefined ? undefined : <PaperBadge variant="danger">{t("home.notLoaded")}</PaperBadge>}
                                            </Show>
                                        }
                                        onClick={() => {
                                            if (!held(site) && site.error === undefined) props.onOpen(site);
                                        }}
                                        footerRight={
                                            <PaperButton
                                                icon
                                                variant="text"
                                                disabled={held(site)}
                                                title={t("home.more")}
                                                aria-label={t("home.moreFor", { name: site.name })}
                                                onClick={(e) => {
                                                    setMenuFor(site);
                                                    menu.openBelow(e, { align: "right" });
                                                }}
                                            >
                                                <PaperIcon>more_vert</PaperIcon>
                                            </PaperButton>
                                        }
                                    />
                                )}
                            </For>
                        </PaperMediaCardGroup>
                    </Show>
                </Show>
            </PaperPage>
            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={menu.close}>
                <PaperContextMenuItem icon="open_in_new" disabled={menuHeld() || menuFor()?.error !== undefined} onClick={fromMenu(props.onOpen)}>{t("home.open")}</PaperContextMenuItem>
                <PaperContextMenuItem icon="edit" disabled={menuHeld() || menuFor()?.error !== undefined} onClick={fromMenu(setRenaming)}>{t("sites.rename")}</PaperContextMenuItem>
                <PaperContextMenuItem icon="file_copy" disabled={copying.busy() || menuHeld() || menuFor()?.error !== undefined} onClick={fromMenu(duplicate)}>
                    {t("home.makeCopy")}
                </PaperContextMenuItem>
                <PaperSeparator role="separator" />
                <PaperContextMenuItem icon="delete" danger disabled={menuHeld()} onClick={fromMenu(setDeleting)}>{t("sites.delete")}</PaperContextMenuItem>
            </PaperContextMenu>
            <NewSiteModal open={creating()} sites={props.sites} runsOn={runsOn} onCreated={props.onOpen} onClose={() => setCreating(false)} />
            <RenameSiteModal site={renaming()} onRename={props.sites.rename} onClose={() => setRenaming(null)} />
            <DeleteSiteModal site={deleting()} onDelete={props.sites.remove} onClose={() => setDeleting(null)} />
        </PaperFlex>
    );
}
