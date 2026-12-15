import { createSignal, For, Show } from "solid-js";
import { PaperBadge, PaperButton, PaperEmptyState, PaperFlex, PaperList, PaperListItem, PaperPage, PaperSectionHeader, PaperText } from "@mileniumhq/paperui";
import { useAccount } from "../accountContext";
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
    const [unlinking, setUnlinking] = createSignal<string | null>(null);
    // computers paired with each other are one mesh: they link and unlink together
    const meshIds = () => [...new Set(account.state.computers.map((c) => c.meshId))];
    const members = (meshId: string) => account.state.computers.filter((c) => c.meshId === meshId);
    const unlinkingMembers = () => members(unlinking() ?? "");
    const unlinkButton = (meshId: string) => (
        <PaperButton size="small" onClick={() => setUnlinking(meshId)}>
            {t("account.unlink")}
        </PaperButton>
    );

    return (
        <PaperPage>
            <PaperSectionHeader icon="devices" title={t("account.sections.computers")}>
                <Show when={meshIds().length === 1}>{unlinkButton(meshIds()[0]!)}</Show>
            </PaperSectionHeader>
            <Show
                when={account.state.computers.length > 0}
                fallback={<PaperEmptyState icon="devices" title={t("account.noComputers")} description={account.host.signIn ? t("account.noComputersHint") : t("account.noComputersElsewhere")} />}
            >
                <For each={meshIds()}>
                    {(meshId) => (
                        <>
                            <Show when={meshIds().length > 1}>
                                <PaperSectionHeader title={t("account.meshTitle", { name: members(meshId)[0]?.name ?? "", count: members(meshId).length, more: members(meshId).length - 1 })}>
                                    {unlinkButton(meshId)}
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
            <ConfirmModal
                open={unlinkingMembers().length > 0}
                onClose={() => setUnlinking(null)}
                title={t("account.unlinkTitle", { name: unlinkingMembers()[0]?.name ?? "", count: unlinkingMembers().length })}
                confirm={t("account.unlink")}
                failure={t("account.unlinkFailed", { count: unlinkingMembers().length })}
                danger
                onConfirm={async () => {
                    await account.host.service.unlinkMesh(unlinking()!);
                    await account.reload();
                }}
            >
                <PaperText preset="text">{t("account.unlinkBody", { count: unlinkingMembers().length })}</PaperText>
            </ConfirmModal>
        </PaperPage>
    );
}
