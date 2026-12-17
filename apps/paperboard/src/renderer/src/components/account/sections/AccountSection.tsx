import { createSignal, Show } from "solid-js";
import { createAction, PaperButton, PaperFlex, PaperIcon, PaperInput, PaperModal, PaperPage, PaperSectionHeader, PaperSettingItem, PaperSettingList, PaperText } from "@mileniumhq/paperui";
import { useAccount } from "../accountContext";
import ConfirmModal from "../ConfirmModal";
import PasskeyButton, { withPasskey } from "../PasskeyButton";
import { formatDate } from "../format";
import styles from "../Account.module.css";
import { t } from "../../../../../shared/lang";

/** an address as dots, the same length, so a screen share doesn't show it */
const masked = (email: string) => email.replace(/[^@.]/g, "•");

/** The Account menu's Account section: the address, signing out, and deleting the account. */
export default function AccountSection() {
    const account = useAccount();
    const [shown, setShown] = createSignal(false);
    const [changing, setChanging] = createSignal(false);
    const [deleting, setDeleting] = createSignal(false);
    const signOut = createAction();
    const recovery = () => account.state.session.kind === "recovery";

    return (
        <PaperPage>
            <PaperSectionHeader icon="account_circle" title={t("account.sections.account")} />
            <PaperSettingList autoHeight>
                <PaperSettingItem
                    title={t("account.email")}
                    description={
                        <button type="button" class={styles.reveal} onClick={() => setShown((v) => !v)} aria-label={shown() ? t("account.hideEmail") : t("account.showEmail")} aria-pressed={shown()}>
                            <Show when={shown()} fallback={<span class={styles.hidden}>{masked(account.state.account.email)}</span>}>
                                {account.state.account.email}
                            </Show>
                        </button>
                    }
                >
                    <Show
                        when={account.state.canChangeEmail || !account.host.api}
                        fallback={
                            <PaperButton size="small" disabled title={t("account.changeEmailNeedsPasskey")}>
                                {t("account.changeEmail")}
                            </PaperButton>
                        }
                    >
                        <PasskeyButton action="change_email" failure={t("account.changeEmailFailed")} webPath="/account#account" onPress={() => setChanging(true)} icon="alternate_email">
                            {t("account.changeEmail")}
                        </PasskeyButton>
                    </Show>
                </PaperSettingItem>
                <PaperSettingItem title={t("account.memberSince")} description={formatDate(account.state.account.createdAt)}>
                    <PaperButton
                        size="small"
                        busy={signOut.busy()}
                        onClick={() =>
                            void signOut.run(t("account.signOutFailed"), async () => {
                                await account.host.service.signOut();
                                account.onSignedOut();
                            })
                        }
                    >
                        <PaperIcon>logout</PaperIcon>
                        {t("account.signOut")}
                    </PaperButton>
                </PaperSettingItem>
            </PaperSettingList>

            <PaperSectionHeader icon="warning" title={t("account.dangerZone")} />
            <PaperSettingList autoHeight>
                <PaperSettingItem title={t("account.delete")} description={t("account.deleteHint")}>
                    <Show
                        when={recovery()}
                        fallback={
                            <PasskeyButton action="delete_account" variant="danger" failure={t("account.deleteFailed")} webPath="/account#account" onPress={() => setDeleting(true)} icon="delete_forever">
                                {t("account.delete")}
                            </PasskeyButton>
                        }
                    >
                        <PaperButton size="small" variant="danger" onClick={() => setDeleting(true)}>
                            <PaperIcon>delete_forever</PaperIcon>
                            {t("account.delete")}
                        </PaperButton>
                    </Show>
                </PaperSettingItem>
            </PaperSettingList>

            <ConfirmModal
                open={deleting()}
                onClose={() => setDeleting(false)}
                title={t("account.deleteTitle")}
                confirm={t("account.deleteConfirm")}
                failure={t("account.deleteFailed")}
                danger
                onConfirm={async () => {
                    const api = account.host.api!;
                    // an email code was just entered, and may be all someone without their passkeys has
                    if (recovery()) {
                        await api.deleteAccount();
                        account.onSignedOut();
                        return true;
                    }
                    const went = await withPasskey(account, "delete_account", (token) => api.deleteAccount(token));
                    if (went) account.onSignedOut();
                    return went;
                }}
            >
                <PaperText preset="text">{t("account.deleteBody")}</PaperText>
                <PaperText preset="text" class={styles.danger}>
                    {t("account.deleteSubscription")}
                </PaperText>
                <PaperText preset="hint">{t("account.deleteKeeps")}</PaperText>
            </ConfirmModal>
            <Show when={changing()}>
                <ChangeEmail onClose={() => setChanging(false)} />
            </Show>
        </PaperPage>
    );
}

// A new address: Cloud mails it a code, and the code with a fresh passkey
// check makes it the account's.
function ChangeEmail(props: { onClose: () => void }) {
    const account = useAccount();
    const [email, setEmail] = createSignal("");
    const [code, setCode] = createSignal("");
    const [challenge, setChallenge] = createSignal<string | null>(null);
    const action = createAction();
    const api = account.host.api!;
    const send = () =>
        void action.run(t("account.codeNotSent"), async () => {
            const started = await api.emailStart(email().trim(), "change_email");
            setChallenge(started.challengeId);
        });
    const verify = () =>
        void action.run(t("account.changeEmailFailed"), async () => {
            const challengeId = challenge()!;
            const went = await withPasskey(account, "change_email", async (token) => {
                const answer = await api.emailVerify(challengeId, code(), token);
                if (!answer.state) throw new Error(t("account.errors.unknown", { status: 200, code: "no_state" }));
                account.apply(answer.state);
            });
            if (went) props.onClose();
        });
    return (
        <PaperModal
            open
            onClose={() => props.onClose()}
            title={t("account.changeEmail")}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" disabled={action.busy()} onClick={() => props.onClose()}>
                        {t("common.cancel")}
                    </PaperButton>
                    <Show
                        when={challenge()}
                        fallback={
                            <PaperButton variant="primary" type="submit" form="account-change-email" busy={action.busy()} disabled={!email().includes("@")}>
                                {t("account.sendCode")}
                            </PaperButton>
                        }
                    >
                        <PaperButton variant="primary" type="submit" form="account-change-email" busy={action.busy()} disabled={code().length !== 6}>
                            {t("account.changeEmailConfirm")}
                        </PaperButton>
                    </Show>
                </>
            }
        >
            <form
                id="account-change-email"
                onSubmit={(e) => {
                    e.preventDefault();
                    if (challenge()) verify();
                    else send();
                }}
            >
                <PaperFlex direction="column" gap="full">
                    <Show
                        when={challenge()}
                        fallback={
                            <>
                                <PaperText preset="text">{t("account.changeEmailBody")}</PaperText>
                                <PaperInput label={t("account.newEmail")} type="email" autocomplete="email" value={email()} onInput={(e) => setEmail(e.currentTarget.value)} fullWidth autofocus />
                            </>
                        }
                    >
                        <PaperText preset="text">{t("account.codeSent", { email: email().trim() })}</PaperText>
                        <PaperInput label={t("account.code")} codeLength={6} value={code()} onInput={(e) => setCode(e.currentTarget.value)} fullWidth autofocus />
                    </Show>
                </PaperFlex>
            </form>
        </PaperModal>
    );
}
