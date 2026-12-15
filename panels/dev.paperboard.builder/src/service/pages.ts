import { isDeepStrictEqual } from "node:util";
import { config, files, KeyedQueue, LimitedQueue, SerialQueue, shape, type ContractContext, type Infer } from "@mileniumhq/paperapi";
import { t } from "../lang";
import { builderContract, PANEL_ID, type PageDocument, type ValueData } from "../lib/contract";
import { createDocument } from "../lib/document";
import { buttonEvents, validateDocument } from "./document";

// One atomic workspace write commits both the document and its live data.
// Only reordering writes order.json. Closed ids there are ignored, and pages
// created since that reorder follow it in creation order.
const savedPage = shape.object({
    name: shape.text(),
    created: shape.number(),
    document: builderContract.calls.loadPage.output,
    values: builderContract.keyed.values,
});
type Page = Infer<typeof savedPage>;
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

export class Pages {
    private readonly pages = new Map<string, Page>();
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
            this.ctx.keyed.values.set(id, page.values);
        }
        this.publish();
    }

    private async open(id: string) {
        const name = filename(id);
        const page = await config.get<Page>(PANEL_ID, name);
        const problem = savedPage.check(page, name, true);
        if (problem) throw new Error(problem);
        pageName(page.name);
        validateDocument(page.document);
        for (const [key, data] of Object.entries(page.values)) {
            const { type } = definition(page, key);
            if (type !== data.type) throw wrongType(type, key);
        }
        return { id, page };
    }

    /** every page's document */
    documents() {
        return Array.from(this.pages.values(), (page) => page.document);
    }

    name(id: string) {
        return this.page(id).name;
    }

    summaries() {
        return Array.from(this.pages, ([id, { name }]) => ({ id, name }));
    }

    private publish() {
        this.ctx.setState({ pages: this.summaries() });
    }

    private page(id: string) {
        const page = this.pages.get(id);
        if (!page) throw new Error(t("service.page", { id }));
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
            this.page(id);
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
                const page = this.page(id);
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

    save(id: string, document: PageDocument) {
        return this.update(id, (page) => {
            validateDocument(document);
            const types = new Map(document.values.map(({ name, type }) => [name, type]));
            const entries = Object.entries(page.values);
            const kept = entries.filter(([name, data]) => types.get(name) === data.type);
            return { ...page, document, values: kept.length === entries.length ? page.values : Object.fromEntries(kept) };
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
