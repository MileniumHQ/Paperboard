import {
    PaperList,
    PaperListItem,
    PaperListSection,
} from "@mileniumhq/paperui";
import { For, Show } from "solid-js";
import { subsectionsFor } from "../utils/routeUtils";
import { docsPath } from "../utils/base";

interface SidebarProps {
    section: string;
    pageKey: string;
}

export function Sidebar(props: SidebarProps) {
    return (
        <Show when={props.section}>
            <PaperList
                variant="menu"
                name="nav"
                class="sticky-sidebar docs-sidebar"
                value={props.pageKey}
            >
                <For each={subsectionsFor(props.section)}>
                    {(sub) => (
                        <PaperListSection title={sub.name} icon={sub.icon}>
                            <For each={sub.pages}>
                                {(p) => (
                                    <PaperListItem
                                        value={p.pageKey}
                                        href={docsPath(
                                            props.section,
                                            p.pageKey,
                                        )}
                                    >
                                        {p.name}
                                    </PaperListItem>
                                )}
                            </For>
                        </PaperListSection>
                    )}
                </For>
            </PaperList>
        </Show>
    );
}
