import { isDeepStrictEqual } from "node:util";
import { config, files, KeyedQueue, LimitedQueue, SerialQueue, shape, type ContractContext, type Infer } from "@mileniumhq/paperapi";
import { t } from "../lang";
import { builderContract, PANEL_ID, type PageDocument, type ValueData } from "../lib/contract";
import { createDocument } from "../lib/document";
import { buttonEvents, validateDocument } from "./document";

// One atomic workspace write commits both the document and its live data.
// Only reordering writes order.json. Closed ids there are ignored, and pages
// created since that reorder follow it in creation order. A page whose file
// can't be read at start is listed as broken, with why: it can be reordered
// and closed, and everything else on it is refused with that error.
const savedPage = shape.object({
    name: shape.text(),
    created: shape.number(),
    document: builderContract.calls.loadPage.output,
    values: builderContract.keyed.values,
});
type Page = Infer<typeof savedPage>;
/** A page whose file couldn't be read: what of its name and place could be, and why. */
interface Broken {
    name: string;
    created: number;
    error: string;
}
const isBroken = (entry: Page | Broken): entry is Broken => "error" in entry;
const filename = (id: string) => `page-${id}.json`;
const ORDER = "order.json";

function pageName(name: string) {
    if (!name.trim()) throw new Error(t("service.name"));
    return name.trim();
}

function definition(page: Page, name: string) {
    const found = page.document.values.find((v) => v.name === name);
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

/** A stored page, checked whole; throws what is wrong with it. */
function check(page: unknown, name: string): Page {
    const problem = savedPage.check(page, name, true);
    if (problem) throw new Error(problem);
    const checked = page as Page;
    pageName(checked.name);
    validateDocument(checked.document);
    for (const [key, data] of Object.entries(checked.values)) {
        const { type } = definition(checked, key);
        if (type !== data.type) throw wrongType(type, key);
    }
    return checked;
}

export class Pages {
    private readonly pages = new Map<string, Page | Broken>();
    private readonly writes = new KeyedQueue();
    private readonly listing = new SerialQueue();
    private created = 0;

    constructor(private readonly ctx: ContractContext<typeof builderContract>) {}

    async init() {
        const order = (await config.get<string[] | null>(PANEL_ID, ORDER)) ?? [];
        const problem = shape.list(shape.text()).check(order, ORDER, true);
        if (problem) throw new Error(problem);
        const rank = new Map(order.map((id, i) => [id, i]));
        const reads = new LimitedQueue(8);
        const filesHere = await files.list("", PANEL_ID);
        const stored = await Promise.all(filesHere.flatMap(({ name }) => {
            const match = /^page-([\da-f-]+)\.json$/.exec(name);
            return match ? [reads.run(() => this.open(match[1]))] : [];
        }));
        const position = (id: string) => rank.get(id) ?? order.length;
        stored.sort((a, b) => position(a.id) - position(b.id) || a.page.created - b.page.created);
        for (const { id, page } of stored) {
            this.created = Math.max(this.created, page.created);
            this.pages.set(id, page);
            if (!isBroken(page)) this.ctx.keyed.values.set(id, page.values);
        }
        this.publish();
    }

    /** The page stored under `id`, or why it can't be. */
    private async open(id: string): Promise<{ id: string; page: Page | Broken }> {
        const name = filename(id);
        let page: unknown;
        try {
            page = await config.get<unknown>(PANEL_ID, name);
            return { id, page: check(page, name) };
        } catch (err) {
            const stored = (page ?? {}) as Partial<Record<keyof Page, unknown>>;
            return {
                id,
                page: {
                    name: typeof stored.name === "string" && stored.name.trim() ? stored.name.trim() : t("service.unreadableName"),
                    created: typeof stored.created === "number" && Number.isFinite(stored.created) ? stored.created : 0,
                    error: t("service.unreadable", { error: err instanceof Error ? err.message : String(err) }),
                },
            };
        }
    }

    /** whether every page was read: only then do their documents name every picture kept */
    complete() {
        return !Array.from(this.pages.values()).some(isBroken);
    }

    /** every readable page's document */
    documents() {
        return Array.from(this.pages.values()).flatMap((page) => (isBroken(page) ? [] : [page.document]));
    }

    name(id: string) {
        return this.page(id).name;
    }

    /** the pages Blocks can use: every readable one, in order */
    summaries() {
        return Array.from(this.pages).flatMap(([id, page]) => (isBroken(page) ? [] : [{ id, name: page.name }]));
    }

    private publish() {
        const pages = Array.from(this.pages, ([id, page]) => (isBroken(page) ? { id, name: page.name, error: page.error } : { id, name: page.name }));
        this.ctx.setState({ pages });
    }

    /** a page that exists, broken or not */
    private entry(id: string) {
        const page = this.pages.get(id);
        if (!page) throw new Error(t("service.page", { id }));
        return page;
    }

    /** a page that exists and could be read; a broken one throws why it couldn't */
    private page(id: string) {
        const page = this.entry(id);
        if (isBroken(page)) throw new Error(page.error);
        return page;
    }

    create(name: string) {
        return this.listing.run(async () => {
            const id = crypto.randomUUID();
            const page = { name: pageName(name), created: ++this.created, document: createDocument(), values: {} };
            await config.set(page, PANEL_ID, filename(id));
            this.pages.set(id, page);
            this.ctx.keyed.values.set(id, page.values);
            this.publish();
            return id;
        });
    }

    close(id: string) {
        return this.writes.run(id, () => this.listing.run(async () => {
            this.entry(id);
            await config.set(null, PANEL_ID, filename(id));
            this.pages.delete(id);
            this.ctx.keyed.values.delete(id);
            this.publish();
        }));
    }

    reorder(ids: string[]) {
        return this.listing.run(async () => {
            if (ids.length !== this.pages.size || new Set(ids).size !== ids.length || ids.some((id) => !this.pages.has(id))) throw new Error(t("service.order"));
            await config.set(ids, PANEL_ID, ORDER);
            for (const id of ids) {
                const page = this.entry(id);
                this.pages.delete(id);
                this.pages.set(id, page);
            }
            this.publish();
        });
    }

    private update(id: string, change: (page: Page) => Page) {
        return this.writes.run(id, async () => {
            const before = this.page(id);
            const next = change(before);
            if (before === next) return;
            await config.set(next, PANEL_ID, filename(id));
            this.pages.set(id, next);
            if (before.name !== next.name) this.publish();
            if (before.values !== next.values) this.ctx.keyed.values.set(id, next.values);
        });
    }

    rename(id: string, name: string) {
        return this.update(id, (page) => ({ ...page, name: pageName(name) }));
    }

    load(id: string) {
        return this.page(id).document;
    }

    /**
     * Keeps the page's document. What Blocks set a value to follows it
     * through `renamed`, each rename in order (a swap through a third name
     * swaps them), and goes when the document no longer declares it with
     * that type.
     */
    save(id: string, document: PageDocument, renamed: readonly { from: string; to: string }[] = []) {
        return this.update(id, (page) => {
            validateDocument(document);
            const types = new Map(document.values.map(({ name, type }) => [name, type]));
            let values = page.values;
            for (const { from, to } of renamed) {
                if (from === to) continue;
                // the new name holds what the old one did, or nothing when it was never set
                const moved = { ...values };
                delete moved[to];
                if (Object.hasOwn(values, from)) {
                    moved[to] = values[from];
                    delete moved[from];
                }
                values = moved;
            }
            const entries = Object.entries(values);
            const kept = entries.filter(([name, data]) => types.get(name) === data.type);
            return { ...page, document, values: kept.length === entries.length ? values : Object.fromEntries(kept) };
        });
    }

    events(id: string) {
        return buttonEvents(this.load(id));
    }

    read(id: string, name: string) {
        const page = this.page(id);
        definition(page, name);
        return Object.hasOwn(page.values, name) ? page.values[name].value : null;
    }

    set(id: string, name: string, value: unknown) {
        return this.update(id, (page) => {
            const { type } = definition(page, name);
            if (Object.hasOwn(page.values, name) && isDeepStrictEqual(page.values[name].value, value)) return page;
            const values = { ...page.values, [name]: { type, value } };
            if (builderContract.keyed.values.check(values, id, true)) throw wrongType(type, name);
            return { ...page, values: values as Record<string, ValueData> };
        });
    }

    clear(id: string, name: string) {
        return this.update(id, (page) => {
            definition(page, name);
            if (!Object.hasOwn(page.values, name)) return page;
            const values = { ...page.values };
            delete values[name];
            return { ...page, values };
        });
    }
}
