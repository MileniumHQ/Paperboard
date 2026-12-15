// Builder's layout: the top bar, the page tabs below it, then the library
// rail, the canvas and the inspector side by side. Each region is filled by
// its own part (see README.md): src/shell/, src/library/, src/canvas/ and
// src/inspector/.
import { PaperEmptyState, PaperFlex } from "@mileniumhq/paperui";
import "@mileniumhq/paperui/style.css";
import "@mileniumhq/paperui/panel.css";
import { t } from "./lang";

export default function App() {
    return (
        <PaperFlex direction="column" fullWidth fullHeight>
            <PaperFlex role="toolbar" aria-label={t("regions.topBar")} direction="row" align="center" />
            <PaperFlex role="tablist" aria-label={t("regions.pages")} direction="row" align="center" background="surface-inset" />
            <PaperFlex direction="row" flex minHeight={0}>
                <PaperFlex role="region" aria-label={t("regions.library")} direction="column" width="sidebar" />
                <PaperFlex role="main" aria-label={t("regions.canvas")} direction="column" flex minWidth={0} align="center" justify="center">
                    <PaperEmptyState icon="web" title={t("pages.none")} description={t("pages.noneHint")} />
                </PaperFlex>
                <PaperFlex role="region" aria-label={t("regions.inspector")} direction="column" width="sidebar" />
            </PaperFlex>
        </PaperFlex>
    );
}
