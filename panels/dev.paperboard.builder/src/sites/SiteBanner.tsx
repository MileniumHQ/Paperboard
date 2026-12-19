// A site's card banner: its first page, drawn as a visitor sees it at a
// tablet's width and scaled down to the card. It is drawn live from the
// site, so it is never out of date, and is read again whenever the site is
// edited or what Blocks set on the page changes. Only a card on or near the
// screen is read and drawn, so a long list costs what a screenful does.
import { batch, createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js";
import { errorMessage } from "@mileniumhq/paperapi";
import { PaperFlex, PaperText } from "@mileniumhq/paperui";
import { createLatest, createStateSignal } from "@mileniumhq/paperui/headless";
import { PageLook } from "../canvas/look";
import { PageView, type PageSource } from "../canvas/render";
import { builderOn, type OpenSite } from "../editor";
import { SiteContext } from "../editor/client";
import { DEVICES } from "../shell/view";
import type { PageNode, SiteDocument, ValueData } from "../lib/contract";
import { t } from "../lang";
import type { PlacedSite } from "./state";
import styles from "./SiteBanner.module.css";

/** The width the page is laid out at before it is scaled down: a tablet's, so its words still show as words. */
const DRAWN_AT = DEVICES.find((device) => device.value === "tablet")!.width!;

/**
 * The banner of `site`'s card; nothing is asked of a site while `held`, and
 * it shows what it last did. `scroller` is the box the cards scroll in.
 */
export function SiteBanner(props: { site: PlacedSite; held: boolean; scroller: HTMLElement | undefined }) {
    // the home screen keys its cards on computer and id: neither changes for one banner
    const service = builderOn(props.site.computer);
    const place: OpenSite = { id: props.site.id, computer: props.site.computer, service };

    // on the screen or about to be: only then is the site read and drawn
    const [near, setNear] = createSignal(false);
    const asked = () => near() && !props.held;
    // drawn while near; a held card neither draws (its pictures would be asked for) nor lets go
    const [drawn, setDrawn] = createSignal(false);
    createEffect(on([near, () => props.held], ([now, held]) => held || setDrawn(now)));

    const [site, setSite] = createStateSignal<SiteDocument | undefined>(undefined);
    /** the save the site shown was read at, so coming back on screen reads it again only when it changed */
    let readAt: number | undefined;
    const [failed, setFailed] = createSignal<unknown>();
    const loads = createLatest();
    createEffect(
        on([asked, () => props.site.edited], ([ask, edited]) => {
            if (!ask) return loads.cancel();
            if (readAt === edited && !failed()) return;
            const current = loads();
            service.calls.loadSite({ site: props.site.id }).then(
                (loaded) => {
                    if (!current()) return;
                    readAt = loaded.edited;
                    batch(() => {
                        setFailed(undefined);
                        setSite(loaded.document);
                    });
                },
                (err: unknown) => current() && setFailed(err),
            );
        }),
    );

    const first = createMemo(() => site()?.pages[0]);
    const [values, setValues] = createStateSignal<Record<string, ValueData>>({});
    const valueReads = createLatest();
    createEffect(
        on([() => first()?.id, asked], ([id, ask], before) => {
            // another page's values are none of this one's; a card held or off screen keeps what it last showed
            if (id !== before?.[0]) setValues({});
            if (id === undefined || !ask) return valueReads.cancel();
            const current = valueReads();
            onCleanup(service.keyed.values.follow(id)((now) => setValues(now ?? {})));
            service.keyed.values.read(id).then(
                (now) => current() && setValues(now ?? {}),
                (err: unknown) => current() && setFailed(err),
            );
        }),
    );

    const nodes = createMemo(() => {
        const byId = new Map<string, PageNode>();
        const visit = (node: PageNode) => {
            byId.set(node.id, node);
            node.children?.forEach(visit);
        };
        const page = first();
        if (page) visit(page.root);
        return byId;
    });
    const source: PageSource = { editing: false, values, node: (id) => nodes().get(id) };

    // the page is drawn at DRAWN_AT and shrunk to the banner's width; a short one still fills its height
    const [box, setBox] = createSignal({ width: 0, height: 0 });
    const scale = () => box().width / DRAWN_AT;
    const measure = (banner: HTMLDivElement) => {
        const sized = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }));
        sized.observe(banner);
        onCleanup(() => sized.disconnect());
        // half a screen ahead of the box the cards scroll in, so a card is
        // drawn by the time it scrolls in; one far off lets its pictures go
        createEffect(
            on(
                () => props.scroller,
                (root) => {
                    if (!root) return;
                    const seen = new IntersectionObserver((entries) => setNear(entries.at(-1)!.isIntersecting), { root, rootMargin: "50%" });
                    seen.observe(banner);
                    onCleanup(() => seen.disconnect());
                },
            ),
        );
    };

    return (
        <div ref={measure} class={styles.banner}>
            <Show
                when={!failed()}
                fallback={
                    <PaperFlex fullWidth fullHeight align="center" justify="center" padding="normal">
                        <PaperText size={1} color="text-subtle" title={errorMessage(failed())}>
                            {t("home.bannerFailed")}
                        </PaperText>
                    </PaperFlex>
                }
            >
                <Show when={drawn() && site() && first()}>
                    {(page) => (
                        // a picture of the page: nothing in it is pressed, focused or read out
                        <div
                            class={styles.drawn}
                            inert
                            aria-hidden="true"
                            style={{ width: `${DRAWN_AT}px`, "min-height": scale() ? `${box().height / scale()}px` : undefined, transform: `scale(${scale()})` }}
                        >
                            <SiteContext.Provider value={place}>
                                <PageLook style={site()!.style}>
                                    <PageView source={source} root={page().root.id} />
                                </PageLook>
                            </SiteContext.Provider>
                        </div>
                    )}
                </Show>
            </Show>
        </div>
    );
}
