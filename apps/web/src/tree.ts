// What a panel sends, made ready for a store: every component gets an id that holds from one tree to
// the next, so only what changed is drawn again. What a panel left out is as it is without it: ours send
// every prop, but others don't have to.
import { DEFAULTS, INSIDE } from "./defaults";

/** A component as it is on the wire: {"PaperButton": {…}}. */
export type Sent = Record<string, any>;

export interface Node {
    id: string;
    is: string;
    [prop: string]: any;
}

const HOLDERS = ["children", "footer", "actions", "menu", "side", "front", "icon", "instead", "badge", "footerLeft", "footerRight", "back", "empty", "fileMenu", "folderMenu", "severalMenu", "spaceMenu", "fileTools", "aside", "tabs", "tools", "notes", "detail", "action", "center", "note", "gallery", "about"];

/** What's shown once the part at this place is another. The place is a JSON pointer, as in RFC 6901. */
export function changed(shown: any, at: string, to: unknown): any {
    const [step, ...rest] = at.slice(1).split("/");
    const key = step.replaceAll("~1", "/").replaceAll("~0", "~");
    if (shown?.[key] === undefined) throw new Error(`nothing is at ${at}`);
    const own = Array.isArray(shown) ? [...shown] : { ...shown };
    own[key] = rest.length ? changed(shown[key], `/${rest.join("/")}`, to) : to;
    return own;
}

/** They go by what they stand for. */
const CHOICES = new Set(["PaperListItem", "PaperSelectorItem", "PaperSelectMenuItem"]);

/** With all of its props. */
function whole(is: string, props: Sent): Sent {
    const all = { ...props };
    for (const [name, value] of Object.entries(DEFAULTS[is] ?? {})) {
        // The store writes in lists, so each has its own
        if (all[name] === undefined) all[name] = value && typeof value === "object" ? structuredClone(value) : value;
        const inside = INSIDE[is]?.[name];
        if (inside) all[name] = within(inside, all[name]);
    }
    return all;
}

const within = (is: string, own: any): any => (Array.isArray(own) ? own.map((one) => within(is, one)) : own && whole(is, own));

export function tidy(sent: Sent, place: number | string = 0): Node {
    const [is, given] = Object.entries(sent)[0];
    if (is === "Text") return { id: `${place} Text`, is, text: given };
    const props = whole(is, given);
    const node: Node = { ...props, id: `${props.key || (CHOICES.has(is) && props.value) || place} ${is}`, is };
    for (const holder of HOLDERS) {
        if (Array.isArray(node[holder])) node[holder] = node[holder].map(tidy);
    }
    return node;
}
