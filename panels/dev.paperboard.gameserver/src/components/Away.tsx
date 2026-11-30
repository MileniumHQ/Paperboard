// The open server's computer can't be reached: what was on screen stays, as
// it was last seen, and nothing on it can be pressed until it's back.
import { createMemo, Show, type ParentProps } from "solid-js";
import { getVarCss, PaperButton, PaperEmptyState, PaperFlex, PaperIcon, PaperPresence, PaperQuote } from "@mileniumhq/paperui";

export interface AwayWhy {
    title: string;
    message: string;
}

/** Over the open server's page while its computer is away; its children stay as they were. */
export function AwayNotice(props: ParentProps<{ why: AwayWhy | null; onLeave?: () => void }>) {
    // its words stay while it goes
    const said = createMemo<AwayWhy | null>((last) => props.why ?? last, null);
    return (
        <PaperFlex direction="column" fullWidth fullHeight>
            <PaperPresence when={props.why !== null} motion="fade">
                <PaperFlex padding="half" fullWidth>
                    <PaperQuote variant="warning" icon="cloud_off" title={said()?.title} style={{ width: "100%" }}>
                        <PaperFlex direction="row" align="center" justify="space-between" gap="half" wrap>
                            {said()?.message}
                            <Show when={props.onLeave}>
                                <PaperButton size="small" onClick={() => props.onLeave!()}>All servers</PaperButton>
                            </Show>
                        </PaperFlex>
                    </PaperQuote>
                </PaperFlex>
            </PaperPresence>
            <PaperFlex direction="column" fullWidth fullHeight inert={props.why !== null} style={{ opacity: props.why ? getVarCss("opacity-disabled") : undefined }}>
                {props.children}
            </PaperFlex>
        </PaperFlex>
    );
}

/** In place of a server's page that was never seen. */
export function AwayPage(props: { why: AwayWhy; onLeave?: () => void }) {
    return (
        <PaperFlex direction="column" fullWidth fullHeight align="center" justify="center">
            <PaperEmptyState icon="cloud_off" title={props.why.title} description={props.why.message}>
                <Show when={props.onLeave}>
                    <PaperButton onClick={() => props.onLeave!()}>
                        <PaperIcon>arrow_back</PaperIcon>
                        All servers
                    </PaperButton>
                </Show>
            </PaperEmptyState>
        </PaperFlex>
    );
}
