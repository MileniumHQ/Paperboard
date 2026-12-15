import { Show, type JSX } from "solid-js";
import { createPaperCompact } from "../../utils/compact";
import { PaperFlex } from "../../templates/PaperFlex";
import { PaperEmptyState } from "../../components/PaperEmptyState";

export interface PaperDesktopOnlyProps {
    /** that it isn't on phones: "Blocks isn't on phones yet" */
    title: string;
    /** where to go instead, and what keeps working meanwhile */
    description: string;
    /** the panel, drawn only at a computer's width */
    children: JSX.Element;
}

/**
 * A panel that needs a computer's screen, such as an editor: at a phone's
 * width (PAPER_PANEL_COMPACT_WIDTH, as createPaperCompact reads it) it says
 * so instead of drawing what can't be used there. What it holds is closed
 * while the window is narrow and opened again when it widens.
 */
export function PaperDesktopOnly(props: PaperDesktopOnlyProps) {
    const compact = createPaperCompact();
    return (
        <Show
            when={!compact()}
            fallback={
                <PaperFlex direction="column" fullWidth fullHeight align="center" justify="center" padding="double">
                    <PaperEmptyState icon="phonelink_off" title={props.title} description={props.description} />
                </PaperFlex>
            }
        >
            {props.children}
        </Show>
    );
}
