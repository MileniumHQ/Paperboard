import { createMemo, createResource, createSignal, For, Index, Show } from "solid-js";
import { PaperButton, PaperError, PaperList, PaperListItem, PaperPage, PaperQuote, PaperSectionHeader, PaperText } from "@mileniumhq/paperui";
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

type RemovingTarget = { id: string; name: string; local: boolean };

/** The Account menu's Passkeys section: what signs in to the account, and what your computers trust. */
export default function PasskeysSection() {
    const account = useAccount();
    const [local, { refetch }] = createResource(() => account.host.service.local?.());
    const [removing, setRemoving] = createSignal<RemovingTarget | null>(null);
    // passkeys are changed only from a browser signed in with one
    const manage = () => account.host.api !== null && account.state.canManagePasskeys;
    const localControllers = createMemo(() => new Set(local()?.linked ? local()!.controllers : []));
    const extraControllers = createMemo(() => {
        const known = new Set(account.state.passkeys.map((p) => p.id));
        return [...localControllers()].filter((id) => !known.has(id));
    });
    const isLocalController = (id: string) => Boolean(account.host.service.removeLocalPasskey) && localControllers().has(id);
    const canRemove = (id: string) => (isLocalController(id) ? localControllers().size > 1 : account.state.passkeys.length > 1);
    const recovery = () => account.state.session.kind === "recovery";
    const remove = (id: string, name: string) => {
        if (isLocalController(id)) return setRemoving({ id, name, local: true });
        if (!account.host.api) return account.host.open(`${account.host.webOrigin}/account#passkeys`);
        setRemoving({ id, name, local: false });
    };
    const add = async (token: string) => {
        const api = account.host.api!;
        const name = defaultPasskeyName();
        const options = await api.registerOptions({ reauthToken: token });
        account.apply(await api.registerVerify(options.challengeId, name, await createPasskey(options)));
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
            <Show when={local.error}>
                {(err) => <PaperError title={t("account.loadFailed")} error={String(err())} action={{ label: t("common.retry"), onClick: () => void refetch() }} />}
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
                                <Show when={canRemove(passkey.id)}>
                                    <PaperButton
                                        icon
                                        size="tiny"
                                        disabled={!isLocalController(passkey.id) && recovery()}
                                        title={
                                            isLocalController(passkey.id)
                                                ? t("account.removePasskey")
                                                : recovery()
                                                    ? t("account.recovery.needsPasskey")
                                                    : !account.host.api
                                                        ? t("account.passkeys.opensBrowser")
                                                        : t("account.removePasskey")
                                        }
                                        aria-label={t("account.removePasskeyNamed", { name: passkey.name })}
                                        onClick={() => remove(passkey.id, passkey.name)}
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
                <Index each={extraControllers()}>
                    {(controllerId) => {
                        const label = () => t("account.localPasskey", { id: controllerId().slice(0, 8) });
                        return (
                            <PaperListItem
                                value={controllerId()}
                                icon="passkey"
                                actions={
                                    <Show when={localControllers().size > 1}>
                                        <PaperButton
                                            icon
                                            size="tiny"
                                            title={t("account.removePasskey")}
                                            aria-label={t("account.removePasskeyNamed", { name: label() })}
                                            onClick={() => remove(controllerId(), label())}
                                        >
                                            delete
                                        </PaperButton>
                                    </Show>
                                }
                            >
                                {label()}
                            </PaperListItem>
                        );
                    }}
                </Index>
            </PaperList>
            <ConfirmModal
                open={removing() !== null}
                onClose={() => setRemoving(null)}
                title={t("account.removePasskeyTitle", { name: removing()?.name ?? "" })}
                confirm={t("account.removePasskey")}
                failure={t("account.removePasskeyFailed")}
                danger
                onConfirm={async () => {
                    const target = removing()!;
                    if (target.local) {
                        try {
                            await account.host.service.removeLocalPasskey!(target.id);
                        } finally {
                            await refetch();
                        }
                        return;
                    }
                    return withPasskey(account, "remove_passkey", async (token) => {
                        const next = await account.host.api!.removePasskey(target.id, token);
                        // it was the passkey this browser signed in with, so it's signed out now
                        if (next === null) account.onSignedOut();
                        else account.apply(next);
                    });
                }}
            >
                <PaperText preset="text">{removing()?.local ? t("account.removeLocalPasskeyBody") : t("account.removePasskeyBody")}</PaperText>
            </ConfirmModal>
        </PaperPage>
    );
}
