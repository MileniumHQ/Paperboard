// A site's card banner: its first page, drawn as a visitor sees it at a
// tablet's width and scaled down to the card. It is drawn live from the
// site, so it is never out of date, and is read again whenever the site is
// edited or what Blocks set on the page changes.
import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js";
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

/** The banner of `site`'s card; nothing is asked of a site while `held`. */
export function SiteBanner(props: { site: PlacedSite; held: boolean }) {
    const service = builderOn(props.site.computer);
    const place: OpenSite = { id: props.site.id, computer: props.site.computer, service };

    const [site, setSite] = createStateSignal<SiteDocument | undefined>(undefined);
    const [failed, setFailed] = createSignal<unknown>();
    const loads = createLatest();
    createEffect(
        on([() => props.held, () => props.site.edited], ([held]) => {
            if (held) return loads.cancel();
            const current = loads();
            service.calls.loadSite({ site: props.site.id }).then(
                (loaded) => {
                    if (!current()) return;
                    setFailed(undefined);
                    setSite(loaded);
                },
                (err: unknown) => current() && setFailed(err),
            );
        }),
    );

    const first = createMemo(() => site()?.pages[0]);
    const [values, setValues] = createStateSignal<Record<string, ValueData>>({});
    const valueReads = createLatest();
    createEffect(
        on([() => first()?.id, () => props.held], ([id, held]) => {
            setValues({});
            if (id === undefined || held) return valueReads.cancel();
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
        const observer = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }));
        observer.observe(banner);
        onCleanup(() => observer.disconnect());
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
                <Show when={site() && first()}>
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
