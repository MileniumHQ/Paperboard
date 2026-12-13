import { createSignal, For, Show } from "solid-js";
import { PaperBadge, PaperButton, PaperFlex, PaperList, PaperListItem, PaperPage, PaperQuote, PaperSectionHeader, PaperText } from "@mileniumhq/paperui";
import type { CloudPasskey } from "@mileniumhq/paperapi/cloud";
import { useAccount } from "../accountContext";
import ConfirmModal from "../ConfirmModal";
import InlineName from "../InlineName";
import PasskeyButton, { withPasskey } from "../PasskeyButton";
import { createPasskey, defaultPasskeyName } from "../passkeys";
import { formatDate, formatRelative } from "../format";
import { t } from "../../../../../shared/lang";

/** The Account menu's Passkeys section: what signs in to the account, and what each linked computer trusts. */
export default function PasskeysSection() {
    const account = useAccount();
    const [removing, setRemoving] = createSignal<CloudPasskey | null>(null);
    // passkeys are changed only from a browser signed in with one
    const manage = () => account.host.api !== null && account.state.canManagePasskeys;
    const last = () => account.state.passkeys.length <= 1;
    const add = async (token: string) => {
        const api = account.host.api!;
        const name = defaultPasskeyName();
        const { challengeId, options } = await api.registerOptions({ reauthToken: token, name });
        account.apply(await api.registerVerify(challengeId, name, await createPasskey(options)));
    };

    return (
        <PaperPage>
            <PaperSectionHeader icon="passkey" title={t("account.sections.passkeys")}>
                <PasskeyButton action="add_passkey" variant="primary" failure={t("account.addPasskeyFailed")} webPath="/account#passkeys" icon="add" run={add}>
                    {t("account.addPasskey")}
                </PasskeyButton>
            </PaperSectionHeader>
            <Show when={!manage()}>
                <PaperQuote icon="info">{t("account.passkeysElsewhere")}</PaperQuote>
            </Show>
            <PaperList selectable={false} standalone>
                <For each={account.state.passkeys}>
                    {(passkey) => (
                        <PaperListItem
                            value={passkey.id}
                            icon="passkey"
                            description={
                                <PaperFlex direction="row" align="center" gap="half" wrap>
                                    <Show when={passkey.backedUp}>
                                        <PaperBadge variant="success" icon="cloud_done">
                                            {t("account.backedUp")}
                                        </PaperBadge>
                                    </Show>
                                    <PaperText preset="hint">
                                        {passkey.lastUsedAt === null
                                            ? t("account.passkeyAdded", { when: formatDate(passkey.createdAt) })
                                            : t("account.passkeyUsed", { when: formatDate(passkey.createdAt), used: formatRelative(passkey.lastUsedAt) })}
                                    </PaperText>
                                </PaperFlex>
                            }
                            actions={
                                <Show when={manage()}>
                                    <PaperButton
                                        icon
                                        size="tiny"
                                        disabled={last()}
                                        title={last() ? t("account.lastPasskey") : t("account.removePasskey")}
                                        aria-label={t("account.removePasskeyNamed", { name: passkey.name })}
                                        onClick={() => setRemoving(passkey)}
                                    >
                                        delete
                                    </PaperButton>
                                </Show>
                            }
                        >
                            <Show when={manage()} fallback={passkey.name}>
                                <InlineName
                                    name={passkey.name}
                                    label={t("account.passkeyName")}
                                    failure={t("account.renameFailed")}
                                    onRename={async (name) => account.apply(await account.host.api!.renamePasskey(passkey.id, name))}
                                />
                            </Show>
                        </PaperListItem>
                    )}
                </For>
            </PaperList>
            <ConfirmModal
                open={removing() !== null}
                onClose={() => setRemoving(null)}
                title={t("account.removePasskeyTitle", { name: removing()?.name ?? "" })}
                confirm={t("account.removePasskey")}
                failure={t("account.removePasskeyFailed")}
                danger
                onConfirm={() => {
                    const id = removing()!.id;
                    return withPasskey(account, "remove_passkey", async (token) => account.apply(await account.host.api!.removePasskey(id, token)));
                }}
            >
                <PaperText preset="text">{t("account.removePasskeyBody")}</PaperText>
            </ConfirmModal>
        </PaperPage>
    );
}
