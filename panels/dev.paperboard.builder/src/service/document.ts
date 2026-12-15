import { isSymbol } from "@mileniumhq/paperapi/symbol";
import { t } from "../lang";
import { ALIGNS, BACKGROUNDS, SPACINGS, specOf, type PropSpec } from "../lib/components";
import { isFill, isImageName, isNavLinks, isRichText, isValueRef, PAGE, STACK, type PageDocument, type PageNode, type PropValue, type ValueType } from "../lib/contract";

function accepts(prop: PropSpec, value: PropValue, types: Map<string, ValueType>): boolean {
    switch (prop.control) {
        case "text":
            return typeof value === "string";
        case "icon":
            // empty is no icon
            return value === "" || isSymbol(value);
        case "toggle":
            return typeof value === "boolean";
        case "image":
            return typeof value === "string" && (value === "" || isImageName(value));
        case "richText":
            return isRichText(value) && value.every((part) => "text" in part || types.has(part.value));
        case "number":
            return typeof value === "number" || (isValueRef(value) && types.get(value.value) === "number");
        case "valueList":
            return isValueRef(value) && types.get(value.value) === "list";
        case "links":
            return isNavLinks(value);
        case "choice":
            return !!prop.choices?.some((choice) => choice.value === value);
        case "align":
            return ALIGNS.some((choice) => choice.value === value);
        case "background":
            // the contract has checked a fill's colors and picture name
            return BACKGROUNDS.some((choice) => choice.value === value) || isFill(value);
        case "spacing":
            return SPACINGS.some((choice) => choice.value === value);
    }
}

// The contract checks the wire shape. Only the component library knows
// which nodes hold children, which settings they take and which fire events.
export function validateDocument({ root, values }: PageDocument): void {
    const types = new Map(values.map(({ name, type }) => [name, type]));
    if (types.size !== values.length || values.some(({ name }) => !name.trim())) throw new Error(t("service.names"));
    const ids = new Set<string>();
    function visit(node: PageNode) {
        const { id, type, children, event, props } = node;
        const spec = specOf(type);
        if (
            !id.trim() || ids.has(id) || (type === PAGE) !== (node === root) ||
            !!spec.children !== !!children || (type === STACK && (!children?.length || !props.direction)) ||
            (event !== undefined && (!spec.fires || !event.trim()))
        ) throw new Error(t("service.node", { type, id }));
        ids.add(id);
        if (node.showWhen) {
            const { value, op, to } = node.showWhen;
            const kind = types.get(value);
            if (!kind || (kind === "number" ? typeof to !== "number" : typeof to !== "string" || op === "more" || op === "less")) {
                throw new Error(t("service.node", { type, id }));
            }
        }
        for (const [key, value] of Object.entries(props)) {
            const prop = spec.props.find((p) => p.key === key);
            if (!prop || !accepts(prop, value, types)) throw new Error(t("service.prop", { type, key }));
        }
        children?.forEach(visit);
    }
    visit(root);
}

export function buttonEvents({ root }: PageDocument): Set<string> {
    const events = new Set<string>();
    function visit(node: PageNode) {
        if (node.event && specOf(node.type).fires) events.add(node.event);
        node.children?.forEach(visit);
    }
    visit(root);
    return events;
}
