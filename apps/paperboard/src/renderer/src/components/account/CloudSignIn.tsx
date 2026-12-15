import { createSignal, Match, onCleanup, Switch } from "solid-js";
import { createAction, createPolling, PaperButton, PaperCopyButton, PaperEffect, PaperFlex, PaperIcon, PaperLoader, PaperModal, PaperQuote, PaperText, showError } from "@mileniumhq/paperui";
import type { CloudSignInStartResult } from "../../../../shared/shellContract";
import type { CloudAccountHost } from "./host";
import banner from "../../assets/cloud/plans-banner.svg";
import styles from "./Account.module.css";
import { t } from "../../../../shared/lang";

const POLL_MS = 2000;

type Step = { kind: "intro" } | { kind: "code"; started: CloudSignInStartResult } | { kind: "ended"; why: "denied" | "expired" };

// The desktop app's Paperboard Cloud sheet when it isn't signed in. Signing
// in happens in the browser, where the passkey is: the app opens Cloud's
// sign-in page (or hands over its link) and shows a short code, the page shows
// the same code, and the person approves there only when they match, so a page
// pretending to be Cloud can't take the session.
export default function CloudSignIn(props: { open: boolean; onClose: () => void; host: CloudAccountHost; onSignedIn: () => void }) {
    const [step, setStep] = createSignal<Step>({ kind: "intro" });
    const start = createAction();
    const begin = () =>
        void start.run(t("account.signInFailed"), async () => {
            const signIn = props.host.signIn;
            if (!signIn) throw new Error(t("account.signInUnavailable"));
            setStep({ kind: "code", started: await signIn.start() });
        });
    const code = () => {
        const now = step();
        return now.kind === "code" ? now.started : null;
    };
    const ended = () => {
        const now = step();
        return now.kind === "ended" ? now.why : null;
    };
    const approved = () => {
        setStep({ kind: "intro" });
        props.onSignedIn();
    };
    const close = () => {
        setStep({ kind: "intro" });
        props.onClose();
    };

    return (
        <PaperModal open={props.open} onClose={close} title={t("account.cloudTitle")} size="small">
            <Switch>
                <Match when={step().kind === "intro"}>
                    <PaperFlex direction="column" gap="full">
                        <img class={styles.scene} src={banner} alt="" />
                        <PaperFlex direction="column" gap="onefourth">
                            <PaperText preset="title">{t("account.cloudTagline")}</PaperText>
                            <PaperText preset="hint">{t("account.signInBody")}</PaperText>
                        </PaperFlex>
                        <PaperEffect variant="primary" fullWidth>
                            <PaperButton variant="primary" size="large" fullWidth busy={start.busy()} onClick={begin}>
                                <PaperIcon>passkey</PaperIcon>
                                {t("account.signIn")}
                            </PaperButton>
                        </PaperEffect>
                    </PaperFlex>
                </Match>
                <Match when={code()} keyed>
                    {(started) => <Waiting started={started} host={props.host} onEnded={(why) => setStep({ kind: "ended", why })} onApproved={approved} />}
                </Match>
                <Match when={ended()}>
                    {(why) => (
                        <PaperFlex direction="column" gap="full">
                            <PaperQuote variant="warning" icon={why() === "denied" ? "block" : "timer_off"}>
                                {why() === "denied" ? t("account.signInDenied") : t("account.signInExpired")}
                            </PaperQuote>
                            <PaperButton variant="primary" busy={start.busy()} onClick={begin}>
                                {t("account.signInAgain")}
                            </PaperButton>
                        </PaperFlex>
                    )}
                </Match>
            </Switch>
        </PaperModal>
    );
}

function Waiting(props: { started: CloudSignInStartResult; host: CloudAccountHost; onApproved: () => void; onEnded: (why: "denied" | "expired") => void }) {
    let done = false;
    const stop = createPolling(async () => {
        if (done) return;
        const { status, linkError } = await props.host.signIn!.poll(props.started.approvalId);
        if (done || status === "pending") return;
        done = true;
        stop();
        // signed in either way; a computer that didn't link says why
        if (linkError) showError(t("account.linkFailed"), linkError);
        if (status === "approved") props.onApproved();
        else props.onEnded(status);
    }, POLL_MS);
    onCleanup(() => {
        done = true;
    });
    return (
        <PaperFlex direction="column" gap="full">
            <PaperText preset="text">{t("account.codeIntro")}</PaperText>
            <div class={styles.userCode} aria-label={t("account.codeLabel", { code: props.started.userCode })}>
                {props.started.userCode}
            </div>
            <PaperText preset="hint">{t("account.codeMatch")}</PaperText>
            {/* the browser may not have opened (or there isn't one): open the page again, or copy its link elsewhere */}
            <PaperFlex direction="row" gap="half" wrap>
                <PaperButton variant="outline" onClick={() => props.host.open(props.started.verificationUrl)}>
                    <PaperIcon>open_in_new</PaperIcon>
                    {t("account.openSignIn")}
                </PaperButton>
                <PaperCopyButton text={props.started.verificationUrl} label={t("account.copySignInLink")} />
            </PaperFlex>
            <PaperLoader loaderStatus="indeterminate" size="small" label={t("account.waitingForSignIn")} />
        </PaperFlex>
    );
}
