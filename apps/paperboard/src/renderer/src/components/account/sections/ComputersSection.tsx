import { createSignal, For, Show } from "solid-js";
import { createAction, PaperBadge, PaperButton, PaperEmptyState, PaperFlex, PaperIcon, PaperList, PaperListItem, PaperPage, PaperSectionHeader, PaperText } from "@mileniumhq/paperui";
import type { CloudComputer } from "@mileniumhq/paperapi/cloud";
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
    const link = createAction();
    const [unlinking, setUnlinking] = createSignal<CloudComputer | null>(null);
    const linked = (computerId: string) => account.state.computers.some((c) => c.id === computerId);

    return (
        <PaperPage>
            <PaperSectionHeader icon="devices" title={t("account.sections.computers")}>
                <Show when={account.host.linkComputer}>
                    {(linkComputer) => (
                        <PaperButton size="small" variant="primary" busy={link.busy()} onClick={() => void link.run(t("account.linkFailed"), async () => account.apply(await linkComputer()()))}>
                            <PaperIcon>add_link</PaperIcon>
                            {t("account.linkMesh")}
                        </PaperButton>
                    )}
                </Show>
            </PaperSectionHeader>
            <Show
                when={account.state.computers.length > 0}
                fallback={<PaperEmptyState icon="devices" title={t("account.noComputers")} description={account.host.linkComputer ? t("account.noComputersHint") : t("account.noComputersElsewhere")} />}
            >
                <PaperList selectable={false} standalone>
                    <For each={account.state.computers}>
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
                                        <PaperText preset="hint">{t("account.pinnedPasskeys", { count: computer.pinnedPasskeyCount })}</PaperText>
                                    </PaperFlex>
                                }
                                actions={
                                    <PaperButton icon size="tiny" title={t("account.unlink")} aria-label={t("account.unlinkNamed", { name: computer.name })} onClick={() => setUnlinking(computer)}>
                                        link_off
                                    </PaperButton>
                                }
                            >
                                {computer.name}
                            </PaperListItem>
                        )}
                    </For>
                </PaperList>
            </Show>
            <ConfirmModal
                open={unlinking() !== null && linked(unlinking()!.id)}
                onClose={() => setUnlinking(null)}
                title={t("account.unlinkTitle", { name: unlinking()?.name ?? "" })}
                confirm={t("account.unlink")}
                failure={t("account.unlinkFailed")}
                danger
                onConfirm={async () => {
                    await account.host.service.unlinkComputer(unlinking()!.id);
                    await account.reload();
                }}
            >
                <PaperText preset="text">{t("account.unlinkBody")}</PaperText>
            </ConfirmModal>
        </PaperPage>
    );
}
