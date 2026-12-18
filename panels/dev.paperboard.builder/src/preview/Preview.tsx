import { createMemo, Match, onCleanup, onMount, Switch } from "solid-js";
import { PaperError, PaperFlex } from "@mileniumhq/paperui";
import { showError } from "@mileniumhq/paperui/headless";
import { PageLook } from "../canvas/look";
import { PageView, type PageSource } from "../canvas/render";
import { useEditor, useSite } from "../editor";
import { t } from "../lang";
import type { PageNode } from "../lib/contract";
import { deviceWidth, setPreviewing } from "../shell/view";
import { DeviceFrame } from "./DeviceFrame";

/** Mounted in place of the whole editing workspace, under the top bar. */
export function Preview() {
    const editor = useEditor();
    const escape = (event: KeyboardEvent) => {
        // a menu or dialog that used the Escape marked it handled: it closes that, not Preview
        if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
        event.preventDefault();
        setPreviewing(false);
    };
    onMount(() => {
        window.addEventListener("keydown", escape);
        onCleanup(() => window.removeEventListener("keydown", escape));
    });

    return (
        <PaperFlex role="main" aria-label={t("shell.preview")} flex minHeight={0} overflow="auto" background="surface-sunken">
            <Switch>
                <Match when={editor.loadError()}>
                    {(error) => <PaperError fill title={t("canvas.loadFailed")} error={error()} action={{ label: t("common.tryAgain"), onClick: editor.reload }} />}
                </Match>
                <Match when={editor.document() && editor.page()} keyed>
                    {(page) => <VisitorPage page={page} />}
                </Match>
            </Switch>
        </PaperFlex>
    );
}

function VisitorPage(props: { page: string }) {
    const editor = useEditor();
    const site = useSite();
    const root = () => editor.document()!.root;
    const nodes = createMemo(() => {
        const byId = new Map<string, PageNode>();
        function visit(node: PageNode) {
            byId.set(node.id, node);
            node.children?.forEach(visit);
        }
        visit(root());
        return byId;
    });
    const source: PageSource = {
        editing: false,
        values: editor.values,
        node: (id) => nodes().get(id),
        fire(event) {
            site.service.calls.fireEvent({ page: props.page, event }).catch((err: unknown) => showError(t("preview.fireFailed"), err));
        },
    };

    return (
        <PaperFlex direction="row" shrink={0} minHeight="100%" padding={deviceWidth() ? "double" : undefined}>
            <DeviceFrame>
                <PageLook style={editor.style()!}>
                    <PageView source={source} root={root().id} />
                </PageLook>
            </DeviceFrame>
        </PaperFlex>
    );
}
