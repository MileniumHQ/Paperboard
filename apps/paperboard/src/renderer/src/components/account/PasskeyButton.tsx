import { Show, type JSX } from "solid-js";
import { createAction, PaperButton, PaperIcon, type PaperButtonVariant } from "@mileniumhq/paperui";
import type { CloudSensitiveAction } from "@mileniumhq/paperapi/cloud";
import { useAccount } from "./accountContext";
import { passkeyCancelled, reauthenticate } from "./passkeys";
import { t } from "../../../../shared/lang";

// A button for what Cloud asks a fresh passkey check for. Where passkeys
// run (a browser on Cloud's site), pressing it checks the passkey, then does
// the action with the token. In the apps it opens the account on Cloud's
// site instead, where the passkey is. A recovery session, signed in by email,
// has no passkey: the button is off, and `blockedHint` says why.
export default function PasskeyButton(props: {
    action: CloudSensitiveAction;
    /** what the action is called, as a toast says it didn't happen */
    failure: string;
    /** runs with the token; absent when pressing it only opens a step that checks later */
    run?: (reauthToken: string) => Promise<unknown>;
    /** where passkeys run, pressing it does this instead of the check: a dialog that checks on confirm */
    onPress?: () => void;
    /** the account page on Cloud's site the apps open, such as "/account#passkeys" */
    webPath: string;
    variant?: PaperButtonVariant;
    size?: "tiny" | "small" | "medium" | "large";
    icon?: string;
    children: JSX.Element;
}) {
    const account = useAccount();
    const action = createAction();
    const recovery = () => account.state.session.kind === "recovery";
    const press = () => {
        const api = account.host.api;
        if (!api) {
            account.host.open(`${account.host.webOrigin}${props.webPath}`);
            return;
        }
        if (props.onPress) return props.onPress();
        const run = props.run;
        if (!run) throw new Error(`The ${props.action} button has nothing to do.`);
        void action.run(props.failure, async () => {
            try {
                await run(await reauthenticate(api, props.action));
            } catch (err) {
                // closing the passkey prompt is changing your mind, not a failure
                if (!passkeyCancelled(err)) throw err;
            }
        });
    };
    return (
        <PaperButton
            variant={props.variant}
            size={props.size ?? "small"}
            busy={action.busy()}
            disabled={recovery()}
            title={recovery() ? t("account.recovery.needsPasskey") : !account.host.api ? t("account.passkeys.opensBrowser") : undefined}
            onClick={press}
        >
            <Show when={!account.host.api} fallback={<Show when={props.icon}>{(icon) => <PaperIcon>{icon()}</PaperIcon>}</Show>}>
                <PaperIcon>open_in_new</PaperIcon>
            </Show>
            {props.children}
        </PaperButton>
    );
}

/** checks the passkey and runs `run` with the token: for a dialog's confirm button */
export async function withPasskey(account: ReturnType<typeof useAccount>, action: CloudSensitiveAction, run: (token: string) => Promise<unknown>): Promise<boolean> {
    const api = account.host.api;
    if (!api) throw new Error(`${action} needs a passkey, which this app sends to Cloud's site.`);
    try {
        await run(await reauthenticate(api, action));
        return true;
    } catch (err) {
        if (passkeyCancelled(err)) return false;
        throw err;
    }
}
