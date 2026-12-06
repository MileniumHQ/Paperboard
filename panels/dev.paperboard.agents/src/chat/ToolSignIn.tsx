import { Match, Switch } from "solid-js";
import { PaperButton, PaperCard, PaperError, PaperFlex, PaperIcon, PaperLoader, PaperText, createAction } from "@mileniumhq/paperui";
import type { ToolSignInEntry } from "../contract";
import type { Agent } from "../lib/agent";
import { createTools } from "../tools/api";
import SignInSteps from "../tools/SignInSteps";
import { hostOf, stateOf, stateText, whereText } from "../tools/status";

/** The agent asking the user to sign in to one of its tool servers. How it's going is read live, so an old card says how it is now. */
export default function ToolSignIn(props: { agent: Agent; entry: ToolSignInEntry; name: string }) {
    const tools = createTools(props.agent);
    const e = () => props.entry;
    const spec = () => tools.view()?.config.servers.find((s) => s.name === e().server) ?? null;
    /** where the server is now, when that isn't the address this card asked to sign in at: Sign in would go there instead */
    const moved = () => {
        const s = spec();
        if (!s || (s.transport === "http" && s.url === e().url)) return null;
        // the same host at another path says the whole address, or the card would name one host twice
        return s.transport === "http" && hostOf(s.url) === hostOf(e().url) ? s.url : whereText(s);
    };
    const state = () => {
        const v = tools.view();
        const s = spec();
        return v && s ? stateOf(v, s) : null;
    };
    const failed = () => {
        const s = state();
        return s?.kind === "failed" ? s.error : null;
    };
    const { busy, run } = createAction();

    return (
        <PaperFlex direction="row">
            <PaperCard fullWidth={false} shrink maxWidth="panel-small" padding="full" gap="half" role="region" aria-label={`Sign in to ${e().server}`} data-message={e().id}>
                <PaperFlex direction="row" align="start" gap="half">
                    <PaperIcon>login</PaperIcon>
                    <PaperFlex gap="onefourth" minWidth={0}>
                        <PaperText preset="label">Sign in to {e().server}</PaperText>
                        <PaperText preset="hint" breakWord>
                            {props.name} needs you to sign in at {hostOf(e().url)} to use its tools.
                        </PaperText>
                    </PaperFlex>
                </PaperFlex>

                <Switch>
                    <Match when={tools.load() === "failed" && tools.loadError()}>
                        {(err) => <PaperError title="Couldn't check the sign-in" error={err()} action={{ label: "Try again", onClick: () => void tools.refresh() }} />}
                    </Match>
                    <Match when={!tools.view()}>
                        <PaperLoader loaderStatus="indeterminate" label="Reading the tools" />
                    </Match>
                    <Match when={!spec()}>
                        <PaperText preset="hint">{e().server} was removed.</PaperText>
                    </Match>
                    <Match when={moved()}>{(where) => <PaperText preset="hint" breakWord>{e().server} moved to {where()} after this was asked.</PaperText>}</Match>
                    <Match when={state()?.kind === "signing-in"}>
                        <SignInSteps tools={tools} name={e().server} />
                    </Match>
                    <Match when={state()?.kind === "needs-sign-in"}>
                        <PaperFlex direction="row">
                            <PaperButton variant="primary" disabled={busy()} onClick={() => void run(`Couldn't start signing in to ${e().server}`, () => tools.signIn(e().server))}>
                                <PaperIcon>login</PaperIcon> Sign in
                            </PaperButton>
                        </PaperFlex>
                    </Match>
                    <Match when={state()?.kind === "running"}>
                        <PaperFlex direction="row" align="center" gap="half">
                            <PaperIcon>check</PaperIcon>
                            <PaperText preset="hint">Signed in · {stateText(state()!)}</PaperText>
                        </PaperFlex>
                    </Match>
                    <Match when={failed()}>
                        {(why) => (
                            <PaperError
                                title={`Couldn't start ${e().server}`}
                                error={why()}
                                action={{ label: "Try again", disabled: busy(), onClick: () => void run(`Couldn't start ${e().server}`, () => tools.restart(e().server)) }}
                            />
                        )}
                    </Match>
                    <Match when={state()}>{(s) => <PaperText preset="hint">{stateText(s())}</PaperText>}</Match>
                </Switch>
            </PaperCard>
        </PaperFlex>
    );
}
