import { PaperMarkdown } from "@mileniumhq/paperui";
// The same words that `papercrane mcp` gives an agent, so the two can't say different things
import guide from "./own-panel.md?raw";

export default function OwnPanelDoc() {
    return <PaperMarkdown text={guide} />;
}
