// Builder's layout: the top bar, the page tabs below it, then the library
// rail, the canvas and the inspector side by side. Each region is filled by
// its own part (see README.md): src/shell/, src/library/, src/canvas/ and
// src/inspector/.
import { PaperFlex } from "@mileniumhq/paperui";
import "@mileniumhq/paperui/style.css";
import "@mileniumhq/paperui/panel.css";
import { EditorProvider } from "./editor";
import { Inspector } from "./inspector/Inspector";
import { Library } from "./library/Library";
import { Shell } from "./shell/Shell";
import { t } from "./lang";

export default function App() {
    return (
        <EditorProvider>
            <Shell>
                <PaperFlex direction="row" flex minHeight={0}>
                    <PaperFlex role="region" aria-label={t("regions.library")} direction="column" shrink={0}>
                        <Library />
                    </PaperFlex>
                    <PaperFlex role="main" aria-label={t("regions.canvas")} direction="column" flex minWidth={0} />
                    <PaperFlex role="region" aria-label={t("regions.inspector")} direction="column" width="card-min" shrink={0}>
                        <Inspector />
                    </PaperFlex>
                </PaperFlex>
            </Shell>
        </EditorProvider>
    );
}
