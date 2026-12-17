import { Show } from "solid-js";
import { createAction, PaperButton, PaperFlex, PaperIcon, PaperQuote, showToast } from "@mileniumhq/paperui";
import { useAccount } from "./accountContext";
import type { CloudApi } from "./cloudApi";
import { createPasskey, defaultPasskeyName, passkeyCancelled } from "./passkeys";
import styles from "./Account.module.css";
import { t } from "../../../../shared/lang";

// An email code gives the account back, never the computers. Someone who lost
// their passkeys adds a new one here and signs in with it; their computers
// trust it only once it links one of them, on that computer.
export default function RecoveryBanner() {
    const account = useAccount();
    const adding = createAction();
    const add = (api: CloudApi) =>
        void adding.run(t("account.addPasskeyFailed"), async () => {
            try {
                const options = await api.recoveryPasskeyOptions();
                await api.recoveryPasskeyVerify(options.challengeId, defaultPasskeyName(), await createPasskey(options));
            } catch (err) {
                // closing the passkey prompt is changing your mind, not a failure
                if (passkeyCancelled(err)) return;
                throw err;
            }
            showToast({ title: t("account.recovery.passkeyAdded") });
            account.onSignedOut();
        });
    return (
        <div class={styles.banner}>
            <PaperQuote variant="warning" icon="mail_lock" title={t("account.recovery.title")}>
                <PaperFlex direction="column" gap="half" align="start">
                    {t("account.recovery.body")}
                    <Show when={account.host.api}>
                        {(api) => (
                            <PaperButton variant="primary" size="small" busy={adding.busy()} onClick={() => add(api())}>
                                <PaperIcon>passkey</PaperIcon>
                                {t("account.addPasskey")}
                            </PaperButton>
                        )}
                    </Show>
                </PaperFlex>
            </PaperQuote>
        </div>
    );
}
