import { createEffect, createSignal, Match, on, onCleanup, Switch } from "solid-js";
import { errorMessage } from "@mileniumhq/paperapi";
import { createAction, createPolling, PaperButton, PaperCopyButton, PaperEffect, PaperError, PaperFlex, PaperIcon, PaperLoader, PaperModal, PaperQuote, PaperText, showError } from "@mileniumhq/paperui";
import type { CloudSignInStartResult } from "../../../../shared/shellContract";
import type { CloudAccountHost } from "./host";
import banner from "../../assets/cloud/plans-banner.svg";
import styles from "./Account.module.css";
import { t } from "../../../../shared/lang";

const POLL_MS = 2000;

type Step = { kind: "failed"; error: string } | { kind: "intro" } | { kind: "code"; started: CloudSignInStartResult } | { kind: "ended"; why: "denied" | "expired" };

// The desktop app's Paperboard Cloud sheet when it isn't signed in. Signing
// in happens in the browser, where the passkey is: the app opens Cloud's
// sign-in page (or hands over its link) and shows a short code, the page shows
// the same code, and the person approves there only when they match, so a page
// pretending to be Cloud can't take the session. Signing in again (`again`)
// skips the intro: the code shows as soon as the sheet opens.
export default function CloudSignIn(props: { open: boolean; again?: boolean; onClose: () => void; host: CloudAccountHost; onSignedIn: () => void }) {
    const [step, setStep] = createSignal<Step>({ kind: "intro" });
    const start = createAction();
    let active: string | undefined;
    const cancel = () => {
        const id = active;
        active = undefined;
        if (id) void props.host.signIn?.cancel(id).catch((err) => showError(t("account.signInFailed"), err));
    };
    onCleanup(cancel);
    const begin = () =>
        void start.run(t("account.signInFailed"), async () => {
            const signIn = props.host.signIn;
            if (!signIn) {
                setStep({ kind: "failed", error: t("account.signInUnavailable") });
                return;
            }
            const id = active = crypto.randomUUID();
            try {
                const started = await signIn.start(id);
                if (active === id) setStep({ kind: "code", started });
            } catch (err) {
                // quiet: shown in place, with a way to try again; closing this sheet also cancels a start in flight
                if (active === id) setStep({ kind: "failed", error: errorMessage(err) });
            }
        });
    createEffect(on(() => props.open && props.again === true, (go) => {
        if (go) begin();
    }));
    const code = () => {
        const now = step();
        return now.kind === "code" ? now.started : null;
    };
    const failure = () => {
        const now = step();
        return now.kind === "failed" ? now.error : null;
    };
    const ended = () => {
        const now = step();
        return now.kind === "ended" ? now.why : null;
    };
    const approved = () => {
        active = undefined;
        setStep({ kind: "intro" });
        props.onSignedIn();
    };
    const close = () => {
        cancel();
        setStep({ kind: "intro" });
        props.onClose();
    };

    return (
        <PaperModal open={props.open} onClose={close} title={t("account.cloudTitle")} size="small">
            <Switch>
                {/* signing in again goes straight to the code: no intro while it's asked for */}
                <Match when={step().kind === "intro" && props.again}>
                    <PaperLoader role="status" loaderStatus="indeterminate" label={t("account.signInStarting")} />
                </Match>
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
                    {(started) => <Waiting started={started} host={props.host} onFailed={(error) => setStep({ kind: "failed", error })} onEnded={(why) => setStep({ kind: "ended", why })} onApproved={approved} />}
                </Match>
                <Match when={failure()}>
                    {(failed) => <PaperError title={t("account.signInFailed")} error={failed()} action={{ label: t("account.signInAgain"), onClick: begin }} />}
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

function Waiting(props: { started: CloudSignInStartResult; host: CloudAccountHost; onApproved: () => void; onFailed: (error: string) => void; onEnded: (why: "denied" | "expired") => void }) {
    let done = false;
    const stop = createPolling(async () => {
        if (done) return;
        const { status, linkError, error } = await props.host.signIn!.poll(props.started.attemptId);
        if (done || status === "pending") return;
        done = true;
        stop();
        // signed in either way; a computer that didn't link says why
        if (linkError) showError(t("account.linkFailed"), linkError);
        if (status === "approved") props.onApproved();
        else if (status === "failed") props.onFailed(error ?? t("account.signInFailed"));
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
