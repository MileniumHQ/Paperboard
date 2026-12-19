import { isDeepStrictEqual } from "node:util";
import { config, files, KeyedQueue, LimitedQueue, SerialQueue, shape, type ContractContext, type Infer } from "@mileniumhq/paperapi";
import { t } from "../lang";
import { builderContract, MAX_SITE_NAME, PANEL_ID, siteDocument, type PageDocument, type SiteDocument, type SiteSummary, type ValueData } from "../lib/contract";
import { createSite } from "../lib/document";
import { buttonEvents, validateDocument } from "./document";

// Each site is one file: its name, its document (its look and every page)
// and what Blocks set each page's values to, written whole, so a save and
// the values it moves land together. Page ids are unique across every site,
// since Blocks names a page by its id alone. A site whose file can't be
// read at start is listed as broken, with why: it can only be deleted.
const savedSite = shape.object({
    name: shape.text(),
    created: shape.number(),
    edited: shape.number(),
    document: siteDocument,
    /** by page id: what each value holds now, by value name */
    values: shape.record(builderContract.keyed.values),
});
type Site = Infer<typeof savedSite>;
/** A site whose file couldn't be read: what of its name could be, and why. */
interface Broken {
    name: string;
    created: number;
    edited: number;
    error: string;
}
type Values = Site["values"][string];
const isBroken = (entry: Site | Broken): entry is Broken => "error" in entry;
const filename = (id: string) => `site-${id}.json`;

function siteName(name: string) {
    const trimmed = name.trim();
    if (!trimmed) throw new Error(t("service.siteName"));
    if (trimmed.length > MAX_SITE_NAME) throw new Error(t("service.siteNameLong", { count: MAX_SITE_NAME }));
    return trimmed;
}

function definition(page: PageDocument, name: string) {
    const found = page.values.find((v) => v.name === name);
    if (!found) throw new Error(t("service.value", { name }));
    return found;
}

function wrongType(type: ValueData["type"], name: string) {
    switch (type) {
        case "number": return new Error(t("service.number", { name }));
        case "text": return new Error(t("service.text", { name }));
        case "list": return new Error(t("service.list", { name }));
    }
}

/** Throws what is wrong with a site's document: its pages' names, ids and documents. */
function validateSite(document: SiteDocument): void {
    if (!document.pages.length) throw new Error(t("pages.lastPage"));
    const ids = new Set<string>();
    for (const page of document.pages) {
        if (!page.id.trim() || ids.has(page.id)) throw new Error(t("service.pageId"));
        if (!page.name.trim()) throw new Error(t("service.name"));
        ids.add(page.id);
        validateDocument(page);
    }
}

/** A stored site, checked whole; throws what is wrong with it. */
function check(site: unknown, name: string): Site {
    const problem = savedSite.check(site, name, true);
    if (problem) throw new Error(problem);
    const checked = site as Site;
    siteName(checked.name);
    validateSite(checked.document);
    for (const [id, values] of Object.entries(checked.values)) {
        const page = checked.document.pages.find((p) => p.id === id);
        if (!page) throw new Error(t("service.page", { id }));
        for (const [key, data] of Object.entries(values)) {
            const { type } = definition(page, key);
            if (type !== data.type) throw wrongType(type, key);
        }
    }
    return checked;
}

/** A copy of `document` under new page ids, and its values under them. */
function copyUnderNewIds(document: SiteDocument, values: Site["values"]): Pick<Site, "document" | "values"> {
    const ids = new Map(document.pages.map((page) => [page.id, crypto.randomUUID()]));
    return {
        document: { ...document, pages: document.pages.map((page) => ({ ...page, id: ids.get(page.id)! })) },
        values: Object.fromEntries(Object.entries(values).map(([id, held]) => [ids.get(id)!, held])),
    };
}

export class Sites {
    private readonly sites = new Map<string, Site | Broken>();
    /** which site each page is in */
    private readonly pageSite = new Map<string, string>();
    private readonly writes = new KeyedQueue();
    private readonly listing = new SerialQueue();

    constructor(private readonly ctx: ContractContext<typeof builderContract>) {}

    async init() {
        const reads = new LimitedQueue(8);
        const filesHere = await files.list("", PANEL_ID);
        const stored = await Promise.all(filesHere.flatMap(({ name }) => {
            const match = /^site-([\da-f-]+)\.json$/.exec(name);
            return match ? [reads.run(() => this.open(match[1]))] : [];
        }));
        for (const { id, site } of stored) {
            // a page another site read first already has: this file is the broken one
            if (!isBroken(site) && site.document.pages.some((page) => this.pageSite.has(page.id))) {
                this.sites.set(id, { name: site.name, created: site.created, edited: site.edited, error: t("service.unreadable", { error: t("service.pageTaken") }) });
                continue;
            }
            this.sites.set(id, site);
            if (!isBroken(site)) this.index(id, site);
        }
        this.publish();
    }

    /** The site stored under `id`, or why it can't be. */
    private async open(id: string): Promise<{ id: string; site: Site | Broken }> {
        const name = filename(id);
        let site: unknown;
        try {
            site = await config.get<unknown>(PANEL_ID, name);
            return { id, site: check(site, name) };
        } catch (err) {
            const stored = (site ?? {}) as Partial<Record<keyof Site, unknown>>;
            const time = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
            return {
                id,
                site: {
                    name: typeof stored.name === "string" && stored.name.trim() ? stored.name.trim() : t("service.unreadableName"),
                    created: time(stored.created),
                    edited: time(stored.edited),
                    error: t("service.unreadable", { error: err instanceof Error ? err.message : String(err) }),
                },
            };
        }
    }

    /**
     * Points each of the site's pages at it and announces the values of
     * those new or changed since `before`; a page gone from it goes with its
     * values.
     */
    private index(id: string, site: Site, before?: Site) {
        const now = new Set(site.document.pages.map((page) => page.id));
        for (const page of before?.document.pages ?? []) {
            if (now.has(page.id)) continue;
            this.pageSite.delete(page.id);
            this.ctx.keyed.values.delete(page.id);
        }
        const had = new Set(before?.document.pages.map((page) => page.id));
        for (const page of site.document.pages) {
            this.pageSite.set(page.id, id);
            if (!had.has(page.id) || before?.values[page.id] !== site.values[page.id]) this.ctx.keyed.values.set(page.id, site.values[page.id] ?? {});
        }
    }

    /** Forgets the site's pages and their values. */
    private unindex(site: Site | Broken) {
        if (isBroken(site)) return;
        for (const page of site.document.pages) {
            this.pageSite.delete(page.id);
            this.ctx.keyed.values.delete(page.id);
        }
    }

    /** whether every site was read: only then do their documents name every picture kept */
    complete() {
        return !Array.from(this.sites.values()).some(isBroken);
    }

    /** every readable site's pages */
    pages() {
        return Array.from(this.sites.values()).flatMap((site) => (isBroken(site) ? [] : site.document.pages));
    }

    private summary(id: string): SiteSummary {
        const site = this.entry(id);
        return { id, name: site.name, edited: site.edited, ...(isBroken(site) ? { error: site.error } : {}) };
    }

    private publish() {
        const sites = Array.from(this.sites.keys(), (id) => this.summary(id)).sort((a, b) => b.edited - a.edited);
        this.ctx.setState({ sites, loaded: true });
    }

    /** a site that exists, broken or not */
    private entry(id: string) {
        const site = this.sites.get(id);
        if (!site) throw new Error(t("service.site", { id }));
        return site;
    }

    /** a site that exists and could be read; a broken one throws why it couldn't */
    private site(id: string) {
        const site = this.entry(id);
        if (isBroken(site)) throw new Error(site.error);
        return site;
    }

    /** Keeps a new site, and lists it. */
    private add(site: Site) {
        return this.listing.run(async () => {
            const id = crypto.randomUUID();
            await config.set(site, PANEL_ID, filename(id));
            this.sites.set(id, site);
            this.index(id, site);
            this.publish();
            return this.summary(id);
        });
    }

    create(name: string) {
        const now = Date.now();
        return this.add({ name: siteName(name), created: now, edited: now, document: createSite(t("service.firstPage")), values: {} });
    }

    duplicate(id: string) {
        return this.writes.run(id, () => {
            const site = this.site(id);
            const now = Date.now();
            return this.add({ name: siteName(t("service.copyName", { name: site.name }).slice(0, MAX_SITE_NAME)), created: now, edited: now, ...copyUnderNewIds(site.document, site.values) });
        });
    }

    delete(id: string) {
        return this.writes.run(id, () => this.listing.run(async () => {
            const site = this.entry(id);
            await config.set(null, PANEL_ID, filename(id));
            this.sites.delete(id);
            this.unindex(site);
            this.publish();
        }));
    }

    /** Writes the site as `change` makes it, after the writes to it before; the site as it is now. */
    private update(id: string, change: (site: Site) => Site) {
        return this.writes.run(id, async () => {
            const before = this.site(id);
            const next = change(before);
            if (before === next) return next;
            await config.set(next, PANEL_ID, filename(id));
            this.sites.set(id, next);
            this.index(id, next, before);
            if (before.name !== next.name || before.edited !== next.edited) this.publish();
            return next;
        });
    }

    async rename(id: string, name: string) {
        await this.update(id, (site) => {
            const next = siteName(name);
            return next === site.name ? site : { ...site, name: next };
        });
    }

    load(id: string) {
        const { document, edited } = this.site(id);
        return { document, edited };
    }

    /**
     * Keeps the site's document, made from it as it was at `base`. What
     * Blocks set a value to follows it through `renamed`, each rename in
     * order (a swap through a third name swaps them), and goes when its page
     * no longer declares it with that type, or the page goes. Its new
     * `edited`, or null when it was saved since and nothing was kept.
     */
    async save(id: string, document: SiteDocument, base: number, renamed: readonly { page: string; from: string; to: string }[] = []): Promise<number | null> {
        let refused = false;
        const saved = await this.update(id, (site) => {
            refused = site.edited !== base;
            if (refused) return site;
            validateSite(document);
            for (const page of document.pages) {
                const owner = this.pageSite.get(page.id);
                if (owner !== undefined && owner !== id) throw new Error(t("service.pageId"));
            }
            const values: Site["values"] = {};
            for (const page of document.pages) {
                let held: Values = site.values[page.id] ?? {};
                for (const { from, to } of renamed.filter((rename) => rename.page === page.id)) {
                    if (from === to) continue;
                    // the new name holds what the old one did, or nothing when it was never set
                    const moved = { ...held };
                    delete moved[to];
                    if (Object.hasOwn(held, from)) {
                        moved[to] = held[from];
                        delete moved[from];
                    }
                    held = moved;
                }
                const types = new Map(page.values.map(({ name, type }) => [name, type]));
                const entries = Object.entries(held);
                const kept = entries.filter(([name, data]) => types.get(name) === data.type);
                const now = kept.length === entries.length ? held : Object.fromEntries(kept);
                // a page whose values didn't change keeps its object, so it isn't announced again
                if (Object.keys(now).length) values[page.id] = isDeepStrictEqual(now, site.values[page.id]) ? site.values[page.id] : now;
            }
            // later than every save before, even one in the same millisecond
            return { ...site, document, values, edited: Math.max(Date.now(), site.edited + 1) };
        });
        return refused ? null : saved.edited;
    }

    // ─── A page by its id alone, for Blocks and the page's buttons ─────────

    /** the site the page is in */
    private siteOf(page: string) {
        const id = this.pageSite.get(page);
        if (id === undefined) throw new Error(t("service.page", { id: page }));
        return id;
    }

    private page(page: string) {
        const found = this.site(this.siteOf(page)).document.pages.find((p) => p.id === page);
        if (!found) throw new Error(t("service.page", { id: page }));
        return found;
    }

    /** every readable site's pages, in each site's order, named with their site */
    pageChoices() {
        return Array.from(this.sites).flatMap(([, site]) =>
            isBroken(site) ? [] : site.document.pages.map((page) => ({ id: page.id, name: t("blocks.pageIn", { site: site.name, page: page.name }) })),
        );
    }

    pageName(page: string) {
        return this.page(page).name;
    }

    valueNames(page: string) {
        return this.page(page).values.map((v) => v.name);
    }

    events(page: string) {
        return buttonEvents(this.page(page));
    }

    read(page: string, name: string) {
        const { values } = this.site(this.siteOf(page));
        definition(this.page(page), name);
        const held = values[page] ?? {};
        return Object.hasOwn(held, name) ? held[name].value : null;
    }

    private async setValues(page: string, change: (held: Values, document: PageDocument) => Values) {
        await this.update(this.siteOf(page), (site) => {
            const document = this.page(page);
            const held = site.values[page] ?? {};
            const next = change(held, document);
            if (next === held) return site;
            const values = { ...site.values, [page]: next };
            if (!Object.keys(next).length) delete values[page];
            return { ...site, values };
        });
    }

    set(page: string, name: string, value: unknown) {
        return this.setValues(page, (held, document) => {
            const { type } = definition(document, name);
            if (Object.hasOwn(held, name) && isDeepStrictEqual(held[name].value, value)) return held;
            const next = { ...held, [name]: { type, value } };
            if (builderContract.keyed.values.check(next, page, true)) throw wrongType(type, name);
            return next as Values;
        });
    }

    clear(page: string, name: string) {
        return this.setValues(page, (held, document) => {
            definition(document, name);
            if (!Object.hasOwn(held, name)) return held;
            const next = { ...held };
            delete next[name];
            return next;
        });
    }
}
