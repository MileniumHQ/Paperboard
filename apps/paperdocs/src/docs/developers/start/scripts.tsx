import { PaperMarkdown } from "@mileniumhq/paperui";
// The same words that `papercrane mcp` gives an agent, so the two can't say different things
import guide from "./scripts.md?raw";

export default function ScriptsDoc() {
    return <PaperMarkdown text={guide} />;
}
