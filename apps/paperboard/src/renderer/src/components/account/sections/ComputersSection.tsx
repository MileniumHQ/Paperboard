import { createResource, createSignal, For, Show } from "solid-js";
import { PaperBadge, PaperButton, PaperError, PaperEmptyState, PaperFlex, PaperList, PaperListItem, PaperPage, PaperQuote, PaperSectionHeader, PaperText } from "@mileniumhq/paperui";
import { useAccount } from "../accountContext";
import CloudSignIn from "../CloudSignIn";
import ConfirmModal from "../ConfirmModal";
import { formatRelative } from "../format";
import { t } from "../../../../../shared/lang";

const OS_NAMES: Record<string, string> = {
    win32: "Windows",
    darwin: "macOS",
    linux: "Linux",
};

function formatOs(raw: string): string {
    return OS_NAMES[raw.toLowerCase()] ?? raw;
}

/** The Account menu's Computers section: the computers linked to the account, which you reach from anywhere. */
export default function ComputersSection() {
    const account = useAccount();
    const [local, { refetch }] = createResource(() => account.host.service.local?.());
    const [unlinking, setUnlinking] = createSignal<string | null>(null);
    const [signingIn, setSigningIn] = createSignal(false);
    const meshIds = () => [...new Set(account.state.computers.map((c) => c.meshId))];
    const members = (meshId: string) => account.state.computers.filter((c) => c.meshId === meshId);
    const current = () => !local.error && local()?.linked ? local()?.meshId : null;

    return (
        <PaperPage>
            <PaperSectionHeader icon="devices" title={t("account.sections.computers")}>
                <Show when={current()}>
                    {(meshId) => <PaperButton size="small" onClick={() => setUnlinking(meshId())}>{t("account.unlink")}</PaperButton>}
                </Show>
            </PaperSectionHeader>
            <Show when={local.error}>{(err) => <PaperError title={t("account.loadFailed")} error={String(err())} action={{ label: t("common.retry"), onClick: () => void refetch() }} />}</Show>
            <Show when={!local.error && local()?.rotationProblem}>{(problem) => <PaperError title={t("account.rotationFailed")} error={problem()} />}</Show>
            {/* a removal moved the mesh to a new key: a passkey vouches for it again by signing in here */}
            <Show when={!local.error && local()?.needsEndorsement && account.host.signIn}>
                <PaperQuote variant="warning" icon="passkey">
                    <PaperFlex direction="column" align="start" gap="half">
                        <PaperText preset="text">{t("account.endorseAgain")}</PaperText>
                        <PaperButton size="small" variant="primary" onClick={() => setSigningIn(true)}>{t("account.endorseSignIn")}</PaperButton>
                    </PaperFlex>
                </PaperQuote>
            </Show>
            <Show
                when={account.state.computers.length > 0}
                fallback={<PaperEmptyState icon="devices" title={t("account.noComputers")} description={account.host.signIn ? t("account.noComputersHint") : t("account.noComputersElsewhere")} />}
            >
                <For each={meshIds()}>
                    {(meshId) => (
                        <>
                            <Show when={meshIds().length > 1}>
                                <PaperSectionHeader title={t("account.meshTitle", { name: members(meshId)[0]?.name ?? "", count: members(meshId).length, more: members(meshId).length - 1 })}>
                                </PaperSectionHeader>
                            </Show>
                            <PaperList selectable={false} standalone>
                                <For each={members(meshId)}>
                                    {(computer) => (
                                        <PaperListItem
                                            value={computer.id}
                                            icon="computer"
                                            description={
                                                <PaperFlex direction="row" align="center" gap="half" wrap>
                                                    <PaperBadge variant={computer.online ? "success" : "monochrome"}>{computer.online ? t("account.online") : t("account.offline")}</PaperBadge>
                                                    <PaperText preset="hint">
                                                        {computer.online ? formatOs(computer.os) : t("account.computerSeen", { os: formatOs(computer.os), when: formatRelative(computer.lastSeenAt) })}
                                                    </PaperText>
                                                </PaperFlex>
                                            }
                                        >
                                            {computer.name}
                                        </PaperListItem>
                                    )}
                                </For>
                            </PaperList>
                        </>
                    )}
                </For>
            </Show>
            <CloudSignIn
                open={signingIn()}
                again
                host={account.host}
                onClose={() => setSigningIn(false)}
                onSignedIn={() => {
                    setSigningIn(false);
                    void refetch();
                    void account.reload();
                }}
            />
            <ConfirmModal
                open={!!unlinking()}
                onClose={() => setUnlinking(null)}
                title={t("account.unlinkLocal")}
                confirm={t("account.unlink")}
                failure={t("account.unlinkFailed")}
                danger
                onConfirm={async () => {
                    try {
                        await account.host.service.unlinkMesh!(unlinking()!);
                    } finally {
                        await refetch();
                    }
                    await account.reload();
                }}
            >
                <PaperText preset="text">{t("account.unlinkBody")}</PaperText>
            </ConfirmModal>
        </PaperPage>
    );
}
