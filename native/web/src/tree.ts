// What a panel sends, made ready for a store: every component gets an id that holds from one tree to
// the next, so only what changed is drawn again.

/** A component as it is on the wire: {"PaperButton": {…}}. */
export type Sent = Record<string, any>;

export interface Node {
    id: string;
    is: string;
    [prop: string]: any;
}

const HOLDERS = ["children", "footer", "actions", "menu", "side", "front", "icon", "badge", "footerLeft", "footerRight", "back", "empty", "fileMenu", "folderMenu", "severalMenu", "spaceMenu", "fileTools", "aside", "tabs", "tools"];

/** They go by what they stand for. */
const CHOICES = new Set(["PaperListItem", "PaperSelectorItem", "PaperSelectMenuItem"]);

export function tidy(sent: Sent, place: number | string = 0): Node {
    const [is, props] = Object.entries(sent)[0];
    if (is === "Text") return { id: `${place} Text`, is, text: props };
    const node: Node = { ...props, id: `${props.key || (CHOICES.has(is) && props.value) || place} ${is}`, is };
    for (const holder of HOLDERS) {
        if (Array.isArray(node[holder])) node[holder] = node[holder].map(tidy);
    }
    return node;
}
