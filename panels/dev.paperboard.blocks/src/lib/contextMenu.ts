// Blockly's right-click menus as PaperUI's compact context menu: each item
// with its symbol before its text, as PaperContextMenuItem draws one. Blockly's "Help"
// opens Blockly's website, which a panel doesn't, so it's gone. Delete (of a
// stack or of the whole canvas) counts the blocks a person sees, not the
// values Blockly keeps in their holes.
import * as Blockly from "blockly";

/** the class of an item's symbol, styled in Editor.module.css */
export const MENU_ICON_CLASS = "paperMenuIcon";
/** the class of an item that deletes, drawn as PaperUI's danger item */
export const MENU_DANGER_CLASS = "paperMenuDanger";

const ICONS: Record<string, string> = {
    blockDuplicate: "content_copy",
    blockComment: "comment",
    blockInline: "view_column",
    blockCollapseExpand: "unfold_less",
    blockDisable: "block",
    blockDelete: "delete",
    undoWorkspace: "undo",
    redoWorkspace: "redo",
    cleanWorkspace: "format_align_left",
    collapseWorkspace: "unfold_less",
    expandWorkspace: "unfold_more",
    workspaceDelete: "delete",
    commentCreate: "add_comment",
    commentDuplicate: "content_copy",
    commentDelete: "delete",
};
const DANGER = new Set(["blockDelete", "workspaceDelete", "commentDelete"]);
const REMOVED = ["blockHelp"];

function withIcon(id: string, text: string | HTMLElement): HTMLElement {
    const row = document.createElement("span");
    row.className = DANGER.has(id) ? MENU_DANGER_CLASS : "";
    const icon = document.createElement("span");
    icon.className = MENU_ICON_CLASS;
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = ICONS[id]!;
    row.append(icon, text);
    return row;
}

/** The blocks a stack's delete takes, without the next ones (they stay) or the values held in shadows (Blockly counts them). */
function deleteText(scope: Blockly.ContextMenuRegistry.Scope): string {
    const block = scope.block;
    if (!block) return Blockly.Msg.DELETE_BLOCK!;
    const count = (from: Blockly.Block | null) => from?.getDescendants(false).filter((b) => !b.isShadow()).length ?? 0;
    const n = count(block) - count(block.getNextBlock());
    return countText(n);
}

const countText = (n: number) => (n === 1 ? Blockly.Msg.DELETE_BLOCK! : Blockly.Msg.DELETE_X_BLOCKS!.replace("%1", String(n)));

/** The canvas's blocks Delete takes, without the values held in shadows. */
const deletableBlocks = (workspace: Blockly.WorkspaceSvg) =>
    workspace
        .getTopBlocks(false)
        .flatMap((top) => top.getDescendants(false))
        .filter((block) => block.isDeletable() && !block.isShadow());

/** Deletes every block on the canvas as one step to undo, asking first when there is more than one, by the count a person sees. */
function deleteAll(scope: Blockly.ContextMenuRegistry.Scope): void {
    const workspace = scope.workspace;
    if (!workspace) return;
    workspace.cancelCurrentGesture();
    const n = deletableBlocks(workspace).length;
    const go = () => {
        Blockly.Events.setGroup(true);
        try {
            for (const top of workspace.getTopBlocks(false)) if (top.isDeletable()) top.dispose(false, true);
        } finally {
            Blockly.Events.setGroup(false);
        }
    };
    if (n < 2) return go();
    Blockly.dialog.confirm(Blockly.Msg.DELETE_ALL_BLOCKS!.replace("%1", String(n)), (yes) => {
        if (yes) go();
    });
}

let done = false;

/** Gives Blockly's menu items their symbols. Once per page: the registry is Blockly's, shared by every workspace. */
export function paperContextMenus(): void {
    if (done) return;
    done = true;
    const registry = Blockly.ContextMenuRegistry.registry;
    for (const id of REMOVED) if (registry.getItem(id)) registry.unregister(id);
    for (const id of Object.keys(ICONS)) {
        const item = registry.getItem(id);
        if (!item || !("displayText" in item) || item.displayText === undefined) continue;
        const original = id === "blockDelete" ? deleteText : id === "workspaceDelete" ? (scope: Blockly.ContextMenuRegistry.Scope) => (scope.workspace ? countText(deletableBlocks(scope.workspace).length) : "") : item.displayText;
        registry.unregister(id);
        registry.register({
            ...item,
            ...(id === "workspaceDelete" && { callback: deleteAll }),
            displayText: (scope: Blockly.ContextMenuRegistry.Scope) => withIcon(id, typeof original === "function" ? original(scope) : original),
        } as Blockly.ContextMenuRegistry.RegistryItem);
    }
}
