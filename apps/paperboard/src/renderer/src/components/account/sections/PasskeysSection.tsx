import { createSignal, For, Show } from "solid-js";
import { PaperButton, PaperList, PaperListItem, PaperPage, PaperQuote, PaperSectionHeader, PaperText } from "@mileniumhq/paperui";
import type { CloudPasskey } from "@mileniumhq/paperapi/cloud";
import { useAccount } from "../accountContext";
import ConfirmModal from "../ConfirmModal";
import InlineName from "../InlineName";
import PasskeyButton, { withPasskey } from "../PasskeyButton";
import { createPasskey, defaultPasskeyName } from "../passkeys";
import { formatDate, formatRelative } from "../format";
import { t } from "../../../../../shared/lang";

/** a security key you plug in or tap, rather than one your phone or computer keeps (and syncs) */
const physical = (passkey: CloudPasskey) => !passkey.backedUp || passkey.transports.some((how) => how === "usb" || how === "nfc" || how === "ble");

/** The Account menu's Passkeys section: what signs in to the account, and what your computers trust. */
export default function PasskeysSection() {
    const account = useAccount();
    const [removing, setRemoving] = createSignal<CloudPasskey | null>(null);
    // passkeys are changed only from a browser signed in with one
    const manage = () => account.host.api !== null && account.state.canManagePasskeys;
    // any passkey but the last can go; the apps send you to the browser to do it
    const removable = () => account.state.passkeys.length > 1;
    const recovery = () => account.state.session.kind === "recovery";
    const remove = (passkey: CloudPasskey) => {
        if (!account.host.api) return account.host.open(`${account.host.webOrigin}/account#passkeys`);
        setRemoving(passkey);
    };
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
                            icon={physical(passkey) ? "key" : "passkey"}
                            description={
                                passkey.lastUsedAt === null
                                    ? t("account.passkeyAdded", { when: formatDate(passkey.createdAt) })
                                    : t("account.passkeyUsed", { when: formatDate(passkey.createdAt), used: formatRelative(passkey.lastUsedAt) })
                            }
                            actions={
                                <Show when={removable()}>
                                    <PaperButton
                                        icon
                                        size="tiny"
                                        disabled={recovery()}
                                        title={recovery() ? t("account.recovery.needsPasskey") : !account.host.api ? t("account.passkeys.opensBrowser") : t("account.removePasskey")}
                                        aria-label={t("account.removePasskeyNamed", { name: passkey.name })}
                                        onClick={() => remove(passkey)}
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
                    return withPasskey(account, "remove_passkey", async (token) => {
                        const next = await account.host.api!.removePasskey(id, token);
                        // it was the passkey this browser signed in with, so it's signed out now
                        if (next === null) account.onSignedOut();
                        else account.apply(next);
                    });
                }}
            >
                <PaperText preset="text">{t("account.removePasskeyBody")}</PaperText>
            </ConfirmModal>
        </PaperPage>
    );
}
