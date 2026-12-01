import { Show } from "solid-js";
import { useServer } from "../lib/server";
import { PaperError, PaperQuote } from "@mileniumhq/paperui";

export interface HostSupport {
    supported: boolean;
    reason?: string;
}

/** Why a game's server cannot run on the server's computer, as setup and Versions say it. */
export function UnsupportedHost(props: { game: string; host: HostSupport | null }) {
    const { summary } = useServer();
    return (
        <Show when={props.host && !props.host.supported}>
            <PaperQuote variant="warning" icon="warning" title={`${summary().computerName} can't run ${props.game} yet`}>
                {props.host?.reason}
            </PaperQuote>
        </Show>
    );
}

/**
 * What stands in the way of installing, above a Versions tab: a server that
 * has to be stopped first, a computer the game does not run on, and what
 * could not be read, with Try again.
 */
export default function InstallNotices(props: {
    game: string;
    /** what stopping the server is for: "reinstall or change its version" */
    stopFor: string;
    loadFailure?: { title: string; error: string; retry: () => void; retrying: boolean };
    host: HostSupport | null;
}) {
    const { serverStatus } = useServer();
    return (
        <>
            <Show when={serverStatus() !== "offline"}>
                <PaperQuote variant="warning" icon="warning" title="Server running">
                    Stop the server to {props.stopFor}.
                </PaperQuote>
            </Show>
            <Show when={props.loadFailure}>
                {(failure) => <PaperError title={failure().title} error={failure().error} action={{ label: "Try again", disabled: failure().retrying, onClick: failure().retry }} />}
            </Show>
            <UnsupportedHost game={props.game} host={props.host} />
        </>
    );
}
