// Builder's layout: the top bar, then the library rail (with the pages),
// the canvas and the inspector side by side. Each region is filled by
// its own part (see README.md): src/shell/, src/library/, src/canvas/ and
// src/inspector/. The editor needs a computer's screen: on a phone the
// panel says so instead.
import { Show } from "solid-js";
import { PaperDesktopOnly, PaperFlex } from "@mileniumhq/paperui";
import "@mileniumhq/paperui/style.css";
import "@mileniumhq/paperui/panel.css";
import { Canvas } from "./canvas/Canvas";
import { EditorProvider } from "./editor";
import { Inspector } from "./inspector/Inspector";
import { Library } from "./library/Library";
import { Preview } from "./preview/Preview";
import { Shell } from "./shell/Shell";
import { previewing } from "./shell/view";
import { t } from "./lang";

export default function App() {
    return (
        <PaperDesktopOnly title={t("phone.title")} description={t("phone.description")}>
            <EditorProvider>
                <Shell>
                    <Show when={!previewing()} fallback={<Preview />}>
                        <PaperFlex direction="row" flex minHeight={0}>
                            <PaperFlex role="region" aria-label={t("regions.library")} direction="column" shrink={0}>
                                <Library />
                            </PaperFlex>
                            <PaperFlex role="main" aria-label={t("regions.canvas")} direction="column" flex minWidth={0}>
                                <Canvas />
                            </PaperFlex>
                            <PaperFlex role="region" aria-label={t("regions.inspector")} direction="column" width="card-min" shrink={0}>
                                <Inspector />
                            </PaperFlex>
                        </PaperFlex>
                    </Show>
                </Shell>
            </EditorProvider>
        </PaperDesktopOnly>
    );
}
